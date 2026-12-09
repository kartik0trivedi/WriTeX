import { describe, expect, it } from 'vitest'
import {
  denormalizeLineEndings,
  hostOffsetToLfOffset,
  lfOffsetToHostOffset,
  normalizeToLf,
} from '../src/shared/textDiff'

describe('textDiff CRLF/LF offset mapping', () => {
  it('normalizes CRLF to LF', () => {
    expect(normalizeToLf('a\r\nb\r\nc')).toBe('a\nb\nc')
    expect(normalizeToLf('a\nb\nc')).toBe('a\nb\nc')
  })

  it('maps LF offsets back to CRLF host offsets accurately', () => {
    const host = 'line1\r\nline2\r\nline3'
    const lf = normalizeToLf(host)

    for (let i = 0; i <= lf.length; i++) {
      const hostOff = lfOffsetToHostOffset(host, i)
      const roundTrip = hostOffsetToLfOffset(host, hostOff)
      expect(roundTrip).toBe(i)
    }

    // Start of "line2": LF offset 6 -> host offset 7
    expect(lfOffsetToHostOffset(host, 6)).toBe(7)
    // Start of "line3": LF offset 12 -> host offset 14
    expect(lfOffsetToHostOffset(host, 12)).toBe(14)
  })

  it('denormalizes inserted line endings to match host EOL', () => {
    expect(denormalizeLineEndings('a\nb\nc', '\r\n')).toBe('a\r\nb\r\nc')
    expect(denormalizeLineEndings('a\nb\nc', '\n')).toBe('a\nb\nc')
  })
})
