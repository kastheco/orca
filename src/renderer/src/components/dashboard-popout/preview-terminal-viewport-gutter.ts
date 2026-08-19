/**
 * Width of the scrollbar gutter xterm's viewport reserves over the right edge
 * of `.xterm-screen`. The viewport is always `overflow-y: scroll`, so the
 * gutter exists even with nothing to scroll, and it covers the last cell or
 * two. xterm's own FitAddon subtracts it when sizing a pane; a preview that
 * ignores it claims columns it can never show and clips them mid-glyph.
 */
export function measurePreviewViewportGutter(container: HTMLElement): number {
  const viewport = container.querySelector<HTMLElement>('.xterm-viewport')
  if (!viewport) {
    return 0
  }
  const gutter = viewport.offsetWidth - viewport.clientWidth
  return Number.isFinite(gutter) && gutter > 0 ? gutter : 0
}
