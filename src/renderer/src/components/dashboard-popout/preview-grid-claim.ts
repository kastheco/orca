import type { Terminal } from '@xterm/xterm'
import type { TerminalPreviewViewReference } from '../../../../shared/terminal-preview'
import { measurePreviewTerminalCellSize } from './preview-terminal-cell-size'
import { measurePreviewRenderedColumnWidth } from './preview-terminal-frame-width'
import { measurePreviewViewportGutter } from './preview-terminal-viewport-gutter'

const FIT_REQUEST_DEBOUNCE_MS = 200
// Mirror the runtime's clampTerminalViewport so a request always matches what lands.
const FIT_MIN_COLS = 20
const FIT_MAX_COLS = 240
const FIT_MIN_ROWS = 8
const FIT_MAX_ROWS = 120
const MAX_REFUSED_CLAIM_RETRIES = 3

function clampGridAxis(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Negotiates the PTY grid for the popout terminal dialog: measures the live
 * terminal's cell size, computes the grid the dialog box can hold, and asks
 * main to claim it (remote-desktop viewer machinery — the main-window pane
 * parks at the claimed grid and reclaims its own geometry once the claim is
 * released). Requests are keyed by target dims and never re-sent for an
 * unchanged target, so a host or phone taking the grid back doesn't start a
 * resize tug-of-war.
 */
export function createPreviewGridClaim(args: {
  ptyId: string
  container: HTMLElement
  getTerminal: () => Terminal | null
  getViewRef?: () => TerminalPreviewViewReference | undefined
  getLeaseId?: () => string | undefined
  /** Floor for the claimed grid — a lane keeps the agent's TUI above the width
   *  it wraps at, and lets the frame scale down instead of rewrapping. */
  minCols?: number
  /** The grid now in effect on the PTY, whenever a claim actually lands. */
  onApplied?: (size: { cols: number; rows: number }) => void
}): {
  schedule: () => void
  reclaimForNewLease: () => Promise<void>
  dispose: () => void
} {
  let lastRequestedFit: string | null = null
  let refusedFit: string | null = null
  let refusedAttempts = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const request = (): Promise<void> => {
    const terminal = args.getTerminal()
    if (disposed || !terminal) {
      return Promise.resolve()
    }
    const viewRef = args.getViewRef?.()
    if (args.getViewRef && !viewRef) {
      return Promise.resolve()
    }
    const leaseId = args.getLeaseId?.()
    const screen = args.container.querySelector<HTMLElement>('.xterm-screen')
    const box = args.container.parentElement
    if (!screen || !box) {
      return Promise.resolve()
    }
    const cell = measurePreviewTerminalCellSize(terminal, screen)
    if (!cell || box.clientWidth <= 0 || box.clientHeight <= 0) {
      return Promise.resolve()
    }
    const minCols = clampGridAxis(args.minCols ?? FIT_MIN_COLS, FIT_MIN_COLS, FIT_MAX_COLS)
    // The scrollbar gutter sits over the screen's right edge, so columns claimed
    // across it are rendered and never seen.
    const usableWidth = box.clientWidth - measurePreviewViewportGutter(args.container)
    // Claim against whatever a column actually renders at. Trusting xterm's
    // reported cell alone over-claims when the real glyph advance rounds wider,
    // and the extra columns land outside the card.
    const columnWidth = Math.max(
      cell.width,
      measurePreviewRenderedColumnWidth(args.container, terminal.cols) ?? 0
    )
    const cols = clampGridAxis(Math.floor(usableWidth / columnWidth), minCols, FIT_MAX_COLS)
    const rows = clampGridAxis(
      Math.floor(box.clientHeight / cell.height),
      FIT_MIN_ROWS,
      FIT_MAX_ROWS
    )
    const fitKey = `${cols}x${rows}`
    if (fitKey === lastRequestedFit) {
      return Promise.resolve()
    }
    lastRequestedFit = fitKey
    // The resize triggers a main-side resync push; the reconnect snapshot
    // carries the new grid. If the claim didn't land (a phone owns the size),
    // the dialog's scaled fallback rendering stays correct as-is.
    const requestFit =
      viewRef || leaseId
        ? window.api.terminalPreview.fit(args.ptyId, cols, rows, viewRef, leaseId)
        : window.api.terminalPreview.fit(args.ptyId, cols, rows)
    return requestFit
      .then((applied) => {
        if (disposed || lastRequestedFit !== fitKey) {
          return
        }
        if (applied) {
          refusedFit = null
          refusedAttempts = 0
          args.onApplied?.(applied)
          return
        }
        // A refusal used to latch forever, leaving the lane stuck at whatever
        // grid the pane happened to own. Re-ask a bounded number of times —
        // enough to outlast a pane still settling, short of a tug-of-war with
        // an owner that genuinely wins.
        refusedAttempts = refusedFit === fitKey ? refusedAttempts + 1 : 1
        refusedFit = fitKey
        if (refusedAttempts >= MAX_REFUSED_CLAIM_RETRIES) {
          return
        }
        lastRequestedFit = null
        schedule()
      })
      .catch(() => undefined)
  }

  const schedule = (): void => {
    if (disposed) {
      return
    }
    if (timer) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      timer = null
      void request()
    }, FIT_REQUEST_DEBOUNCE_MS)
  }

  return {
    schedule,
    /**
     * Hand grid ownership to a reconnect's new lease BEFORE its predecessor is
     * released. Ownership is held per subscription, so dropping the old lease
     * first lets main reclaim the pane's grid, and the re-claim that follows
     * resizes the pty again — a resize triggers a resync, which reconnects,
     * which churns the lease: an endless flap. Claiming first makes the release
     * a no-op because the new lease already owns the pty.
     */
    reclaimForNewLease: (): Promise<void> => {
      lastRequestedFit = null
      refusedFit = null
      refusedAttempts = 0
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      return request()
    },
    dispose: (): void => {
      disposed = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
  }
}
