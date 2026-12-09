/**
 * Normalizes CRLF (\r\n) to LF (\n) for CodeMirror's internal document model.
 */
export function normalizeToLf(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

/**
 * Converts an offset in a normalized LF string back to the corresponding
 * UTF-16 offset in the original host document string (which may contain \r\n).
 */
export function lfOffsetToHostOffset(hostText: string, lfOffset: number): number {
  if (lfOffset <= 0) return 0
  let lfPos = 0
  let hostPos = 0
  const len = hostText.length

  while (hostPos < len && lfPos < lfOffset) {
    if (hostText.charCodeAt(hostPos) === 13 && hostText.charCodeAt(hostPos + 1) === 10) {
      hostPos += 2
    } else {
      hostPos += 1
    }
    lfPos += 1
  }

  return hostPos
}

/**
 * Converts a UTF-16 offset in the host document string to the corresponding
 * offset in its LF-normalized representation.
 */
export function hostOffsetToLfOffset(hostText: string, hostOffset: number): number {
  const clamped = Math.max(0, Math.min(hostOffset, hostText.length))
  let lfPos = 0
  let hostPos = 0

  while (hostPos < clamped) {
    if (hostText.charCodeAt(hostPos) === 13 && hostText.charCodeAt(hostPos + 1) === 10) {
      hostPos += 2
      // If clamped landed between \r and \n, still count as 1 LF char
      if (hostPos > clamped) {
        return lfPos
      }
    } else {
      hostPos += 1
    }
    lfPos += 1
  }

  return lfPos
}

/**
 * Converts LF newlines in an inserted string to match the host document's EOL.
 */
export function denormalizeLineEndings(insert: string, eol: '\r\n' | '\n'): string {
  if (eol === '\n') return insert
  return insert.replace(/\r?\n/g, '\r\n')
}
