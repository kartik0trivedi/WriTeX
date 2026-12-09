/**
 * Zotero integration through the Better BibTeX add-on's local HTTP endpoints:
 * the Cite-As-You-Write picker (`/better-bibtex/cayw`) and JSON-RPC
 * (`/better-bibtex/json-rpc`, `item.export`).
 */
import { keysFromCaywResult } from '../shared/project'

const BASE = 'http://127.0.0.1:23119/better-bibtex'

export class ZoteroError extends Error {}

async function request(url: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
  const controller = new AbortController()
  const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : undefined
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch (err) {
    throw new ZoteroError(
      timeoutMs && controller.signal.aborted
        ? 'Zotero did not answer in time.'
        : 'Could not reach Zotero. Is Zotero running with the Better BibTeX add-on installed?'
    )
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** True when Zotero is running with Better BibTeX. */
export async function probeBetterBibTeX(): Promise<boolean> {
  try {
    const res = await request(`${BASE}/cayw?probe=true`, {}, 1500)
    return res.ok && (await res.text()).trim() === 'ready'
  } catch {
    return false
  }
}

/** Opens Zotero's citation picker and returns the chosen citation keys (empty when cancelled). */
export async function pickCitationKeys(): Promise<string[]> {
  const res = await request(`${BASE}/cayw?format=natbib&command=cite`)
  if (!res.ok) throw new ZoteroError(`Better BibTeX picker failed (HTTP ${res.status}).`)
  return keysFromCaywResult(await res.text())
}

async function rpc(method: string, params: unknown[]): Promise<unknown> {
  const res = await request(
    `${BASE}/json-rpc`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: Date.now() }),
    },
    20_000
  )
  const payload = (await res.json()) as { result?: unknown; error?: { message?: string } }
  if (payload.error) throw new ZoteroError(payload.error.message ?? 'Better BibTeX returned an error.')
  return payload.result
}

/** Older Better BibTeX versions wrapped the export as [status, type, body]. */
function exportText(result: unknown): string | null {
  if (typeof result === 'string') return result
  if (Array.isArray(result)) {
    const body = result.find((x) => typeof x === 'string' && x.includes('@'))
    return typeof body === 'string' ? body : null
  }
  return null
}

/**
 * Exports BibTeX (or BibLaTeX) entries for the given keys. Keys are exported one by one
 * so a key Zotero does not know is reported instead of failing the whole batch.
 */
export async function exportEntries(
  keys: string[],
  biblatex: boolean
): Promise<{ text: string; found: string[]; missing: string[] }> {
  const translator = biblatex ? 'Better BibLaTeX' : 'Better BibTeX'
  const parts: string[] = []
  const found: string[] = []
  const missing: string[] = []
  for (const key of keys) {
    try {
      const text = exportText(await rpc('item.export', [[key], translator]))
      if (text && text.trim()) {
        parts.push(text.trim())
        found.push(key)
      } else {
        missing.push(key)
      }
    } catch (err) {
      if (err instanceof ZoteroError && /reach Zotero|in time/.test(err.message)) throw err
      missing.push(key)
    }
  }
  return { text: parts.join('\n\n'), found, missing }
}
