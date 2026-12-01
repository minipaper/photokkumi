import { spawnSync, type ChildProcess } from 'node:child_process'
import { rm } from 'node:fs/promises'
import type { Server } from 'node:http'

/**
 * Force-stops a launched Electron app. On Windows, killing only the main process leaves Chromium helpers
 * (network/GPU/utility) alive; they keep the temp profile locked (EBUSY) and keep HTTP connections to the
 * test server open, so the whole process tree is ended with taskkill.
 */
export function killTree(child: ChildProcess) {
  if (process.platform === 'win32' && child.pid) {
    const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    if (result.status === 0) return
  }
  child.kill('SIGKILL')
}

/** Temp test folders: retried, and a leftover lock never fails a test (the CI runner is thrown away anyway). */
export async function removeDir(directory: string | undefined) {
  if (!directory) return
  try {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    console.warn(`temp folder left behind: ${directory} (${String(error)})`)
  }
}

/** Closes a local test server without waiting for keep-alive connections a dead app may still hold. */
export function closeServer(server: Server) {
  server.closeAllConnections()
  return new Promise<void>(done => server.close(() => done()))
}
