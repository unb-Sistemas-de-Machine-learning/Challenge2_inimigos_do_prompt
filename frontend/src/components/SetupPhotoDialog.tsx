import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, PointerEvent } from 'react';
import { analyzeSetupPhoto } from '../services/api';
import type { SetupAnalyzeResponse } from '../types/contracts';
import {
  MAX_SETUP_PHOTO_BYTES,
  SETUP_PHOTO_TYPES,
  drawSetupPhoto,
  encodeSetupPhoto,
  maskBetween,
  photoSize,
  type PhotoMask,
  type PhotoPoint,
} from './setupPhotoImage';
import '../styles/setupPhoto.css';

const uploadEnabled = import.meta.env.VITE_SETUP_ANALYSIS_ENABLED === 'true';

export function SetupPhotoDialog() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className="btn-ink btn-white setup-photo-trigger"
        aria-haspopup="dialog"
        onClick={() => {
          dialogRef.current?.showModal();
          setOpen(true);
        }}
      >
        Foto do posto de trabalho
      </button>
      <dialog
        ref={dialogRef}
        className="setup-photo-dialog"
        aria-labelledby="setup-photo-title"
        onClose={() => setOpen(false)}
      >
        <header className="setup-photo-header">
          <h2 id="setup-photo-title">Foto do posto de trabalho</h2>
          <button type="button" className="btn-ink btn-white" onClick={() => dialogRef.current?.close()}>
            Fechar
          </button>
        </header>
        {open && <SetupPhotoEditor />}
      </dialog>
    </>
  );
}

function SetupPhotoEditor() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bitmapRef = useRef<ImageBitmap | null>(null);
  const selectionId = useRef(0);
  const requestRef = useRef<AbortController | null>(null);
  const drag = useRef<{ id: number; start: PhotoPoint } | null>(null);
  const [photo, setPhoto] = useState<ImageBitmap | null>(null);
  const [masks, setMasks] = useState<PhotoMask[]>([]);
  const [draft, setDraft] = useState<PhotoMask | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SetupAnalyzeResponse | null>(null);
  const attachCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    canvasRef.current = canvas;
    if (!canvas || !bitmapRef.current) return;
    const size = photoSize(bitmapRef.current);
    canvas.width = size.width;
    canvas.height = size.height;
    return () => {
      canvas.width = canvas.height = 0;
      canvasRef.current = null;
    };
  }, []);

  useEffect(() => () => {
    selectionId.current += 1;
    requestRef.current?.abort();
    bitmapRef.current?.close();
    bitmapRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !photo) return;
    try {
      drawSetupPhoto(canvas, photo, draft ? [...masks, draft] : masks);
    } catch {
      setError('Não foi possível exibir a prévia neste navegador.');
    }
  }, [photo, masks, draft]);

  function clearPhoto() {
    selectionId.current += 1;
    const canvas = canvasRef.current;
    if (canvas) canvas.width = canvas.height = 0;
    bitmapRef.current?.close();
    bitmapRef.current = null;
    drag.current = null;
    setPhoto(null);
    setMasks([]);
    setDraft(null);
    setReviewed(false);
    setLoading(false);
  }

  async function selectPhoto(file: File) {
    clearPhoto();
    setError('');
    setResult(null);
    if (!SETUP_PHOTO_TYPES.includes(file.type) || file.size === 0 || file.size > MAX_SETUP_PHOTO_BYTES) {
      setError('Escolha uma imagem JPG, PNG ou WebP de até 5 MB.');
      return;
    }

    const selected = selectionId.current;
    setLoading(true);
    try {
      const bitmap = await createImageBitmap(file);
      if (selected !== selectionId.current) {
        bitmap.close();
        return;
      }
      bitmapRef.current = bitmap;
      setPhoto(bitmap);
    } catch {
      if (selected === selectionId.current) setError('Não foi possível abrir a imagem escolhida.');
    } finally {
      if (selected === selectionId.current) setLoading(false);
    }
  }

  function pointOnPhoto(event: PointerEvent<HTMLCanvasElement>): PhotoPoint {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }

  function addMask(mask: PhotoMask) {
    if (mask.width <= 0 || mask.height <= 0) return;
    setMasks((current) => [...current, mask]);
    setReviewed(false);
  }

  function addMaskFromFields(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const x = Number(fields.get('left')) / 100;
    const y = Number(fields.get('top')) / 100;
    addMask({
      x,
      y,
      width: Math.min(Number(fields.get('width')) / 100, 1 - x),
      height: Math.min(Number(fields.get('height')) / 100, 1 - y),
    });
  }

  async function sendPhoto() {
    const canvas = canvasRef.current;
    if (!uploadEnabled || !photo || !canvas || !reviewed || drag.current || requestRef.current) return;
    const request = new AbortController();
    requestRef.current = request;
    setError('');
    setSending(true);
    try {
      drawSetupPhoto(canvas, photo, masks);
      const prepared = await encodeSetupPhoto(canvas);
      request.signal.throwIfAborted();
      clearPhoto();
      if (prepared.size > MAX_SETUP_PHOTO_BYTES) {
        setError('A foto preparada excedeu 5 MB. Selecione uma imagem menor.');
        return;
      }
      setResult(await analyzeSetupPhoto(prepared, request.signal));
    } catch {
      if (!request.signal.aborted) {
        clearPhoto();
        setError('Não foi possível analisar a foto. Selecione a imagem novamente para tentar de novo.');
      }
    } finally {
      requestRef.current = null;
      if (!request.signal.aborted) setSending(false);
    }
  }

  return (
    <div className="setup-photo-content">
      <section className="setup-photo-privacy" aria-labelledby="setup-photo-privacy-title">
        <h3 id="setup-photo-privacy-title">Antes de selecionar</h3>
        <p>Enquadre a mesa, a cadeira e o monitor. Evite pessoas, rostos, documentos, crachás e dados visíveis nas telas.</p>
        <p>A foto é preparada aqui no navegador. Revise as tarjas antes de confirmar qualquer envio.</p>
      </section>
      <label className="setup-photo-picker">
        <span>Selecionar foto</span>
        <small>JPG, PNG ou WebP, até 5 MB</small>
        <input
          type="file"
          accept={SETUP_PHOTO_TYPES.join(',')}
          disabled={sending}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void selectPhoto(file);
          }}
        />
      </label>
      {loading && <p role="status">Preparando a prévia…</p>}
      {photo && (
        <section className="setup-photo-preview" aria-labelledby="setup-photo-preview-title">
          <h3 id="setup-photo-preview-title">Revise a prévia</h3>
          <p>Arraste na foto para cobrir uma área sensível com uma tarja opaca.</p>
          <div className="setup-photo-canvas-frame">
            <canvas
              ref={attachCanvas}
              role="img"
              aria-label="Prévia da foto com as tarjas aplicadas"
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0 || sending) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                const start = pointOnPhoto(event);
                drag.current = { id: event.pointerId, start };
                setReviewed(false);
              }}
              onPointerMove={(event) => {
                if (drag.current?.id === event.pointerId) {
                  setDraft(maskBetween(drag.current.start, pointOnPhoto(event)));
                }
              }}
              onPointerUp={(event) => {
                if (drag.current?.id !== event.pointerId) return;
                addMask(maskBetween(drag.current.start, pointOnPhoto(event)));
                drag.current = null;
                setDraft(null);
              }}
              onLostPointerCapture={(event) => {
                if (drag.current?.id === event.pointerId) {
                  drag.current = null;
                  setDraft(null);
                }
              }}
            />
          </div>
          <details className="setup-photo-mask-fields">
            <summary>Adicionar tarja por coordenadas</summary>
            <form onSubmit={addMaskFromFields}>
              <fieldset disabled={sending}>
                <legend>Posição e tamanho em porcentagem da foto</legend>
                <label>Esquerda<input name="left" type="number" min="0" max="99" defaultValue="25" required /></label>
                <label>Topo<input name="top" type="number" min="0" max="99" defaultValue="25" required /></label>
                <label>Largura<input name="width" type="number" min="1" max="100" defaultValue="25" required /></label>
                <label>Altura<input name="height" type="number" min="1" max="100" defaultValue="25" required /></label>
                <button type="submit" className="btn-ink btn-white">Adicionar tarja</button>
              </fieldset>
            </form>
          </details>
          <div className="setup-photo-actions">
            <button
              type="button"
              className="btn-ink btn-white"
              disabled={!masks.length || sending}
              onClick={() => {
                setMasks((current) => current.slice(0, -1));
                setReviewed(false);
              }}
            >
              Desfazer última tarja
            </button>
            <button type="button" className="btn-ink btn-white" disabled={sending} onClick={clearPhoto}>
              Remover foto
            </button>
          </div>
          <label className="setup-photo-confirmation">
            <input
              type="checkbox"
              checked={reviewed}
              disabled={sending}
              onChange={(event) => setReviewed(event.currentTarget.checked)}
            />
            Revisei a imagem final e cobri os dados sensíveis.
          </label>
          {uploadEnabled && <p className="setup-photo-note">A foto revisada será enviada para análise e descartada após o processamento.</p>}
          <button
            type="button"
            className="btn-ink btn-primary"
            disabled={!uploadEnabled || !reviewed || sending || Boolean(draft)}
            onClick={() => void sendPhoto()}
          >
            Enviar para análise
          </button>
        </section>
      )}
      {!uploadEnabled && <p className="setup-photo-note">O envio ainda está indisponível. Você pode testar a preparação local da foto.</p>}
      {sending && <p role="status">Analisando a foto…</p>}
      {error && <p className="setup-photo-error" role="alert">{error}</p>}
      {result && <SetupPhotoResult result={result} />}
    </div>
  );
}

const priorityLabels = { alta: 'Alta', media: 'Média', baixa: 'Baixa' };

function SetupPhotoResult({ result }: { result: SetupAnalyzeResponse }) {
  const { analysis, plan, safety } = result;
  return (
    <section className="setup-photo-result" aria-label="Resultado da análise" aria-live="polite">
      <h3>Observações da foto</h3>
      {analysis.observations.length ? (
        <ul>
          {analysis.observations.map((item, index) => (
            <li key={`${item.category}-${index}`}>
              <strong>{item.category.replaceAll('_', ' ')}</strong>
              <p>{item.description}</p>
              <small>
                Confiança: {Math.round(item.confidence * 100)}%
                {item.requires_confirmation ? ' · Confirme no seu posto de trabalho' : ''}
              </small>
            </li>
          ))}
        </ul>
      ) : <p>A análise não retornou observações.</p>}
      {!safety.approved && <p role="status">{safety.reason}</p>}
      {safety.approved && plan.actions.length > 0 && (
        <>
          <h3>Ajustes sugeridos</h3>
          <ol>
            {plan.actions.map((item, index) => (
              <li key={`${item.category}-${index}`}>
                <strong>{item.action}</strong>
                <p>{item.rationale}</p>
                <small>
                  Prioridade {priorityLabels[item.priority]}
                  {item.requires_confirmation ? ' · Confirme no seu posto de trabalho' : ''}
                </small>
              </li>
            ))}
          </ol>
        </>
      )}
      {analysis.limitations.length > 0 && (
        <>
          <h3>Ressalvas da análise</h3>
          <ul>{analysis.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </>
      )}
    </section>
  );
}
