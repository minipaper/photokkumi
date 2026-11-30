/**
 * On-demand local AI models (downloaded once into userData/models/ with SHA-256 verification,
 * then executed 100% offline in an Electron renderer Web Worker via onnxruntime-web).
 */
export type AiModelId = 'lama' | 'ormbg' | 'esdnet'

export const AI_MODEL_IDS: readonly AiModelId[] = ['lama', 'ormbg', 'esdnet']

export interface AiModelSpec {
  id: AiModelId
  name: string
  featureLabel: string
  license: string
  sourceLabel: string
  url: string
  bytes: number
  sha256: string
  filename: string
}

export const AI_MODEL_SPECS: Readonly<Record<AiModelId, AiModelSpec>> = {
  lama: {
    id: 'lama',
    name: 'LaMa (AI 지우개)',
    featureLabel: 'AI 지우개',
    license: 'Apache-2.0',
    sourceLabel: 'Carve/LaMa-ONNX',
    url: 'https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx',
    bytes: 208_044_816,
    sha256: '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6',
    filename: 'lama.onnx'
  },
  ormbg: {
    id: 'ormbg',
    name: 'ORMBG (AI 배경 제거)',
    featureLabel: 'AI 배경 제거',
    license: 'Apache-2.0',
    sourceLabel: 'onnx-community/ormbg-ONNX',
    url: 'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_fp16.onnx',
    bytes: 88_117_930,
    sha256: '06e4236d2c2fae771f56b6e4723b6ed870a554b661ea4da4a74f650bbd53cf57',
    filename: 'ormbg.onnx'
  },
  esdnet: {
    id: 'esdnet',
    name: 'ESDNet (모아레 지우기)',
    featureLabel: '모아레 지우기',
    license: '코드 Apache-2.0 · Yu et al., ECCV 2022 · 학습 데이터셋 이용 조건 미확인',
    sourceLabel: 'CVMI-Lab/UHDM (ESDNet mix, Yu et al., ECCV 2022)',
    url: 'https://github.com/minipaper/photokkumi/releases/download/models-esdnet-v1/esdnet-mix-fp32.onnx',
    bytes: 23_885_009,
    sha256: 'ef08a92a02bd081deddf8b065a8ebc02c1e177a5feeadbe7400c11284742e075',
    filename: 'esdnet.onnx'
  }
}

export interface AiModelInfo {
  id: AiModelId
  name: string
  featureLabel: string
  license: string
  bytes: number
  installed: boolean
  installedBytes: number
  downloading: boolean
}

export type AiModelProgressPhase = 'downloading' | 'verifying'

export interface AiModelProgress {
  id: AiModelId
  received: number
  total: number
  ratio: number
  phase: AiModelProgressPhase
}

export function validAiModelId(value: unknown): value is AiModelId {
  return value === 'lama' || value === 'ormbg' || value === 'esdnet'
}

export function validAiModelProgress(value: unknown): value is AiModelProgress {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return validAiModelId(item.id)
    && typeof item.received === 'number' && Number.isFinite(item.received) && item.received >= 0
    && typeof item.total === 'number' && Number.isFinite(item.total) && item.total > 0
    && typeof item.ratio === 'number' && Number.isFinite(item.ratio) && item.ratio >= 0 && item.ratio <= 1
    && (item.phase === 'downloading' || item.phase === 'verifying')
}

export function formatModelBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`
}

const GITHUB_RELEASE_PREFIX = '/minipaper/photokkumi/releases/download/'

/** Allowlisted HTTPS hosts for official Hugging Face & PhotoKkumi GitHub Release model downloads. */
export function isAllowedModelUrl(rawUrl: string, allowLoopback = false): boolean {
  let parsed: URL
  try { parsed = new URL(rawUrl) } catch { return false }
  if (parsed.username || parsed.password) return false
  if (allowLoopback && parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
    return true
  }
  if (parsed.protocol !== 'https:') return false
  const host = parsed.hostname.toLowerCase()
  if (host === 'huggingface.co'
    || host.endsWith('.huggingface.co')
    || host === 'hf.co'
    || host.endsWith('.hf.co')) {
    return true
  }
  if (host === 'github.com') {
    return parsed.pathname.startsWith(GITHUB_RELEASE_PREFIX)
  }
  return host === 'release-assets.githubusercontent.com'
    || host === 'objects.githubusercontent.com'
}
