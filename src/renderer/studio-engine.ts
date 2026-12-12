import { useCallback, useEffect, useRef, useState } from 'react'
import type { StudioDownloadProgress, StudioRunProgress, StudioRunRequest, StudioStatus } from '../shared/ai-studio'

/** Status, download and run progress of the local image engine (main process). */
export function useStudioEngine(onStatus: (text: string) => void, onError: (text: string) => void) {
  const [status, setStatus] = useState<StudioStatus | null>(null)
  const [download, setDownload] = useState<StudioDownloadProgress | null>(null)
  const [progress, setProgress] = useState<StudioRunProgress | null>(null)
  const downloading = useRef(false)
  const cancelled = useRef(false)
  const running = useRef(0)

  const refresh = useCallback(async () => {
    const result = await window.photokkumi.studioStatus().catch(() => null)
    if (result?.ok) setStatus(result.value)
  }, [])
  useEffect(() => {
    void refresh()
    const stops = [
      window.photokkumi.onStudioDownloadProgress(value => { if (downloading.current) setDownload(value) }),
      window.photokkumi.onStudioRunProgress(value => { if (running.current > 0) setProgress(value) })
    ]
    return () => { for (const stop of stops) stop() }
  }, [refresh])

  const install = async () => {
    if (downloading.current || !status) return
    onError('')
    downloading.current = true; cancelled.current = false
    setDownload({ received: status.receivedBytes, total: status.totalBytes, phase: 'downloading' })
    try {
      const result = await window.photokkumi.downloadStudio()
      if (result.ok) { setStatus(result.value); if (result.value.installed) onStatus('AI 파일을 모두 내려받았습니다. 이제 인터넷 없이 쓸 수 있습니다.') }
      else if (!cancelled.current) onError(result.error)
    } catch { onError('AI 파일을 내려받지 못했습니다. 다시 시도하세요.') }
    finally { downloading.current = false; setDownload(null); await refresh() }
  }
  const cancelInstall = async () => {
    cancelled.current = true
    await window.photokkumi.cancelStudioDownload()
    onStatus('내려받기를 멈췄습니다. 이어받기를 누르면 받은 만큼 이어서 받습니다.')
  }
  const uninstall = async () => {
    if (!window.confirm('이 PC에 내려받은 AI 파일을 지울까요? 다시 쓰려면 새로 내려받아야 합니다.')) return
    onError('')
    const result = await window.photokkumi.deleteStudio()
    if (result.ok) { setStatus(result.value); onStatus('AI 파일을 지웠습니다.') } else onError(result.error)
  }
  /** One picture from the engine, decoded; the caller closes it. */
  const run = async (request: StudioRunRequest): Promise<ImageBitmap> => {
    running.current++; setProgress(null)
    try {
      const result = await window.photokkumi.runStudio(request)
      if (!result.ok) throw new Error(result.error)
      return await createImageBitmap(new Blob([new Uint8Array(result.value.png)], { type: 'image/png' }))
    } finally { running.current-- }
  }
  return { status, download, progress, install, cancelInstall, uninstall, run, refresh }
}
export type StudioEngine = ReturnType<typeof useStudioEngine>
