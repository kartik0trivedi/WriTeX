import type { TextChange } from './messages'

export interface GitDiffHunk {
  id: number
  /** Start offset in the current document (LF-normalized). */
  curFrom: number
  /** End offset in the current document (LF-normalized). */
  curTo: number
  /** Text that existed in the Git base ref and was removed/replaced. */
  deletedText: string
  /** Text currently in the document that was inserted/replaced. */
  insertedText: string
  /** 1-based line number in the current document. */
  line: number
}

interface Token {
  text: string
  from: number
  to: number
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  const re = /[^\s]+|\n|[^\S\n]+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    tokens.push({ text: m[0], from: m.index, to: m.index + m[0].length })
  }
  return tokens
}

function lineAtOffset(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  return line
}

/**
 * Myers O((N+M)D) shortest edit script over token arrays.
 * Returns matched anchor pairs `(baseIdx, curIdx)`.
 */
function computeTokenMatches(
  base: readonly Token[],
  cur: readonly Token[],
  maxD = 1200
): Array<[number, number]> | null {
  const n = base.length
  const m = cur.length
  if (n === 0 || m === 0) return []

  const max = Math.min(n + m, maxD)
  const offset = max
  const v = new Int32Array(2 * max + 1)
  const trace: Int32Array[] = []

  let foundD = -1
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
        x = v[k + 1 + offset]
      } else {
        x = v[k - 1 + offset] + 1
      }
      let y = x - k
      while (x < n && y < m && base[x].text === cur[y].text) {
        x++
        y++
      }
      v[k + offset] = x
      if (x >= n && y >= m) {
        foundD = d
        break
      }
    }
    if (foundD >= 0) break
  }

  if (foundD < 0) return null

  const matches: Array<[number, number]> = []
  let x = n
  let y = m
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d]
    const k = x - y
    let prevK: number
    if (k === -d || (k !== d && prev[k - 1 + offset] < prev[k + 1 + offset])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = prev[prevK + offset]
    const prevY = prevX - prevK

    while (x > prevX && y > prevY) {
      x--
      y--
      matches.push([x, y])
    }
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) {
    x--
    y--
    matches.push([x, y])
  }
  matches.reverse()
  return matches
}

/**
 * Computes word-level visual diff hunks between `baseText` (from Git) and `currentText`.
 * Trims identical prefix/suffix first for instant updates on large manuscripts.
 */
export function computeGitDiffHunks(baseText: string, currentText: string): GitDiffHunk[] {
  if (baseText === currentText) return []

  // Fast trim of identical prefix & suffix on character boundaries (then backed up to token edge)
  let prefix = 0
  const minLen = Math.min(baseText.length, currentText.length)
  while (prefix < minLen && baseText.charCodeAt(prefix) === currentText.charCodeAt(prefix)) {
    prefix++
  }
  while (prefix > 0 && !/\s/.test(baseText[prefix - 1])) prefix--

  let baseEnd = baseText.length
  let curEnd = currentText.length
  while (
    baseEnd > prefix &&
    curEnd > prefix &&
    baseText.charCodeAt(baseEnd - 1) === currentText.charCodeAt(curEnd - 1)
  ) {
    baseEnd--
    curEnd--
  }
  while (baseEnd < baseText.length && curEnd < currentText.length && !/\s/.test(baseText[baseEnd])) {
    baseEnd++
    curEnd++
  }

  const baseSlice = baseText.slice(prefix, baseEnd)
  const curSlice = currentText.slice(prefix, curEnd)

  const baseTokens = tokenize(baseSlice)
  const curTokens = tokenize(curSlice)
  const matches = computeTokenMatches(baseTokens, curTokens)

  // Fallback for huge rewrites exceeding Myers budget: single hunk covering the changed slice
  if (matches === null) {
    return [
      {
        id: 0,
        curFrom: prefix,
        curTo: curEnd,
        deletedText: baseSlice,
        insertedText: curSlice,
        line: lineAtOffset(currentText, prefix),
      },
    ]
  }

  const rawHunks: GitDiffHunk[] = []
  let bi = 0
  let ci = 0
  let curCursor = prefix
  let baseCursor = prefix

  const pushGap = (nextBi: number, nextCi: number) => {
    const delEnd =
      nextBi > bi ? prefix + baseTokens[nextBi - 1].to : baseCursor
    const insEnd =
      nextCi > ci ? prefix + curTokens[nextCi - 1].to : curCursor

    const delStart = nextBi > bi ? prefix + baseTokens[bi].from : baseCursor
    const insStart = nextCi > ci ? prefix + curTokens[ci].from : curCursor

    const deletedText = baseText.slice(delStart, delEnd)
    const insertedText = currentText.slice(insStart, insEnd)

    if (deletedText.length > 0 || insertedText.length > 0) {
      rawHunks.push({
        id: rawHunks.length,
        curFrom: insStart,
        curTo: insEnd,
        deletedText,
        insertedText,
        line: lineAtOffset(currentText, insStart),
      })
    }
  }

  for (const [mb, mc] of matches) {
    if (mb > bi || mc > ci) {
      pushGap(mb, mc)
    }
    baseCursor = prefix + baseTokens[mb].to
    curCursor = prefix + curTokens[mc].to
    bi = mb + 1
    ci = mc + 1
  }
  if (bi < baseTokens.length || ci < curTokens.length) {
    pushGap(baseTokens.length, curTokens.length)
  }

  // Merge adjacent hunks separated only by a single space so word edits read naturally
  const merged: GitDiffHunk[] = []
  for (const hunk of rawHunks) {
    const prev = merged[merged.length - 1]
    if (prev && hunk.curFrom - prev.curTo <= 1 && !currentText.slice(prev.curTo, hunk.curFrom).includes('\n')) {
      const gap = currentText.slice(prev.curTo, hunk.curFrom)
      prev.curTo = hunk.curTo
      prev.deletedText += gap + hunk.deletedText
      prev.insertedText += gap + hunk.insertedText
    } else {
      merged.push({ ...hunk, id: merged.length })
    }
  }

  return merged
}

/** Lossless TextChange that reverts a single visual Git diff hunk back to the base ref. */
export function revertHunkChange(hunk: GitDiffHunk): TextChange {
  return {
    from: hunk.curFrom,
    to: hunk.curTo,
    insert: hunk.deletedText,
  }
}
