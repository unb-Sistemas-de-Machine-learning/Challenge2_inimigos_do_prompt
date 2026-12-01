"""Testes básicos de saúde e rotas iniciais da API."""

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_check() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_knowledge_status() -> None:
    response = client.get("/api/v1/knowledge/status")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] in {"indexed", "not_indexed"}
    assert body["retrieval_mode"] in {"hybrid_chroma_bm25", "bm25_only", "unavailable"}
    assert isinstance(body["embedder_loaded"], bool)
    assert "degraded_reason" in body
