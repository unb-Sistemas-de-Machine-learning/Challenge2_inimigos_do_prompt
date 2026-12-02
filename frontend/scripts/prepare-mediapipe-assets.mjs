/**
 * Empacota localmente os binários WASM do MediaPipe (a partir de node_modules)
 * e o modelo pose_landmarker_lite.task em public/mediapipe/ para suporte offline (RNF12).
 *
 * Em ambientes sem acesso externo à internet, copia o WASM local e apenas emite aviso
 * se o modelo .task ainda não estiver em cache local, sem quebrar o build.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(__dirname, '..');
const sourceWasmDir = join(frontendRoot, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const targetWasmDir = join(frontendRoot, 'public', 'mediapipe', 'wasm');
const targetModelsDir = join(frontendRoot, 'public', 'mediapipe', 'models');
const targetModelPath = join(targetModelsDir, 'pose_landmarker_lite.task');

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

function copyLocalWasm() {
  if (!existsSync(sourceWasmDir)) {
    console.warn('[prepare-mediapipe] Diretório WASM não encontrado em node_modules.');
    return;
  }
  mkdirSync(targetWasmDir, { recursive: true });
  const files = readdirSync(sourceWasmDir);
  let copied = 0;
  for (const file of files) {
    if (file.endsWith('.wasm') || file.endsWith('.js')) {
      copyFileSync(join(sourceWasmDir, file), join(targetWasmDir, file));
      copied += 1;
    }
  }
  console.log(`[prepare-mediapipe] ${copied} arquivos WASM empacotados em public/mediapipe/wasm.`);
}

async function ensurePoseModel() {
  mkdirSync(targetModelsDir, { recursive: true });
  if (existsSync(targetModelPath)) {
    console.log('[prepare-mediapipe] Modelo pose_landmarker_lite.task já presente localmente.');
    return;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    const response = await fetch(MODEL_URL, { signal: controller.signal });
    clearTimeout(timeout);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    writeFileSync(targetModelPath, buffer);
    console.log(
      `[prepare-mediapipe] Modelo pose_landmarker_lite.task empacotado (${(buffer.length / (1024 * 1024)).toFixed(2)} MB).`,
    );
  } catch (err) {
    console.warn(
      `[prepare-mediapipe] Não foi possível baixar o modelo .task agora (${err instanceof Error ? err.message : String(err)}). O Service Worker fará cache no primeiro uso online.`,
    );
  }
}

copyLocalWasm();
await ensurePoseModel();
