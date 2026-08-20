import { measurePreviewViewportGutter } from './preview-terminal-viewport-gutter'

/**
 * Rendered width of one column, which is not always the cell width xterm
 * reports: with some fonts the DOM renderer's real glyph advance rounds wider,
 * so a row spills past `.xterm-screen` by a few columns' worth.
 */
export function measurePreviewRenderedColumnWidth(
  container: HTMLElement,
  cols: number
): number | null {
  const rows = container.querySelector<HTMLElement>('.xterm-rows')
  if (!rows || cols <= 0) {
    return null
  }
  const width = rows.scrollWidth / cols
  return Number.isFinite(width) && width > 0 ? width : null
}

/**
 * Layout width the preview frame must be contained against: whichever of the
 * screen and its overflowing rows is wider, plus the scrollbar gutter the
 * viewport reserves over the right edge.
 */
export function measurePreviewFrameWidth(container: HTMLElement, screen: HTMLElement): number {
  const rows = container.querySelector<HTMLElement>('.xterm-rows')
  const content = Math.max(screen.offsetWidth, rows?.scrollWidth ?? 0)
  return content + measurePreviewViewportGutter(container)
}
