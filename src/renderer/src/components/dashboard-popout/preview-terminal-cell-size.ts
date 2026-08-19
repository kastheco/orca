import type { Terminal } from '@xterm/xterm'

export type PreviewTerminalCellSize = { width: number; height: number }

type TerminalWithRenderDimensions = {
  _core?: {
    _renderService?: {
      dimensions?: { css?: { cell?: { width?: unknown; height?: unknown } } }
    }
  }
}

function finitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/**
 * The terminal's live CSS cell size. Why not `screen.offsetWidth / cols`: the
 * rendered frame lags a resize by a layout pass, so deriving the cell from it
 * feeds the previous grid back into the next claim and the preview settles on
 * a grid that no longer matches its box. The render service always holds the
 * current metrics; the frame is only the fallback when xterm moves it.
 */
export function measurePreviewTerminalCellSize(
  terminal: Terminal,
  screen: HTMLElement
): PreviewTerminalCellSize | null {
  const cell = (terminal as unknown as TerminalWithRenderDimensions)._core?._renderService
    ?.dimensions?.css?.cell
  const width = finitePositive(cell?.width)
  const height = finitePositive(cell?.height)
  if (width && height) {
    return { width, height }
  }
  const framedWidth = finitePositive(screen.offsetWidth / Math.max(1, terminal.cols))
  const framedHeight = finitePositive(screen.offsetHeight / Math.max(1, terminal.rows))
  if (framedWidth && framedHeight) {
    return { width: framedWidth, height: framedHeight }
  }
  return null
}
