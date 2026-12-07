"""Testes da sanitização, das regras de ressalva do Agente de Visão e da privacidade do
endpoint de análise da foto do setup (Issue #12).

Cobrem os critérios de `docs/privacidade-foto-setup.md` §5: leitura em memória sem arquivos
residuais, descarte de metadados EXIF/XMP antes do modelo e logs sem bytes/base64 da imagem.
O cliente Gemini é substituído por um falso para que nenhum teste chame a API real.
"""

from __future__ import annotations

import base64
import json
import logging
import struct
import tempfile
import zlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.agents import VisionAgent
from app.agents.image_sanitizer import (
    ImageValidationError,
    SanitizedImage,
    sanitize_setup_image,
)
from app.agents.vision_agent import (
    DISCLAIMER_LIMITATION,
    VisionModelOutput,
    build_setup_analysis,
)
from app.llm.client import GeminiClient
from app.main import app

EXIF_SECRET = b"GPS-LAT-15.7939-LON-47.8828-CameraXYZ"
XMP_SECRET = b"<x:xmpmeta>serial-ABC123</x:xmpmeta>"


def _jpeg_segment(marker: int, payload: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload


def _make_jpeg_with_metadata() -> bytes:
    return (
        b"\xff\xd8"
        + _jpeg_segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
        + _jpeg_segment(0xE1, b"Exif\x00\x00" + EXIF_SECRET)
        + _jpeg_segment(0xE1, b"http://ns.adobe.com/xap/1.0/\x00" + XMP_SECRET)
        + _jpeg_segment(0xFE, b"comentario pessoal")
        + _jpeg_segment(0xDB, b"\x00" + bytes(64))
        + _jpeg_segment(0xDA, b"\x01\x01\x00\x00\x3f\x00")
        + b"\x12\x34\xff\x00\x56"
        + b"\xff\xd9"
    )


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _make_png_with_metadata() -> bytes:
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00\xff\x00\x00")
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"eXIf", EXIF_SECRET)
        + _png_chunk(b"tEXt", b"Author\x00Fulano de Tal")
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def _webp_chunk(fourcc: bytes, data: bytes) -> bytes:
    return fourcc + struct.pack("<I", len(data)) + data + (b"\x00" if len(data) % 2 else b"")


def _make_webp_with_metadata() -> bytes:
    vp8x = bytes([0x08 | 0x04, 0, 0, 0]) + bytes(6)  # flags EXIF + XMP ligadas
    body = (
        _webp_chunk(b"VP8X", vp8x)
        + _webp_chunk(b"VP8L", b"\x2f\x00\x00\x00\x00")
        + _webp_chunk(b"EXIF", EXIF_SECRET)
        + _webp_chunk(b"XMP ", XMP_SECRET)
    )
    return b"RIFF" + struct.pack("<I", len(body) + 4) + b"WEBP" + body


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _model_output(**overrides: object) -> dict:
    payload: dict = {
        "image_quality": {
            "workstation_visible": True,
            "angle_adequate": True,
            "lighting_adequate": True,
            "person_visible": False,
        },
        "observations": [
            {
                "category": "monitor_height",
                "status": "inadequado",
                "description": "O monitor aparenta estar abaixo da linha dos olhos.",
                "confidence": 0.9,
            },
            {
                "category": "chair_support",
                "status": "adequado",
                "description": "A cadeira aparenta ter encosto regulável.",
                "confidence": 0.6,
            },
        ],
    }
    payload.update(overrides)
    return payload


class _FakeGemini:
    """Substitui as respostas do modelo multimodal e registra o que foi enviado a ele."""

    def __init__(self, *responses: str | None) -> None:
        self.responses = list(responses)
        self.received: list[SanitizedImage] = []

    def __call__(self, prompt, image_bytes, mime_type, response_schema):
        self.received.append(SanitizedImage(data=image_bytes, mime_type=mime_type))
        return self.responses[min(len(self.received), len(self.responses)) - 1]


@pytest.fixture
def fake_gemini(monkeypatch: pytest.MonkeyPatch) -> _FakeGemini:
    fake = _FakeGemini(json.dumps(_model_output()))
    monkeypatch.setattr(GeminiClient, "is_configured", property(lambda self: True))
    monkeypatch.setattr(GeminiClient, "generate_structured_from_image", fake)
    return fake


# --- Sanitização -----------------------------------------------------------------------------


def test_jpeg_remove_exif_xmp_e_comentarios_preservando_dados_da_imagem() -> None:
    result = sanitize_setup_image(_make_jpeg_with_metadata())
    assert result.mime_type == "image/jpeg"
    assert EXIF_SECRET not in result.data
    assert XMP_SECRET not in result.data
    assert b"comentario pessoal" not in result.data
    assert b"JFIF" in result.data
    assert result.data.endswith(b"\x12\x34\xff\x00\x56\xff\xd9")


def test_png_remove_chunks_de_metadados() -> None:
    result = sanitize_setup_image(_make_png_with_metadata())
    assert result.mime_type == "image/png"
    assert EXIF_SECRET not in result.data
    assert b"Fulano" not in result.data
    assert b"IHDR" in result.data and b"IDAT" in result.data and b"IEND" in result.data


def test_webp_remove_chunks_exif_xmp_e_zera_flags() -> None:
    result = sanitize_setup_image(_make_webp_with_metadata())
    assert result.mime_type == "image/webp"
    assert EXIF_SECRET not in result.data
    assert XMP_SECRET not in result.data
    assert b"VP8L" in result.data
    vp8x_flags = result.data[result.data.index(b"VP8X") + 8]
    assert vp8x_flags & 0x0C == 0
    assert struct.unpack("<I", result.data[4:8])[0] == len(result.data) - 8


@pytest.mark.parametrize(
    ("data", "code", "status_code"),
    [
        (b"", "empty_image", 422),
        (b"GIF89a" + bytes(20), "unsupported_format", 415),
        (b"\xff\xd8\xff\xe1\x00", "jpeg_truncated", 422),
        (b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\x0dIHDR", "png_truncated", 422),
        (b"RIFF\x00\x00\x00\x00WEBPVP8L\xff\x00\x00\x00", "webp_truncated", 422),
    ],
)
def test_sanitizacao_rejeita_imagens_invalidas(data: bytes, code: str, status_code: int) -> None:
    with pytest.raises(ImageValidationError) as exc_info:
        sanitize_setup_image(data)
    assert exc_info.value.code == code
    assert exc_info.value.status_code == status_code


def test_sanitizacao_rejeita_imagem_acima_do_limite() -> None:
    with pytest.raises(ImageValidationError) as exc_info:
        sanitize_setup_image(_make_jpeg_with_metadata(), max_bytes=10)
    assert exc_info.value.status_code == 413


# --- Regras de ressalva -----------------------------------------------------------------------


def test_foto_adequada_gera_observacoes_ordenadas_e_aviso_padrao() -> None:
    analysis = build_setup_analysis(VisionModelOutput.model_validate(_model_output()))
    assert [obs.category for obs in analysis.observations] == ["monitor_height", "chair_support"]
    assert analysis.observations[0].requires_confirmation is False
    assert analysis.observations[1].requires_confirmation is True
    assert analysis.limitations == [DISCLAIMER_LIMITATION]


def test_angulo_e_iluminacao_ruins_geram_ressalvas_e_exigem_confirmacao() -> None:
    output = _model_output(
        image_quality={
            "workstation_visible": True,
            "angle_adequate": False,
            "lighting_adequate": False,
            "person_visible": False,
        }
    )
    analysis = build_setup_analysis(VisionModelOutput.model_validate(output))
    assert len(analysis.limitations) == 3
    assert any("ângulo" in item for item in analysis.limitations)
    assert any("iluminação" in item for item in analysis.limitations)
    assert all(obs.requires_confirmation for obs in analysis.observations)
    assert analysis.observations[0].confidence == pytest.approx(0.72)


def test_posto_nao_visivel_retorna_sem_observacoes_e_com_aviso_de_pessoa() -> None:
    output = _model_output(
        image_quality={
            "workstation_visible": False,
            "angle_adequate": True,
            "lighting_adequate": True,
            "person_visible": True,
        }
    )
    analysis = build_setup_analysis(VisionModelOutput.model_validate(output))
    assert analysis.observations == []
    assert any("pessoa" in item for item in analysis.limitations)
    assert analysis.limitations[-1] == DISCLAIMER_LIMITATION


def test_descarta_categorias_desconhecidas_duplicadas_e_baixa_confianca() -> None:
    output = _model_output(
        observations=[
            {"category": "rosto", "status": "inadequado", "description": "x", "confidence": 0.9},
            {
                "category": "monitor_height",
                "status": "inadequado",
                "description": "Monitor baixo.",
                "confidence": 0.8,
            },
            {
                "category": "monitor_height",
                "status": "adequado",
                "description": "Duplicada.",
                "confidence": 0.8,
            },
            {
                "category": "lighting",
                "status": "inadequado",
                "description": "Reflexo.",
                "confidence": 0.1,
            },
        ]
    )
    analysis = build_setup_analysis(VisionModelOutput.model_validate(output))
    assert [obs.category for obs in analysis.observations] == ["monitor_height"]
    assert any("omitidos" in item for item in analysis.limitations)


# --- Agente de Visão ---------------------------------------------------------------------------


def _corrupted_output() -> str:
    output = _model_output()
    output["observations"][0]["description"] = "A posi\x14ao do monitor aparenta estar baixa."
    return json.dumps(output)


def test_agente_envia_ao_modelo_somente_imagem_sanitizada(fake_gemini: _FakeGemini) -> None:
    analysis, used_multimodal = VisionAgent(GeminiClient()).analyze(
        image_base64=_b64(_make_jpeg_with_metadata()),
        image_mime_type="image/png",  # declarado errado de propósito
    )
    assert used_multimodal is True
    assert analysis.observations[0].category == "monitor_height"
    assert fake_gemini.received[0].mime_type == "image/jpeg"
    assert EXIF_SECRET not in fake_gemini.received[0].data
    assert XMP_SECRET not in fake_gemini.received[0].data


def test_agente_refaz_chamada_quando_texto_vem_corrompido(fake_gemini: _FakeGemini) -> None:
    fake_gemini.responses = [_corrupted_output(), json.dumps(_model_output())]
    analysis, _ = VisionAgent(GeminiClient()).analyze(image_base64=_b64(_make_png_with_metadata()))
    assert len(fake_gemini.received) == 2
    assert analysis.observations[0].description.startswith("O monitor aparenta")


def test_agente_remove_caracteres_de_controle_se_corrupcao_persistir(
    fake_gemini: _FakeGemini,
) -> None:
    fake_gemini.responses = [_corrupted_output()]
    analysis, _ = VisionAgent(GeminiClient()).analyze(image_base64=_b64(_make_png_with_metadata()))
    assert len(fake_gemini.received) == 2
    assert analysis.observations[0].description == "A posiao do monitor aparenta estar baixa."


@pytest.mark.parametrize("response", [None, "nao e json", json.dumps({"observations": []})])
def test_agente_usa_checklist_com_ressalva_quando_modelo_falha(
    fake_gemini: _FakeGemini, response: str | None
) -> None:
    fake_gemini.responses = [response]
    analysis, used_multimodal = VisionAgent(GeminiClient()).analyze(
        image_base64=_b64(_make_png_with_metadata())
    )
    assert used_multimodal is False
    assert analysis.observations
    assert any("falhou" in item for item in analysis.limitations)


def test_cliente_sem_chave_nao_chama_modelo() -> None:
    assert (
        GeminiClient(api_key="").generate_structured_from_image(
            "prompt", b"\xff\xd8", "image/jpeg", VisionModelOutput
        )
        is None
    )


# --- Endpoint ----------------------------------------------------------------------------------


def test_endpoint_analisa_foto_sanitizada_sem_cache(fake_gemini: _FakeGemini) -> None:
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/setup/analyze",
            json={
                "image_base64": _b64(_make_jpeg_with_metadata()),
                "image_mime_type": "image/jpeg",
            },
        )
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert body["image_retained"] is False
    assert body["analysis"]["observations"][0]["category"] == "monitor_height"
    vision_step = next(step for step in body["agent_trace"] if step["agent"] == "vision")
    assert vision_step["status"] == "ok"
    assert EXIF_SECRET not in fake_gemini.received[0].data


@pytest.mark.parametrize(
    ("image", "status_code"),
    [
        (b"GIF89a" + bytes(20), 415),
        (b"\xff\xd8\xff\xe1\x00", 422),
    ],
)
def test_endpoint_rejeita_formato_invalido_sem_chamar_modelo(
    fake_gemini: _FakeGemini, image: bytes, status_code: int
) -> None:
    with TestClient(app) as client:
        resp = client.post("/api/v1/setup/analyze", json={"image_base64": _b64(image)})
    assert resp.status_code == status_code
    assert resp.headers["cache-control"] == "no-store"
    assert fake_gemini.received == []


def test_endpoint_rejeita_imagem_acima_de_5mb_com_413(fake_gemini: _FakeGemini) -> None:
    big = _make_jpeg_with_metadata() + bytes(5 * 1024 * 1024)
    with TestClient(app) as client:
        resp = client.post("/api/v1/setup/analyze", json={"image_base64": _b64(big)})
    assert resp.status_code == 413
    assert fake_gemini.received == []


@pytest.mark.parametrize("root_path", ["", "/ergoai"])
def test_validacao_do_endpoint_oculta_dados_da_foto_e_desativa_cache(
    fake_gemini: _FakeGemini, root_path: str,
) -> None:
    path = f"{root_path}/api/v1/setup/analyze"
    with TestClient(app, root_path=root_path) as client:
        responses = [
            client.post(path, json={"image_base64": {"valor": "conteudo_sintetico"}}),
            client.post(
                path, files={"image": ("origem.jpg", _make_jpeg_with_metadata(), "image/jpeg")}
            ),
            client.post(
                path,
                content=b'{"image_base64":"conteudo_sintetico",}',
                headers={"Content-Type": "application/json"},
            ),
        ]

    for response in responses:
        assert response.status_code == 422
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {"detail": "Dados inválidos para análise da foto do posto de trabalho."}
    assert fake_gemini.received == []


def test_endpoint_nao_cria_arquivos_nem_registra_imagem_em_log(
    fake_gemini: _FakeGemini,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    encoded = _b64(_make_jpeg_with_metadata())
    with caplog.at_level(logging.DEBUG), TestClient(app) as client:
        resp = client.post("/api/v1/setup/analyze", json={"image_base64": encoded})
    assert resp.status_code == 200
    assert list(tmp_path.iterdir()) == []
    assert EXIF_SECRET.decode() not in caplog.text
    assert encoded[:24] not in caplog.text
