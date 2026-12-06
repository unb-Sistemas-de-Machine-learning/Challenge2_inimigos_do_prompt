"""Configuração do backend a partir do ambiente e do arquivo local opcional."""

from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
KNOWLEDGE_BASE_DIR = BACKEND_DIR.parent / "knowledge_base"
CORPUS_CHUNKS_PATH = KNOWLEDGE_BASE_DIR / "corpus" / "chunks.jsonl"
KB_MANIFEST_PATH = KNOWLEDGE_BASE_DIR / "processed" / "manifest.json"
DEFAULT_CHROMA_DIR = "data/chroma"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    chroma_persist_dir: str = DEFAULT_CHROMA_DIR
    rag_manifest_path: str = ""
    rag_embedder: str = ""
    gemini_api_key: SecretStr = SecretStr("")
    gemini_model: str = "gemini-2.5-flash"
    allowed_origins: str = "http://localhost:5173,http://localhost:8000"

    @property
    def chroma_path(self) -> Path:
        path = Path(self.chroma_persist_dir or DEFAULT_CHROMA_DIR)
        return path if path.is_absolute() else (BACKEND_DIR / path).resolve()

    @property
    def manifest_path(self) -> Path | None:
        if self.rag_manifest_path:
            return (BACKEND_DIR / self.rag_manifest_path).resolve()
        default_index = (BACKEND_DIR / DEFAULT_CHROMA_DIR).resolve()
        if self.rag_embedder.strip() and self.chroma_path.resolve() != default_index:
            return None
        return KB_MANIFEST_PATH
