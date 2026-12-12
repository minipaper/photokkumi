/**
 * Contract for the on-demand local image engine (stable-diffusion.cpp + FLUX.2 Klein 4B).
 * Files are downloaded only when the user asks, verified by size and SHA-256, and run offline on this PC. See docs/ai-studio.md.
 */
export const STUDIO_STYLE_IDS = [
  'travel_poster', 'watercolor', 'flat_illustration', 'anime_cel', 'colored_pencil', 'storybook_gouache', 'oil_painting', 'urban_sketch',
  'ink_wash', 'retro_risograph', 'webtoon', 'papercut', 'pixel_art', 'line_drawing', 'pop_art'
] as const
export type StudioStyleId = (typeof STUDIO_STYLE_IDS)[number]

export const STUDIO_SCENE_IDS = [
  'stone_podium', 'oak_podium', 'white_studio', 'dark_gloss', 'solid_color', 'water',
  'marble_bath', 'wood_table', 'kitchen', 'concrete', 'pastel_arch', 'silk', 'flowers', 'forest', 'beach', 'neon', 'winter',
  'linen_flatlay', 'linen_plain', 'marble_flatlay', 'wood_flatlay', 'leaf_flatlay'
] as const
export type StudioSceneId = (typeof STUDIO_SCENE_IDS)[number]
export const STUDIO_COLORS = ['coral', 'sky', 'yellow', 'sage'] as const
export type StudioColor = (typeof STUDIO_COLORS)[number]

/** Generation sizes sent to the engine; the final image is composed at ILLUST_SIZES. */
export const STUDIO_SIZES = {
  '3:4': { width: 768, height: 1024 },
  '4:3': { width: 1024, height: 768 },
  '1:1': { width: 896, height: 896 },
  // 프롬프트로 수정 only, so that a picture is not cropped more than it has to be.
  '2:3': { width: 704, height: 1056 },
  '3:2': { width: 1056, height: 704 },
  '9:16': { width: 720, height: 1280 },
  '16:9': { width: 1280, height: 720 }
} as const
export type StudioRatio = keyof typeof STUDIO_SIZES

export const STUDIO_ADDITIONAL_LIMIT = 200

/**
 * `photo`: one whole photo. `collage`: cutouts on the gradient backdrop. `product`: a cutout on a scene sketch.
 * `retouch`: a finished product picture whose set is changed. `edit`: any picture changed by words alone.
 */
export type StudioJob =
  | { kind: 'photo' | 'collage'; styleId: StudioStyleId; additional: string }
  | { kind: 'product'; subject: 'object' | 'flat'; sceneId: StudioSceneId; color: StudioColor }
  | { kind: 'retouch'; subject: 'object' | 'flat'; additional: string }
  | { kind: 'edit'; additional: string }

export interface StudioRunRequest {
  job: StudioJob
  ratio: StudioRatio
  seed: number
  /** PNG of exactly STUDIO_SIZES[ratio]. */
  png: ArrayBuffer
}
export interface StudioRunResult { png: Uint8Array; seed: number; elapsedMs: number }

/** `slow`: no NVIDIA/AMD GPU found or under 16 GB RAM, so a picture may take many minutes. */
export type StudioHardware = 'good' | 'slow' | 'unknown'
export interface StudioStatus {
  supported: boolean
  installed: boolean
  downloading: boolean
  running: boolean
  totalBytes: number
  /** Verified files plus resumable partial data already on disk. */
  receivedBytes: number
  hardware: StudioHardware
}
export interface StudioDownloadProgress { received: number; total: number; phase: 'downloading' | 'verifying' | 'unpacking' }
export type StudioRunPhase = 'loading' | 'drawing' | 'finishing'
export interface StudioRunProgress { phase: StudioRunPhase; step: number; steps: number }

export interface StudioFileSpec { id: 'engine' | 'diffusion' | 'llm' | 'vae'; url: string; bytes: number; sha256: string; path: string }
export const STUDIO_FILES: readonly StudioFileSpec[] = [
  {
    id: 'engine', path: 'engine.zip', bytes: 32_653_990, sha256: '38932aa5a44f4bd5a5fe13f0193ee32e3e95e2bf90b7f817dbba83a19d73796a',
    url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1226-8dfbec8/sd-master-8dfbec8-bin-win-vulkan-x64.zip'
  },
  {
    id: 'diffusion', path: 'models/klein-Q4_0.gguf', bytes: 2_460_378_560, sha256: 'd1023499ef3f2f82ff7c50e6778495195c1b6cc34835741778868428111f9ff4',
    url: 'https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF/resolve/3b1f5a9dc3abb32238b053aeb3d823c30afdacbd/flux-2-klein-4b-Q4_0.gguf'
  },
  {
    id: 'llm', path: 'models/qwen3-4b-Q4_K_M.gguf', bytes: 2_497_281_312, sha256: 'f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a',
    url: 'https://huggingface.co/unsloth/Qwen3-4B-GGUF/resolve/22c9fc8a8c7700b76a1789366280a6a5a1ad1120/Qwen3-4B-Q4_K_M.gguf'
  },
  {
    id: 'vae', path: 'models/klein-vae.safetensors', bytes: 168_120_878, sha256: 'ca70d2202afe6415bdbcb8793ba8cd99fd159cfe6192381504d6c4d3036e0f04',
    url: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/e7b7dc27f91deacad38e78976d1f2b499d76a294/vae/diffusion_pytorch_model.safetensors'
  }
]
export const STUDIO_TOTAL_BYTES = STUDIO_FILES.reduce((sum, file) => sum + file.bytes, 0)

const finite = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
export function validStudioDownloadProgress(value: unknown): value is StudioDownloadProgress {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return finite(item.total, 1, Number.MAX_SAFE_INTEGER) && finite(item.received, 0, item.total)
    && (item.phase === 'downloading' || item.phase === 'verifying' || item.phase === 'unpacking')
}
export function validStudioRunProgress(value: unknown): value is StudioRunProgress {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return finite(item.steps, 1, 50) && finite(item.step, 0, item.steps)
    && (item.phase === 'loading' || item.phase === 'drawing' || item.phase === 'finishing')
}
