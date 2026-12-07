/**
 * Contratos de dados da API (SPEC.md §9) e do armazenamento local (SPEC.md §11.2) do ErgoAI.
 *
 * - Contratos JSON de API/eventos: inglês e snake_case (espelho de backend/app/schemas/contracts.py).
 * - Armazenamento local (IndexedDB / LocalStorage): inglês e camelCase (SPEC.md §11.2).
 * - Datas em ISO 8601 (string). NUNCA armazenar imagens da webcam (RNF02).
 * - Mudanças de formato no armazenamento local devem incrementar SCHEMA_VERSION e DB_VERSION.
 */

export type CameraMode = 'frontal' | 'lateral';
export type FeedbackType = 'helpful' | 'false_alert';

/** Padrões geométricos monitorados pelo motor postural (postureEngine.ts). */
export type DeviationType =
  | 'FORWARD_HEAD'
  | 'TOO_CLOSE'
  | 'SHOULDER_TILT'
  | 'HEAD_TILT'
  | 'ELEVATED_SHOULDERS'
  | 'TRUNK_ROTATION';

/** Todos os códigos de cartões de conhecimento (inclui eventos temporais/ausência). */
export type KnowledgeCardType = DeviationType | 'PROLONGED_ABSENCE' | 'BREAK_NEEDED';

export type KnowledgeCardSourceKind = 'oficial' | 'heuristica';

export interface KnowledgeCard {
  id: string;
  tipo: KnowledgeCardType;
  titulo: string;
  severidadeLabel: string;
  orientacaoCurta: string;
  acaoRecomendada: string;
  tipoFonte: KnowledgeCardSourceKind;
  fonte: string | null;
  fonteId: string | null;
  versaoFonte: string | null;
  secao: string | null;
  pagina: number | null;
  trechoEvidencia: string | null;
  avisoHeuristica: string | null;
  versaoCartao: string;
  status: 'rascunho' | 'aprovado';
}

/** A lista oficial de códigos de desvio fica em knowledge_base/cards/_tipos_desvio.yaml. */
export type DeviationCode = string;

// ============================================================================
// Contratos JSON de API e eventos — SPEC.md §9 (snake_case)
// Espelho de backend/app/schemas/contracts.py
// ============================================================================

export interface PostureFeatures {
  head_forward_offset: number;
  trunk_inclination: number;
  shoulder_asymmetry: number;
  apparent_face_scale: number;
}

export interface PostureClassification {
  label: string;
  confidence: number;
}

/** SPEC.md §9.1 */
export interface PostureEvent {
  event_id: string;
  timestamp: string;
  camera_mode: CameraMode;
  landmarks_confidence: number;
  duration_minutes: number;
  features: PostureFeatures;
  classification: PostureClassification;
  user_context?: string;
}

export interface EvidenceItem {
  document_id: string;
  source: string;
  section?: string;
  page?: number;
  url?: string | null;
  exact_quote: string;
}

/** SPEC.md §9.3 */
export interface GroundedRecommendation {
  recommendation_id: string;
  recommendation: string;
  category: string;
  confidence: number;
  evidence: EvidenceItem[];
}

/** SPEC.md §9.4 */
export interface SafetyDecision {
  approved: boolean;
  scope: string;
  evidence_verified: boolean;
  requires_professional: boolean;
  reason: string;
}

export interface SetupObservation {
  category: string;
  description: string;
  confidence: number;
  requires_confirmation: boolean;
}

/** SPEC.md §9.2 */
export interface SetupAnalysis {
  analysis_id: string;
  observations: SetupObservation[];
  limitations: string[];
}

export interface SetupPlanAction {
  category: string;
  priority: 'alta' | 'media' | 'baixa';
  action: string;
  rationale: string;
  requires_confirmation: boolean;
}

export interface SetupAnalyzeResponse {
  analysis: SetupAnalysis;
  plan: { actions: SetupPlanAction[] };
  safety: Pick<SafetyDecision, 'approved' | 'reason'>;
}

export interface ChatRequest {
  question: string;
  top_k?: number;
}

export type ChatMode =
  | 'rag_llm'
  | 'rag_extractive'
  | 'insufficient_evidence'
  | 'refused_out_of_scope';

export interface ChatResponse {
  answer: string;
  grounded: boolean;
  confidence: number;
  mode: ChatMode;
  evidence: EvidenceItem[];
  safety?: SafetyDecision | null;
}

export type RecommendationMode = 'rag_llm' | 'rag_extractive' | 'insufficient_evidence';

export interface RecommendationResponse extends GroundedRecommendation {
  safety: SafetyDecision;
  mode: RecommendationMode;
  local_alerts_independent: boolean;
}

export interface KnowledgeStatusResponse {
  status: 'indexed' | 'not_indexed';
  detail: string;
  chroma_chunks: number;
  corpus_chunks: number;
  retrieval_mode: 'hybrid_chroma_bm25' | 'bm25_only' | 'bm25_corpus' | 'unavailable';
  metadata_schema?: string | null;
  embedder?: string | null;
  embedder_loaded: boolean;
  degraded_reason?: string | null;
}

export interface FeedbackRequest {
  event_id: string;
  feedback_type: FeedbackType;
}

export interface FeedbackResponse {
  status: string;
  event_id: string;
}

// ============================================================================
// Contratos de Auditoria e Observabilidade (RF19 / RNF14)
// Espelho de backend/app/schemas/audit.py
// ============================================================================

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ModelCallAudit {
  model: string;
  provider: string;
  latency_ms: number;
  success: boolean;
  error_type?: string | null;
  token_usage: TokenUsage;
}

export type AuditEventType =
  | 'http_request'
  | 'recommendation'
  | 'chat'
  | 'feedback'
  | 'llm_call'
  | 'error';

export interface AuditEvent {
  audit_id: string;
  timestamp: string;
  event_type: AuditEventType;
  endpoint: string;
  method: string;
  status_code: number;
  latency_ms: number;
  mode?: string | null;
  category?: string | null;
  grounded?: boolean | null;
  confidence?: number | null;
  evidence: EvidenceItem[];
  safety?: SafetyDecision | null;
  model_call?: ModelCallAudit | null;
  error_type?: string | null;
}

export interface ExperimentSummary {
  experiment_id: string;
  file_name: string;
  version?: string | null;
  summary_metrics: Record<string, unknown>;
}

export interface AuditEventsResponse {
  total: number;
  items: AuditEvent[];
}

export interface AuditSummaryResponse {
  total_requests: number;
  total_errors: number;
  error_rate: number;
  latency_ms_avg: number;
  latency_ms_p95: number;
  total_model_calls: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  safety_approved_count: number;
  safety_refused_count: number;
  rag_evidence_events_count: number;
  experiments: ExperimentSummary[];
  pii_policy: string;
}

// ============================================================================
// Armazenamento local (IndexedDB / LocalStorage) — SPEC.md §11.2 (camelCase)
// ============================================================================

export const SCHEMA_VERSION = 2;

export const DB_NAME = 'ergoai';
export const DB_VERSION = 2;
export const STORES = {
  sessions: 'sessions',
  events: 'events',
  feedbacks: 'feedbacks',
  userParameters: 'userParameters',
} as const;

export interface UserSettings {
  cameraMode: CameraMode;
  notificationEnabled: boolean;
  breakIntervalMinutes: number;
  postureSensitivity: number;
}

/** Valores de referência da calibração: apenas números (ângulos/razões), sem imagens. */
export interface Calibration {
  createdAt: string;
  referenceFeatures: Record<string, number>;
  cameraMode: CameraMode;
  visionModelVersion?: string;
}

/**
 * Cada ajuste de tolerância cria uma NOVA versão (nunca sobrescreve a anterior),
 * para os resultados serem reproduzíveis. Ajustes de feedback (RF11) só afetam estas
 * tolerâncias locais; a bateria de avaliação (RNF07) usa parâmetros congelados à parte.
 */
export interface UserParameters {
  id: string; // referenciado por Session.parametersVersion
  createdAt: string;
  origin: 'default' | 'feedback_adjustment' | 'manual';
  tolerances: Record<string, number>;
}

export interface Session {
  id: string;
  startedAt: string;
  endedAt?: string;
  durationSeconds: number;
  alertsCount: number;
  postureMetrics: Record<string, number>;
  parametersVersion?: string; // id de UserParameters
  calibration?: Calibration;
  appVersion?: string;
}

export interface SessionEvent {
  id: string;
  sessionId: string;
  timestamp: string;
  type: DeviationCode;
  durationMs: number;
  confidence: number; // 0 a 1 (RN04/RN05)
  triggeredAlert: boolean;
  /** Rastreabilidade: qual cartão e qual versão da base geraram a orientação mostrada. */
  cardId: string | null;
  cardVersion: string | null;
  knowledgeBaseVersion: string | null;
}

/** Opinião do usuário. NÃO é rótulo verdadeiro: serve ao ajuste de tolerância, não à métrica (RNF07). */
export interface UserFeedback {
  id: string;
  eventId: string;
  type: FeedbackType;
  createdAt: string;
}
