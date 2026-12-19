import { initialsOf } from './review'

export type PeerRole = 'editor' | 'suggest'

export interface CollaboratorRecord {
  id: string
  name: string
  email?: string
  role: PeerRole
  color: number
}

export interface CollaboratorsFile {
  collaborators: CollaboratorRecord[]
}

export interface PeerEditStats {
  id: string
  name: string
  email?: string
  charsInserted: number
  charsDeleted: number
  sectionsTouched: string[]
}

const MAX_COLOR_SLOTS = 6

export function parseCollaboratorsJson(raw: string): CollaboratorRecord[] {
  try {
    const parsed = JSON.parse(raw) as Partial<CollaboratorsFile>
    if (!parsed || !Array.isArray(parsed.collaborators)) return []
    const out: CollaboratorRecord[] = []
    for (const item of parsed.collaborators) {
      if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue
      const id = item.id.replace(/[^A-Za-z0-9]/g, '')
      const name = item.name.trim()
      if (!id || !name) continue
      out.push({
        id,
        name,
        email: typeof item.email === 'string' && item.email.trim() ? item.email.trim() : undefined,
        role: item.role === 'suggest' ? 'suggest' : 'editor',
        color:
          typeof item.color === 'number' && Number.isInteger(item.color)
            ? ((item.color % MAX_COLOR_SLOTS) + MAX_COLOR_SLOTS) % MAX_COLOR_SLOTS
            : out.length % MAX_COLOR_SLOTS,
      })
    }
    return out
  } catch {
    return []
  }
}

export function serializeCollaboratorsJson(collaborators: readonly CollaboratorRecord[]): string {
  return JSON.stringify({ collaborators }, null, 2) + '\n'
}

function nextFreeColor(usedColors: Set<number>): number {
  for (let c = 0; c < MAX_COLOR_SLOTS; c++) {
    if (!usedColors.has(c)) return c
  }
  return usedColors.size % MAX_COLOR_SLOTS
}

function disambiguateId(base: string, taken: Set<string>): string {
  const clean = base.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'G'
  if (!taken.has(clean)) return clean
  for (let n = 2; n < 100; n++) {
    const candidate = `${clean}${n}`
    if (!taken.has(candidate)) return candidate
  }
  return `${clean}${Date.now() % 1000}`
}

/**
 * Resolves a joining peer's canonical `id`, `color`, and default `role` using:
 * 1. `.writex/collaborators.json` (matched by email first, then name)
 * 2. Existing `\definechangesauthor` entries in the `.tex` preamble (matched by name)
 * 3. Fresh auto-disambiguated initials so two peers never collide.
 */
export function resolvePeerIdentity(
  incoming: { name: string; email?: string; preferredId?: string; isBrowserGuest?: boolean },
  registry: readonly CollaboratorRecord[],
  preambleAuthors: ReadonlyArray<{ id: string; name?: string }>,
  activeIds: ReadonlySet<string>,
  usedColors: ReadonlySet<number> = new Set()
): {
  id: string
  name: string
  email?: string
  color: number
  isKnown: boolean
  defaultRole: PeerRole
} {
  const name = incoming.name.trim() || 'Guest'
  const email = incoming.email?.trim() || undefined
  const lowerName = name.toLowerCase()
  const lowerEmail = email?.toLowerCase()

  // 1. Match in .writex/collaborators.json by email or exact name
  const regMatch = registry.find(
    (c) =>
      (lowerEmail && c.email && c.email.toLowerCase() === lowerEmail) ||
      c.name.toLowerCase() === lowerName
  )
  if (regMatch) {
    return {
      id: regMatch.id,
      name: regMatch.name,
      email: regMatch.email ?? email,
      color: regMatch.color,
      isKnown: true,
      defaultRole: regMatch.role,
    }
  }

  // 2. Match existing \definechangesauthor by name
  const preMatch = preambleAuthors.find((a) => a.name && a.name.trim().toLowerCase() === lowerName)
  if (preMatch && !activeIds.has(preMatch.id)) {
    return {
      id: preMatch.id,
      name,
      email,
      color: nextFreeColor(new Set(usedColors)),
      isKnown: true,
      defaultRole: incoming.isBrowserGuest ? 'suggest' : 'editor',
    }
  }

  // 3. Assign collision-free initials
  const taken = new Set<string>(activeIds)
  for (const c of registry) taken.add(c.id)
  for (const a of preambleAuthors) taken.add(a.id)

  const baseId = incoming.preferredId?.replace(/[^A-Za-z0-9]/g, '') || initialsOf(name)
  const assignedId = disambiguateId(baseId, taken)

  return {
    id: assignedId,
    name,
    email,
    color: nextFreeColor(new Set(usedColors)),
    isKnown: false,
    defaultRole: incoming.isBrowserGuest ? 'suggest' : 'editor',
  }
}

/**
 * Formats GitHub-compatible `Co-authored-by:` commit trailers for peers with an email.
 */
export function formatCoAuthoredBy(
  peers: ReadonlyArray<{ name: string; email?: string }>
): string {
  const seen = new Set<string>()
  const lines: string[] = []
  for (const peer of peers) {
    if (!peer.email) continue
    const key = peer.email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(`Co-authored-by: ${peer.name} <${peer.email}>`)
  }
  return lines.join('\n')
}

/**
 * Formats a concise human-readable summary of who edited what during a live session.
 */
export function formatSessionSummary(stats: readonly PeerEditStats[]): string {
  if (stats.length === 0) return 'No remote edits recorded.'
  return stats
    .map((s) => {
      const where = s.sectionsTouched.length > 0 ? ` (${s.sectionsTouched.slice(0, 3).join(', ')})` : ''
      return `${s.name} [${s.id}]: +${s.charsInserted}/-${s.charsDeleted} chars${where}`
    })
    .join(' · ')
}
