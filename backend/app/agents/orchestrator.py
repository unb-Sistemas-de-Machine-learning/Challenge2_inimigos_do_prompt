"""Orquestrador Multiagente do ErgoAI (Visão, RAG, Planejador e Crítico de Segurança — Issue #9)."""

from __future__ import annotations

import time
from uuid import uuid4

from app.agents.planner_agent import PlannerAgent
from app.agents.rag_agent import RagAgent
from app.agents.safety_critic_agent import SafetyCriticAgent
from app.agents.vision_agent import VisionAgent
from app.rag.pipeline import RagPipeline
from app.schemas.contracts import (
    AgentTraceStep,
    ErgonomicPlanRequest,
    ErgonomicPlanResponse,
    SetupAnalysis,
    SetupAnalyzeRequest,
    SetupAnalyzeResponse,
)


class MultiAgentOrchestrator:
    """Coordena os 4 agentes especializados com rastreabilidade (`agent_trace`) e sem PII."""

    def __init__(
        self,
        *,
        rag_pipeline: RagPipeline,
        vision_agent: VisionAgent | None = None,
        rag_agent: RagAgent | None = None,
        planner_agent: PlannerAgent | None = None,
        safety_critic: SafetyCriticAgent | None = None,
    ) -> None:
        self.vision_agent = vision_agent or VisionAgent(llm_client=rag_pipeline.llm_client)
        self.rag_agent = rag_agent or RagAgent(rag_pipeline=rag_pipeline)
        self.planner_agent = planner_agent or PlannerAgent()
        self.safety_critic = safety_critic or SafetyCriticAgent()

    def build_ergonomic_plan(self, request: ErgonomicPlanRequest) -> ErgonomicPlanResponse:
        """Executa: SafetyCritic (pré) -> RAG -> Planejador -> SafetyCritic (pós)."""
        trace: list[AgentTraceStep] = []

        # 1. Pré-checagem clínica do Agente Crítico de Segurança
        t0 = time.perf_counter()
        pre_safety = self.safety_critic.pre_check_input(
            request.question,
            request.routine.user_notes,
        )
        t_pre = round((time.perf_counter() - t0) * 1000, 3)
        if not pre_safety.approved:
            trace.append(
                AgentTraceStep(
                    agent="safety_critic",
                    status="blocked",
                    latency_ms=t_pre,
                    summary=pre_safety.reason,
                )
            )
            return ErgonomicPlanResponse(
                plan_id=uuid4(),
                mode="refused_out_of_scope",
                actions=[],
                break_schedule=None,
                evidence=[],
                safety=pre_safety,
                agent_trace=trace,
            )

        trace.append(
            AgentTraceStep(
                agent="safety_critic",
                status="ok",
                latency_ms=t_pre,
                summary="Pré-checagem de escopo ergonômico aprovada.",
            )
        )

        # 2. Agente RAG recupera diretrizes literais nas fontes oficiais
        t1 = time.perf_counter()
        evidence = self.rag_agent.retrieve_for_context(
            routine=request.routine,
            observations=request.observations,
            question=request.question,
            top_k=request.top_k,
        )
        t_rag = round((time.perf_counter() - t1) * 1000, 3)
        trace.append(
            AgentTraceStep(
                agent="rag",
                status="ok" if evidence else "fallback",
                latency_ms=t_rag,
                summary=f"{len(evidence)} trecho(s) literal(is) recuperado(s) da base oficial.",
            )
        )

        # 3. Agente Planejador organiza ajustes ergonômicos e rotina de pausas
        t2 = time.perf_counter()
        actions, break_schedule = self.planner_agent.build_plan(
            routine=request.routine,
            observations=request.observations,
            evidence=evidence,
        )
        t_plan = round((time.perf_counter() - t2) * 1000, 3)
        trace.append(
            AgentTraceStep(
                agent="planner",
                status="ok",
                latency_ms=t_plan,
                summary=(
                    f"{len(actions)} ajuste(s) priorizado(s) e rotina de pausas a cada "
                    f"{break_schedule.interval_minutes} min."
                ),
            )
        )

        # 4. Pós-checagem do Agente Crítico (valida respaldo literal + ausência de prescrição)
        t3 = time.perf_counter()
        post_safety = self.safety_critic.review_plan(
            actions=actions,
            evidence=evidence,
            extra_texts=[break_schedule.guidance],
        )
        t_post = round((time.perf_counter() - t3) * 1000, 3)
        trace.append(
            AgentTraceStep(
                agent="safety_critic",
                status="ok" if post_safety.approved else "blocked",
                latency_ms=t_post,
                summary=post_safety.reason,
            )
        )

        if not post_safety.approved:
            return ErgonomicPlanResponse(
                plan_id=uuid4(),
                mode="refused_out_of_scope",
                actions=[],
                break_schedule=None,
                evidence=[],
                safety=post_safety,
                agent_trace=trace,
            )

        mode = "multiagent_grounded" if post_safety.evidence_verified else "multiagent_fallback"
        return ErgonomicPlanResponse(
            plan_id=uuid4(),
            mode=mode,
            actions=actions,
            break_schedule=break_schedule,
            evidence=evidence,
            safety=post_safety,
            agent_trace=trace,
        )

    def analyze_setup_and_plan(self, request: SetupAnalyzeRequest) -> SetupAnalyzeResponse:
        """Executa o fluxo completo: Crítico (pré) -> Visão -> RAG -> Planejador -> Crítico (pós)."""
        trace: list[AgentTraceStep] = []

        # 1. Pré-checagem de escopo em notas do usuário
        t0 = time.perf_counter()
        pre_safety = self.safety_critic.pre_check_input(
            request.routine.user_notes,
            " ".join(request.manual_cues),
        )
        t_pre = round((time.perf_counter() - t0) * 1000, 3)
        if not pre_safety.approved:
            trace.append(
                AgentTraceStep(
                    agent="safety_critic",
                    status="blocked",
                    latency_ms=t_pre,
                    summary=pre_safety.reason,
                )
            )
            empty_analysis = SetupAnalysis(
                analysis_id=uuid4(),
                observations=[],
                limitations=["Requisição bloqueada pelo Agente Crítico de Segurança (RF20/RN07)."],
            )
            blocked_plan = ErgonomicPlanResponse(
                plan_id=uuid4(),
                mode="refused_out_of_scope",
                actions=[],
                break_schedule=None,
                evidence=[],
                safety=pre_safety,
                agent_trace=trace,
            )
            return SetupAnalyzeResponse(
                analysis=empty_analysis,
                plan=blocked_plan,
                evidence=[],
                safety=pre_safety,
                agent_trace=trace,
                image_retained=False,
            )

        # 2. Agente de Visão (processamento em memória, sem retenção de imagem)
        t1 = time.perf_counter()
        analysis, used_multimodal = self.vision_agent.analyze(
            image_base64=request.image_base64,
            image_mime_type=request.image_mime_type,
            routine=request.routine,
            manual_cues=request.manual_cues,
        )
        t_vision = round((time.perf_counter() - t1) * 1000, 3)
        trace.append(
            AgentTraceStep(
                agent="vision",
                status="ok" if used_multimodal else "fallback",
                latency_ms=t_vision,
                summary=(
                    f"{len(analysis.observations)} observação(ões) estruturada(s) extraída(s) "
                    f"({'multimodal' if used_multimodal else 'fallback estruturado'})."
                ),
            )
        )

        # 3. Delega RAG + Planejador + Crítico ao fluxo de planejamento
        plan = self.build_ergonomic_plan(
            ErgonomicPlanRequest(
                routine=request.routine,
                observations=analysis.observations,
                top_k=3,
            )
        )
        full_trace = [*trace, *plan.agent_trace]
        return SetupAnalyzeResponse(
            analysis=analysis,
            plan=plan,
            evidence=plan.evidence,
            safety=plan.safety,
            agent_trace=full_trace,
            image_retained=False,
        )
