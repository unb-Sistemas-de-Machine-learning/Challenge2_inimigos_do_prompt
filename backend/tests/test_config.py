"""Regressão do carregamento da configuração local da API."""

from pathlib import Path

from pytest import MonkeyPatch

from app.core.config import BACKEND_DIR, Settings


def test_settings_carrega_dotenv_e_resolve_chroma_relativo_ao_backend(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    for name in (
        "CHROMA_PERSIST_DIR",
        "RAG_MANIFEST_PATH",
        "RAG_EMBEDDER",
        "GEMINI_API_KEY",
        "GEMINI_MODEL",
        "ALLOWED_ORIGINS",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.chdir(tmp_path)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "CHROMA_PERSIST_DIR=./custom/chroma\n"
        "RAG_MANIFEST_PATH=./custom/manifest.json\n"
        "RAG_EMBEDDER=expected-model\n"
        "GEMINI_API_KEY=\n"
        "GEMINI_MODEL=local-model\n"
        "ALLOWED_ORIGINS=https://ergoai.example\n"
        "APP_ENV=development\n",
        encoding="utf-8",
    )

    settings = Settings(_env_file=env_file)

    assert settings.chroma_path == BACKEND_DIR / "custom" / "chroma"
    assert settings.manifest_path == BACKEND_DIR / "custom" / "manifest.json"
    assert settings.rag_embedder == "expected-model"
    assert settings.gemini_api_key.get_secret_value() == ""
    assert settings.gemini_model == "local-model"
    assert settings.allowed_origins == "https://ergoai.example"

    monkeypatch.setenv("GEMINI_MODEL", "deployed-model")
    monkeypatch.setenv("CHROMA_PERSIST_DIR", str(tmp_path))
    settings = Settings(_env_file=env_file)

    assert settings.gemini_model == "deployed-model"
    assert settings.chroma_path == tmp_path
