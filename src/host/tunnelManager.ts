import { type ChildProcess, spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const EXTRA_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin']
const MACOS_TAILSCALE_BIN = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

async function resolveBinary(name: string, extraFullPaths: string[] = []): Promise<string | null> {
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
  for (const full of extraFullPaths) {
    try {
      await fs.access(full)
      return full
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

/**
 * Spawns a foreground Tailscale Funnel (`tailscale funnel <localPort>`) bound to `127.0.0.1:<localPort>`.
 * Guests anywhere on the internet can join via the printed `https://<machine>.<tailnet>.ts.net` URL
 * without needing Tailscale installed; pressing Stop Session terminates the process and closes the Funnel.
 */
export async function startTailscaleFunnel(
  localPort: number,
  timeoutMs = 15_000
): Promise<ActiveTunnel> {
  const bin = await resolveBinary('tailscale', [MACOS_TAILSCALE_BIN])
  if (!bin) {
    throw new Error(
      'Tailscale CLI is not installed. Install Tailscale from tailscale.com (or "brew install --cask tailscale") and sign in.'
    )
  }

  return new Promise<ActiveTunnel>((resolve, reject) => {
    let settled = false
    let outputLog = ''
    const proc: ChildProcess = spawn(bin, ['funnel', String(localPort)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })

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
        const enableLink = /https:\/\/login\.tailscale\.com\/\S+/i.exec(outputLog)?.[0]
        if (enableLink) {
          reject(
            new Error(
              `Tailscale Funnel needs to be enabled once for your account: open ${enableLink} and retry.`
            )
          )
        } else {
          reject(
            new Error(
              'Timed out waiting for Tailscale Funnel URL. Make sure Tailscale is signed in and MagicDNS + HTTPS Certificates are enabled in Tailscale Admin.'
            )
          )
        }
      }
    }, timeoutMs)

    const urlRe = /https:\/\/[a-z0-9.-]+\.ts\.net/i
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      outputLog += text
      if (settled) return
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
        const enableLink = /https:\/\/login\.tailscale\.com\/\S+/i.exec(outputLog)?.[0]
        if (enableLink) {
          reject(
            new Error(
              `Tailscale Funnel is not enabled yet. Open ${enableLink} to enable it once, then retry.`
            )
          )
          return
        }
        const detail = outputLog.trim().split(/\r?\n/).slice(-2).join(' ').trim()
        reject(
          new Error(
            detail
              ? `Tailscale Funnel failed: ${detail}`
              : `tailscale funnel exited before providing a URL (code ${code ?? 'unknown'})`
          )
        )
      }
    })
  })
}
