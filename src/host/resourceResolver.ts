import * as path from 'node:path'
import * as vscode from 'vscode'

const IMAGE_EXTENSIONS = ['', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']

export interface ResolvedResource {
  uri?: string
  error?: string
}

export class ResourceResolver {
  readonly documentDir: string
  readonly workspaceRoot: vscode.Uri

  constructor(private readonly document: vscode.TextDocument) {
    this.documentDir = path.dirname(document.uri.fsPath)
    const folder = vscode.workspace.getWorkspaceFolder(document.uri)
    this.workspaceRoot = folder ? folder.uri : vscode.Uri.file(this.documentDir)
  }

  async resolveImageUri(
    webview: vscode.Webview,
    rawPath: string
  ): Promise<ResolvedResource> {
    const cleaned = rawPath.trim()
    if (!cleaned) {
      return { error: 'Empty image path' }
    }

    if (/^https?:\/\//i.test(cleaned)) {
      return { error: 'Remote image URLs are blocked by CSP' }
    }

    const searchRoots = [this.documentDir, this.workspaceRoot.fsPath]

    for (const root of searchRoots) {
      for (const ext of IMAGE_EXTENSIONS) {
        const candidate = path.isAbsolute(cleaned)
          ? `${cleaned}${ext}`
          : path.resolve(root, `${cleaned}${ext}`)
        const candidateUri = vscode.Uri.file(candidate)
        try {
          const stat = await vscode.workspace.fs.stat(candidateUri)
          if (stat.type & vscode.FileType.File) {
            return { uri: webview.asWebviewUri(candidateUri).toString() }
          }
        } catch {
          // Try next candidate
        }
      }
    }

    return { error: `Image not found: ${cleaned}` }
  }

  async saveImage(fileName: string, base64: string): Promise<string> {
    const config = vscode.workspace.getConfiguration('writex', this.document.uri)
    const assetsDirSetting = config.get<string>('assetsDirectory', 'assets').trim() || 'assets'
    const assetsDir = path.resolve(this.documentDir, assetsDirSetting)
    const assetsDirUri = vscode.Uri.file(assetsDir)

    await vscode.workspace.fs.createDirectory(assetsDirUri)

    const safeBase = path.basename(fileName || 'image.png').replace(/[^a-zA-Z0-9._-]/g, '_')
    const parsed = path.parse(safeBase)
    const ext = parsed.ext || '.png'
    const stem = parsed.name || 'image'

    let targetName = `${stem}${ext}`
    let counter = 1
    while (true) {
      const targetUri = vscode.Uri.file(path.join(assetsDir, targetName))
      try {
        await vscode.workspace.fs.stat(targetUri)
        targetName = `${stem}-${counter}${ext}`
        counter += 1
      } catch {
        const buffer = Buffer.from(base64, 'base64')
        await vscode.workspace.fs.writeFile(targetUri, buffer)
        const rel = path.relative(this.documentDir, targetUri.fsPath)
        return rel.split(path.sep).join('/')
      }
    }
  }
}
