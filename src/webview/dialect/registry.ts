import type { DocumentDialect } from '../../shared/messages'
import { latexWebviewDialect } from './latexDialect'
import { typstWebviewDialect } from './typstDialect'
import type { WebviewDialectAdapter } from './types'

const webviewDialects = new Map<DocumentDialect, WebviewDialectAdapter>([
  ['latex', latexWebviewDialect],
  ['typst', typstWebviewDialect],
])

export function registerWebviewDialect(adapter: WebviewDialectAdapter): void {
  webviewDialects.set(adapter.id, adapter)
}

export function getWebviewDialect(dialect: DocumentDialect = 'latex'): WebviewDialectAdapter {
  return webviewDialects.get(dialect) ?? latexWebviewDialect
}
