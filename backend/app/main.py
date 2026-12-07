"""Aplicação FastAPI principal do ErgoAI."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import routes
from app.api.audit_routes import router as audit_router
from app.core.config import Settings
from app.observability.middleware import ObservabilityMiddleware


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    """Inicializa o retriever híbrido e o pipeline RAG no ciclo de vida da API."""
    retriever = routes._get_knowledge_retriever()
    application.state.retriever = retriever
    application.state.rag_pipeline = routes.build_rag_pipeline(retriever)
    try:
        yield
    finally:
        application.state.retriever = None
        application.state.rag_pipeline = None


app = FastAPI(
    title="ErgoAI API",
    version="0.1.0",
    description="API de RAG, recomendações ergonômicas e análise de setup do ErgoAI.",
    lifespan=lifespan,
)

allowed_origins = Settings().allowed_origins.split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in allowed_origins if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(ObservabilityMiddleware)
app.include_router(routes.router)
app.include_router(audit_router)


@app.exception_handler(RequestValidationError)
async def handle_request_validation_error(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    if request.scope.get("endpoint") is routes.analyze_setup:
        # A resposta padrão de validação ecoa o campo inválido, que pode conter a foto.
        return JSONResponse(
            status_code=422,
            content={"detail": "Dados inválidos para análise da foto do posto de trabalho."},
            headers=routes.SETUP_NO_STORE_HEADERS,
        )
    return await request_validation_exception_handler(request, exc)


@app.get("/health", tags=["health"])
def health_check() -> dict[str, str]:
    """Verifica a disponibilidade da API."""
    return {"status": "ok"}
