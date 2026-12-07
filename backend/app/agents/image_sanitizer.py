"""Validação e remoção defensiva de metadados da foto do setup, estritamente em memória.

Implementa os controles de backend de `docs/privacidade-foto-setup.md` §2: identificação do
formato (JPEG, PNG ou WebP) pelos *magic bytes* (não pelo nome nem pelo Content-Type declarado), limite de tamanho e
descarte de EXIF/XMP/IPTC/comentários antes de qualquer envio ao modelo multimodal. Nenhum byte
é gravado em disco.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024

_JPEG_SOI = b"\xff\xd8"
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

# APP1 (EXIF/XMP), APP2..APP15 (ICC, IPTC/Photoshop em APP13, etc.) e COM.
# APP0 (JFIF) é preservado por ser necessário à decodificação de alguns leitores.
_JPEG_STRIPPED_MARKERS = frozenset({*range(0xE1, 0xF0), 0xFE})
_JPEG_STANDALONE_MARKERS = frozenset({0x01, *range(0xD0, 0xD8)})
_JPEG_SOS = 0xDA
_JPEG_EOI = 0xD9

# Chunks PNG que podem carregar metadados pessoais (textos livres, EXIF, data de modificação).
_PNG_STRIPPED_CHUNKS = frozenset({b"eXIf", b"tEXt", b"iTXt", b"zTXt", b"tIME"})

# WebP (RIFF): chunks EXIF/XMP são removidos e as flags correspondentes do VP8X são zeradas.
_WEBP_STRIPPED_CHUNKS = frozenset({b"EXIF", b"XMP "})
_WEBP_VP8X_METADATA_FLAGS = 0x08 | 0x04


class ImageValidationError(ValueError):
    """Imagem rejeitada; `code` é um identificador genérico seguro para logs."""

    def __init__(self, code: str, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


@dataclass(frozen=True)
class SanitizedImage:
    data: bytes
    mime_type: str


def detect_mime_type(data: bytes) -> str | None:
    if data.startswith(_JPEG_SOI):
        return "image/jpeg"
    if data.startswith(_PNG_SIGNATURE):
        return "image/png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _strip_jpeg_metadata(data: bytes) -> bytes:
    out = bytearray(_JPEG_SOI)
    pos = 2
    size = len(data)
    while pos < size:
        if data[pos] != 0xFF:
            raise ImageValidationError("jpeg_malformed", "Estrutura JPEG inválida.")
        marker = data[pos + 1] if pos + 1 < size else None
        if marker is None:
            raise ImageValidationError("jpeg_truncated", "Arquivo JPEG truncado.")
        if marker == 0xFF:  # bytes de preenchimento entre segmentos
            pos += 1
            continue
        if marker in _JPEG_STANDALONE_MARKERS:
            out += data[pos : pos + 2]
            pos += 2
            continue
        if marker == _JPEG_EOI:
            out += data[pos : pos + 2]
            return bytes(out)
        if pos + 4 > size:
            raise ImageValidationError("jpeg_truncated", "Arquivo JPEG truncado.")
        (length,) = struct.unpack(">H", data[pos + 2 : pos + 4])
        segment_end = pos + 2 + length
        if length < 2 or segment_end > size:
            raise ImageValidationError("jpeg_malformed", "Segmento JPEG inválido.")
        if marker == _JPEG_SOS:
            # Após o SOS vem o fluxo comprimido até o EOI: copiado sem alterações.
            out += data[pos:]
            return bytes(out)
        if marker not in _JPEG_STRIPPED_MARKERS:
            out += data[pos:segment_end]
        pos = segment_end
    raise ImageValidationError("jpeg_truncated", "Arquivo JPEG sem dados de imagem.")


def _strip_png_metadata(data: bytes) -> bytes:
    out = bytearray(_PNG_SIGNATURE)
    pos = len(_PNG_SIGNATURE)
    size = len(data)
    while pos < size:
        if pos + 8 > size:
            raise ImageValidationError("png_truncated", "Arquivo PNG truncado.")
        (length,) = struct.unpack(">I", data[pos : pos + 4])
        chunk_type = data[pos + 4 : pos + 8]
        chunk_end = pos + 12 + length  # length + type + data + CRC
        if chunk_end > size:
            raise ImageValidationError("png_truncated", "Arquivo PNG truncado.")
        if chunk_type not in _PNG_STRIPPED_CHUNKS:
            out += data[pos:chunk_end]
        pos = chunk_end
        if chunk_type == b"IEND":
            return bytes(out)
    raise ImageValidationError("png_truncated", "Arquivo PNG sem chunk IEND.")


def _strip_webp_metadata(data: bytes) -> bytes:
    body = bytearray()
    pos = 12
    size = len(data)
    while pos < size:
        if pos + 8 > size:
            raise ImageValidationError("webp_truncated", "Arquivo WebP truncado.")
        fourcc = data[pos : pos + 4]
        (length,) = struct.unpack("<I", data[pos + 4 : pos + 8])
        chunk_end = pos + 8 + length + (length & 1)  # payload alinhado em 2 bytes
        if pos + 8 + length > size:
            raise ImageValidationError("webp_truncated", "Arquivo WebP truncado.")
        if fourcc not in _WEBP_STRIPPED_CHUNKS:
            chunk = bytearray(data[pos : min(chunk_end, size)])
            if fourcc == b"VP8X" and length >= 1:
                chunk[8] &= ~_WEBP_VP8X_METADATA_FLAGS & 0xFF
            body += chunk
        pos = chunk_end
    if not body:
        raise ImageValidationError("webp_truncated", "Arquivo WebP sem dados de imagem.")
    return b"RIFF" + struct.pack("<I", len(body) + 4) + b"WEBP" + bytes(body)


def sanitize_setup_image(
    data: bytes, *, max_bytes: int = DEFAULT_MAX_IMAGE_BYTES
) -> SanitizedImage:
    """Valida formato/tamanho e devolve a imagem sem metadados, sem tocar o disco."""
    if not data:
        raise ImageValidationError("empty_image", "Nenhuma imagem foi enviada.")
    if len(data) > max_bytes:
        raise ImageValidationError(
            "image_too_large",
            f"A imagem excede o limite de {max_bytes // (1024 * 1024)} MB.",
            status_code=413,
        )
    mime_type = detect_mime_type(data)
    if mime_type == "image/jpeg":
        return SanitizedImage(data=_strip_jpeg_metadata(data), mime_type=mime_type)
    if mime_type == "image/png":
        return SanitizedImage(data=_strip_png_metadata(data), mime_type=mime_type)
    if mime_type == "image/webp":
        return SanitizedImage(data=_strip_webp_metadata(data), mime_type=mime_type)
    raise ImageValidationError(
        "unsupported_format",
        "Formato não suportado. Envie uma foto JPEG, PNG ou WebP.",
        status_code=415,
    )
