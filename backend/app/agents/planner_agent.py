"""Agente Planejador: organiza ajustes ergonômicos e rotina de pausas conforme a rotina do usuário."""

from __future__ import annotations

import math

from app.schemas.contracts import (
    BreakSchedule,
    EvidenceItem,
    PlanActionItem,
    SetupObservation,
    UserRoutineContext,
)

_DEVIATION_ACTIONS: dict[str, tuple[str, str, str]] = {
    "FORWARD_HEAD": (
        "monitor_height",
        "Eleve o monitor para que a borda superior fique próxima à linha dos olhos e aproxime o encosto da cadeira.",
        "Reduz a tendência de projeção anterior da cabeça durante longos blocos de leitura.",
    ),
    "TOO_CLOSE": (
        "desk_distance",
        "Afaste a tela para cerca de um braço de distância e aumente o zoom de fonte do sistema se necessário.",
        "Previne aproximação excessiva do rosto à tela e fadiga visual.",
    ),
    "SHOULDER_TILT": (
        "chair_support",
        "Nivele os apoios de braço e centralize o teclado/mouse à frente do tronco.",
        "Evita sobrecarga assimétrica de um dos ombros ao apoiar o peso lateralmente.",
    ),
    "HEAD_TILT": (
        "monitor_height",
        "Centralize o monitor principal diretamente à frente da cadeira.",
        "Reduz inclinação lateral mantida da cabeça durante o trabalho.",
    ),
    "ELEVATED_SHOULDERS": (
        "keyboard_mouse",
        "Ajuste a altura da cadeira ou superfície de apoio para manter cotovelos próximos de 90° e ombros relaxados.",
        "Diminui a tensão contínua da musculatura superior dos ombros.",
    ),
    "TRUNK_ROTATION": (
        "desk_distance",
        "Alinhe assento, teclado e monitor principal no mesmo eixo frontal.",
        "Evita torção prolongada do tronco ao alternar foco ou digitar.",
    ),
}

_OBSERVATION_ACTIONS: dict[str, tuple[str, str]] = {
    "monitor_height": (
        "Ajuste a altura da tela (suporte ou elevador de notebook com teclado externo) para alinhar o topo ao nível dos olhos.",
        "Baseado na observação visual do posto e nas diretrizes de posicionamento de tela da NR-17.",
    ),
    "chair_support": (
        "Regule o encosto lombar e a altura do assento para manter os pés totalmente apoiados no chão ou em apoio dedicado.",
        "Favorece estabilidade da postura sentada ao longo da jornada conforme a NR-17.",
    ),
    "lighting": (
        "Reposicione o monitor lateralmente em relação a janelas e fontes de luz para eliminar reflexos diretos.",
        "Melhora o conforto visual e evita inclinações compensatórias para fugir do brilho.",
    ),
    "keyboard_mouse": (
        "Mantenha teclado e mouse próximos ao corpo com antebraços apoiados e punhos em posição neutra.",
        "Reduz elevação dos ombros e esforço repetitivo durante a digitação.",
    ),
    "desk_distance": (
        "Organize os itens de uso frequente na zona de alcance próximo e posicione a tela a distância confortável.",
        "Diminui inclinação anterior do tronco e fadiga ocular.",
    ),
}


class PlannerAgent:
    """Organiza plano de ajustes ergonômicos priorizados e rotina personalizada de pausas ativas."""

    def build_plan(
        self,
        *,
        routine: UserRoutineContext,
        observations: list[SetupObservation] | None = None,
        evidence: list[EvidenceItem] | None = None,
    ) -> tuple[list[PlanActionItem], BreakSchedule]:
        actions: list[PlanActionItem] = []
        seen_actions: set[str] = set()
        has_official_evidence = bool(evidence)
        evidence_suffix = (
            f" (Respaldado por {len(evidence)} trecho(s) oficial(is) recuperado(s).)"
            if has_official_evidence and evidence
            else ""
        )

        # 1. Prioridade alta: observações inadequadas vindas do Agente de Visão
        for obs in observations or []:
            if obs.status != "inadequado":
                continue
            action_text, rationale = _OBSERVATION_ACTIONS.get(
                obs.category,
                (
                    f"Revise o item '{obs.category}' no posto de trabalho: {obs.description}",
                    "Observação estruturada do Agente de Visão que requer confirmação local.",
                ),
            )
            if action_text not in seen_actions:
                seen_actions.add(action_text)
                actions.append(
                    PlanActionItem(
                        priority="alta",
                        category=obs.category,
                        action=action_text,
                        rationale=f"{rationale}{evidence_suffix}",
                        requires_confirmation=obs.requires_confirmation,
                    )
                )

        # 2. Prioridade alta/média: desvios dominantes relatados ou detectados na rotina
        for raw_dev in routine.dominant_deviations:
            key = raw_dev.strip().upper()
            if key not in _DEVIATION_ACTIONS:
                continue
            category, action_text, rationale = _DEVIATION_ACTIONS[key]
            if action_text not in seen_actions:
                seen_actions.add(action_text)
                actions.append(
                    PlanActionItem(
                        priority="alta" if len(actions) < 2 else "media",
                        category=category,
                        action=action_text,
                        rationale=f"{rationale}{evidence_suffix}",
                        requires_confirmation=False,
                    )
                )

        # 3. Ajuste específico por tipo de equipamento
        if routine.equipment_type == "notebook":
            nb_action = (
                "Utilize suporte elevatório para o notebook combinado com teclado e mouse "
                "externos quando trabalhar por períodos prolongados."
            )
            if nb_action not in seen_actions:
                seen_actions.add(nb_action)
                actions.append(
                    PlanActionItem(
                        priority="media",
                        category="equipment_setup",
                        action=nb_action,
                        rationale=(
                            "Notebooks sem suporte tendem a induzir flexão cervical contínua."
                            f"{evidence_suffix}"
                        ),
                        requires_confirmation=False,
                    )
                )
        elif routine.equipment_type == "dual_monitor":
            dual_action = (
                "Posicione o monitor principal exatamente à sua frente e o secundário em "
                "ângulo suave ao lado, evitando rotação mantida do pescoço e tronco."
            )
            if dual_action not in seen_actions:
                seen_actions.add(dual_action)
                actions.append(
                    PlanActionItem(
                        priority="media",
                        category="equipment_setup",
                        action=dual_action,
                        rationale=(
                            "Reduz assimetrias cervicais e rotação axial em setups com duas telas."
                            f"{evidence_suffix}"
                        ),
                        requires_confirmation=False,
                    )
                )

        # 4. Garante ao menos uma ação preventiva de manutenção postural
        if not actions:
            actions.append(
                PlanActionItem(
                    priority="baixa",
                    category="posture_maintenance",
                    action=(
                        "Mantenha a calibração postural atualizada ao alternar ambiente e "
                        "preserve o alinhamento neutro de cabeça, ombros e apoio lombar."
                    ),
                    rationale=f"Prevenção contínua de hábitos sedentários e desvios graduais.{evidence_suffix}",
                    requires_confirmation=False,
                )
            )

        # 5. Rotina personalizada de pausas ativas (RF21 / OMS 2020)
        # Jornadas mais longas (>= 8h) recomendam pausas de 3–5 min; intervalos <= 30 min usam 2 min.
        recommended_interval = min(routine.break_interval_minutes, 60)
        if routine.work_hours_per_day >= 8.0 and recommended_interval > 50:
            recommended_interval = 45

        if recommended_interval <= 30:
            break_duration = 2
        elif routine.work_hours_per_day >= 8.0:
            break_duration = 5
        else:
            break_duration = 3

        daily_breaks_target = max(
            1,
            min(20, math.floor((routine.work_hours_per_day * 60) / recommended_interval)),
        )

        break_schedule = BreakSchedule(
            interval_minutes=recommended_interval,
            break_duration_minutes=break_duration,
            daily_breaks_target=daily_breaks_target,
            guidance=(
                f"Para sua jornada de {routine.work_hours_per_day:.0f}h/dia, realize cerca de "
                f"{daily_breaks_target} pausas ativas de {break_duration} minutos a cada "
                f"{recommended_interval} minutos: levante-se, descanse o foco visual olhando "
                "para longe e movimente-se levemente fora da cadeira."
            ),
        )

        return actions, break_schedule
