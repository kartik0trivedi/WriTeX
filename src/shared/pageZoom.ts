/** Page zoom: the size of the page on screen, in percent. The document and PDF never change. */
export const ZOOM_LEVELS = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200]
export const DEFAULT_ZOOM = 100

export function clampZoom(percent: unknown): number {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return DEFAULT_ZOOM
  return Math.round(Math.max(ZOOM_LEVELS[0], Math.min(ZOOM_LEVELS[ZOOM_LEVELS.length - 1], percent)))
}

/** The next level up or down. A custom value from the settings moves to the nearest level that way. */
export function stepZoom(percent: number, direction: 1 | -1): number {
  const next =
    direction === 1
      ? ZOOM_LEVELS.find((level) => level > percent)
      : [...ZOOM_LEVELS].reverse().find((level) => level < percent)
  return next ?? clampZoom(percent)
}
