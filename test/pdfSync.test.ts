import { describe, expect, it } from 'vitest'
import {
  lineColFromOffset,
  offsetFromLineCol,
  parseSynctexEditOutput,
  parseSynctexViewOutput,
} from '../src/shared/pdfSync'

describe('Bidirectional PDF <-> Canvas Sync (Phase B)', () => {
  it('parses synctex view output into page and coordinates', () => {
    const stdout = [
      'This is SyncTeX command line utility, version 1.5',
      'SyncTeX result begin',
      'Output:main.pdf',
      'Page:3',
      'x:72.000000',
      'y:410.250000',
      'h:72.000000',
      'v:410.250000',
      'SyncTeX result end',
    ].join('\n')
    expect(parseSynctexViewOutput(stdout)).toEqual({
      page: 3,
      x: 72,
      y: 410.25,
    })
    expect(parseSynctexViewOutput('no match')).toBeNull()
  })

  it('parses synctex edit output into source file, line, and column', () => {
    const stdout = [
      'SyncTeX result begin',
      'Output:main.pdf',
      'Input:/Users/azad/paper/main.tex',
      'Line:42',
      'Column:7',
      'Offset:0',
      'SyncTeX result end',
    ].join('\n')
    expect(parseSynctexEditOutput(stdout)).toEqual({
      file: '/Users/azad/paper/main.tex',
      line: 42,
      column: 7,
    })
  })

  it('round-trips LF document offsets and 1-based line/column coordinates', () => {
    const doc = 'First line\nSecond line\nThird line'
    expect(lineColFromOffset(doc, 0)).toEqual({ line: 1, col: 1 })
    expect(lineColFromOffset(doc, 11)).toEqual({ line: 2, col: 1 })
    expect(lineColFromOffset(doc, 18)).toEqual({ line: 2, col: 8 })
    expect(offsetFromLineCol(doc, 2, 8)).toBe(18)
    expect(offsetFromLineCol(doc, 3, 1)).toBe(23)
    expect(offsetFromLineCol(doc, 99, 1)).toBe(doc.length)
  })
})
