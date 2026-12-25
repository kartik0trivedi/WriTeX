import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { changePageZoom, savePageZoom } from '../src/host/baseTextProvider'
import { DEFAULT_ZOOM, ZOOM_LEVELS, clampZoom, stepZoom } from '../src/shared/pageZoom'

const settings = vi.hoisted(() => ({
  user: undefined as number | undefined,
  workspace: undefined as number | undefined,
  writes: [] as Array<[number | undefined, 'user' | 'workspace']>,
}))

vi.mock('vscode', () => ({
  ConfigurationTarget: { Global: 'user', Workspace: 'workspace' },
  window: { showWarningMessage: () => undefined },
  workspace: {
    getConfiguration: () => ({
      get: (_key: string, fallback: number) => settings.workspace ?? settings.user ?? fallback,
      inspect: () => ({ workspaceValue: settings.workspace }),
      update: async (_key: string, value: number | undefined, target: 'user' | 'workspace') => {
        await new Promise((r) => setTimeout(r, 1))
        settings[target] = value
        settings.writes.push([value, target])
      },
    }),
  },
}))

describe('saving the page zoom', () => {
  const saved = () => vi.waitFor(() => expect(settings.writes.length).toBeGreaterThan(0))
  beforeEach(() => Object.assign(settings, { user: undefined, workspace: undefined, writes: [] }))

  it('counts every step of a held key, though settings are saved more slowly', async () => {
    for (let i = 0; i < 4; i++) changePageZoom(1)
    await vi.waitFor(() => expect(settings.user).toBe(175))
  })

  it('clears the setting at 100%', async () => {
    settings.user = 150
    changePageZoom(0)
    await saved()
    expect(settings.writes).toEqual([[undefined, 'user']])
  })

  it('changes a workspace value where there is one, since that is the one in use', async () => {
    settings.workspace = 125
    savePageZoom(100)
    await saved()
    expect(settings.writes).toEqual([[100, 'workspace']])
  })
})

describe('page zoom', () => {
  it('steps through the levels and stops at both ends', () => {
    expect([stepZoom(100, 1), stepZoom(100, -1)]).toEqual([110, 90])
    expect([stepZoom(200, 1), stepZoom(50, -1)]).toEqual([200, 50])
    // A custom value set by hand
    expect([stepZoom(130, 1), stepZoom(130, -1)]).toEqual([150, 125])
  })

  it('keeps values from the settings within range', () => {
    expect([10, 999, 133.4, NaN, '150', undefined].map(clampZoom)).toEqual([50, 200, 133, 100, 100, 100])
  })

  it('has the same range and default in the settings', () => {
    const { contributes } = JSON.parse(readFileSync('package.json', 'utf8'))
    const setting = contributes.configuration.properties['writex.pageZoom']
    expect([setting.minimum, setting.maximum, setting.default]).toEqual([
      ZOOM_LEVELS[0], ZOOM_LEVELS[ZOOM_LEVELS.length - 1], DEFAULT_ZOOM,
    ])
  })
})
