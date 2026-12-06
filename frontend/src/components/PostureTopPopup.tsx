import { KNOWLEDGE_CARDS } from '../data/knowledgeCards';
import type { DeviationType } from '../types/contracts';

interface PostureTopPopupProps {
  deviation: DeviationType;
  recommendationText?: string | null;
  sourceLabel?: string | null;
  onDismiss: (deviation: DeviationType) => void;
  onFalseAlert: (deviation: DeviationType) => void;
}

export function PostureTopPopup({
  deviation,
  recommendationText,
  sourceLabel,
  onDismiss,
  onFalseAlert,
}: PostureTopPopupProps) {
  const card = KNOWLEDGE_CARDS[deviation];
  const message = (recommendationText?.trim() || card.acaoRecomendada).trim();
  const origin =
    sourceLabel?.trim() ||
    card.fonte ||
    card.avisoHeuristica ||
    'Heurística ergonômica do ErgoAI';

  return (
    <div
      className="posture-top-popup"
      role="status"
      aria-live="polite"
      aria-label={`Alerta de postura: ${card.titulo}`}
    >
      <div className="posture-top-popup-accent" aria-hidden="true" />
      <img
        src="/assets/img/logo.png"
        alt="ErgoAI"
        className="posture-top-popup-logo"
      />
      <div className="posture-top-popup-content">
        <div className="posture-top-popup-header">
          <span className="posture-top-popup-badge">Fora da postura</span>
          <strong className="posture-top-popup-title">{card.titulo}</strong>
        </div>
        <p className="posture-top-popup-body">{message}</p>
        <small className="posture-top-popup-source">{origin}</small>
      </div>
      <div className="posture-top-popup-actions">
        <button
          type="button"
          className="posture-top-popup-btn posture-top-popup-btn-false"
          onClick={() => onFalseAlert(deviation)}
          title="Marca como falso alerta e aumenta a tolerância local"
        >
          Falso alerta
        </button>
        <button
          type="button"
          className="posture-top-popup-btn posture-top-popup-btn-close"
          onClick={() => onDismiss(deviation)}
          aria-label={`Dispensar alerta de ${card.titulo}`}
        >
          Dispensar
        </button>
      </div>
    </div>
  );
}
