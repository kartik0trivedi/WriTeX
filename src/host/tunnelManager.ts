import { type ChildProcess, spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const EXTRA_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin']

async function resolveBinary(name: string): Promise<string | null> {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...EXTRA_BIN_DIRS].filter(Boolean)
  for (const dir of dirs) {
    const candidate = path.join(dir, name)
    try {
      await fs.access(candidate)
      return candidate
    } catch {
      // try next
    }
  }
  return null
}

export interface ActiveTunnel {
  publicUrl: string
  stop: () => void
}

/**
 * Spawns a temporary, no-account Cloudflare Quick Tunnel (`cloudflared tunnel --url http://127.0.0.1:<port>`).
 * All WriTeX session payloads remain end-to-end encrypted with hybrid X25519 + ML-KEM-768 + AES-256-GCM,
 * so the tunnel provider only sees opaque ciphertext.
 */
export async function startCloudflaredTunnel(
  localPort: number,
  timeoutMs = 15_000
): Promise<ActiveTunnel> {
  const bin = await resolveBinary('cloudflared')
  if (!bin) {
    throw new Error(
      'cloudflared is not installed. Install it with "brew install cloudflared" (macOS) or use Local / LAN / Tailscale mode.'
    )
  }

  return new Promise<ActiveTunnel>((resolve, reject) => {
    let settled = false
    const proc: ChildProcess = spawn(
      bin,
      ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${localPort}`],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )

    const stop = () => {
      if (proc.killed) return
      try {
        proc.kill('SIGTERM')
        setTimeout(() => {
          if (!proc.killed) {
            try {
              proc.kill('SIGKILL')
            } catch {
              // ignore
            }
          }
        }, 1500)
      } catch {
        // ignore
      }
    }

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        stop()
        reject(new Error('Timed out waiting for cloudflared tunnel URL'))
      }
    }, timeoutMs)

    const urlRe = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i
    const onData = (chunk: Buffer) => {
      if (settled) return
      const text = chunk.toString('utf8')
      const m = urlRe.exec(text)
      if (m) {
        settled = true
        clearTimeout(timer)
        resolve({ publicUrl: m[0], stop })
      }
    }

    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', onData)

    proc.once('error', (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })

    proc.once('exit', (code) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(`cloudflared exited before providing a URL (code ${code ?? 'unknown'})`))
      }
    })
  })
}
