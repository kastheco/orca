/* eslint-disable max-lines -- Why: one xterm preview owns connection replay, passive lane behavior, input, sizing, and teardown as a single lifecycle. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import { subscribeToTerminalUserInput } from '@/components/terminal-pane/terminal-user-input-signal'
import { composeActiveTerminalTheme } from '@/components/terminal-pane/terminal-appearance'
import { useSystemPrefersDark } from '@/components/terminal-pane/use-system-prefers-dark'
import { TerminalKittyKeyboardModeTracker } from '../../../../shared/terminal-kitty-keyboard-mode-tracker'
import { replayPreviewConnectionSnapshot } from './preview-terminal-snapshot-replay'
import { useEffectiveMacOptionAsAlt } from '@/lib/keyboard-layout/use-effective-mac-option-as-alt'
import {
  buildPreviewAppearanceOptions,
  buildPreviewTerminalOptions
} from './preview-terminal-options'
import { syncPreviewTerminalLigatures } from './preview-terminal-ligatures'
import { installPreviewTerminalCompatibility } from './preview-terminal-compatibility'
import { createPreviewClipboardPaster } from './preview-terminal-paste'
import { installPreviewImeBridge, type PreviewImeBridge } from './preview-terminal-ime-bridge'
import type { DashboardCardTerminalInput } from '../../../../shared/dashboard-snapshot'
import { translate } from '@/i18n/i18n'
import { getBuiltinTheme, resolveEffectiveTerminalAppearance } from '@/lib/terminal-theme'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { installPreviewTerminalKeyHandler } from './preview-terminal-key-handler'
import { createPreviewGridClaim } from './preview-grid-claim'
import { watchDevicePixelRatio } from './preview-device-pixel-ratio-watch'
import { measurePreviewFrameWidth } from './preview-terminal-frame-width'
import { installPreviewTerminalAppMenuClipboard } from './preview-terminal-app-menu-clipboard'
import type {
  TerminalPreviewDataPayload,
  TerminalPreviewViewCandidate,
  TerminalPreviewViewReference
} from '../../../../shared/terminal-preview'

const PREVIEW_SCROLLBACK_ROWS = 24
// Why: main only ever serializes PREVIEW_SCROLLBACK_ROWS of history into this
// terminal, so the pane's user-configured scrollback would only cost memory.
const PREVIEW_SCROLLBACK_BUFFER_ROWS = 1000
const FALLBACK_COLS = 80
const FALLBACK_ROWS = 24
const RESYNC_RETRY_DELAY_MS = 150
const ATTACH_RETRY_MIN_DELAY_MS = 400
const ATTACH_RETRY_MAX_DELAY_MS = 5_000
// Why: codex and friends rewrap their whole TUI below ~80 columns, so a narrow
// lane card claims 80 anyway and scales the frame down rather than making the
// agent reflow into something unreadable.
const LANE_MIN_CLAIM_COLS = 80
// Upscaling a DOM-rendered terminal past ~1.6x turns crisp glyphs into mush.
const MAX_PREVIEW_SCALE = 1.6
// Below this the glyphs stop being readable, so a very tall frame clips (and
// anchors on the cursor) rather than shrinking further.
const MIN_PREVIEW_SCALE = 0.6
const FIT_FALLBACK_DELAY_MS = 120

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Live interactive view of an agent's terminal, streaming from the main
 * process's per-PTY headless emulator. On open it claims the PTY grid for its
 * own box (see createPreviewGridClaim) — lane previews included — so the
 * terminal renders properly sized rather than scaled. The terminal itself is
 * always created at the PTY's REAL cols/rows — serialized ANSI replayed into different
 * dimensions rewraps into garbage — and when someone else owns the grid (a
 * phone, a host reclaim) the oversized frame is scaled down to fit and
 * anchored so the cursor stays visible. Keystrokes pass through to the PTY;
 * DOM renderer so it never grabs a WebGL context.
 */
export function AgentTerminalPreview({
  ptyId,
  terminalInput = null,
  terminalView,
  passive = false,
  className
}: {
  ptyId: string
  /** Host-input facts relayed with the card; null routes bytes by client OS. */
  terminalInput?: DashboardCardTerminalInput | null
  terminalView?: TerminalPreviewViewCandidate
  /** Lane previews attach without taking focus; they still claim their grid. */
  passive?: boolean
  className?: string
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const settings = useAppStore((state) => state.settings)
  const systemPrefersDark = useSystemPrefersDark()
  const macOptionAsAlt = useEffectiveMacOptionAsAlt(settings?.terminalMacOptionAsAlt)
  // Why: keys and appearance must read live values without remounting the
  // terminal (a remount reconnects the pty and repaints from a new snapshot).
  const settingsRef = useRef(settings)
  const macOptionAsAltRef = useRef(macOptionAsAlt)
  const terminalInputRef = useRef(terminalInput)
  const terminalViewRef = useRef(terminalView)
  const terminalViewKey = terminalView
    ? `${terminalView.ptyId}\0${terminalView.paneKey}\0${terminalView.worktreeId}\0${terminalView.executionHostId}`
    : ''
  const requiresViewReference = Boolean(terminalView)
  const { terminalTheme, terminalMode } = useMemo(() => {
    if (!settings) {
      return { terminalTheme: null, terminalMode: 'dark' as const }
    }
    const appearance = resolveEffectiveTerminalAppearance(settings, systemPrefersDark)
    const theme = composeActiveTerminalTheme(
      appearance.theme ?? getBuiltinTheme(appearance.themeName),
      settings
    )
    return { terminalTheme: theme, terminalMode: appearance.mode }
  }, [settings, systemPrefersDark])
  // A null snapshot means no serializer knows this pty (it died or was never
  // spawned this session) — say so instead of painting a silent blank terminal.
  const [ptyGone, setPtyGone] = useState(false)

  // Why: refs are seeded at first render and refreshed on commit — assigning
  // during render trips react-compiler. Layout, not passive: xterm's keydown is
  // a native listener, so React would not flush a passive effect before the
  // next keystroke and a just-relayed profile could miss it.
  useLayoutEffect(() => {
    settingsRef.current = settings
    macOptionAsAltRef.current = macOptionAsAlt
    terminalInputRef.current = terminalInput
    terminalViewRef.current = terminalView
  }, [settings, macOptionAsAlt, terminalInput, terminalView])

  useEffect(() => {
    setPtyGone(false)
    const container = containerRef.current
    if (!container) {
      return
    }
    let disposed = false
    let viewRef: TerminalPreviewViewReference | undefined
    let leaseId: string | undefined
    let terminal: Terminal | null = null
    let offData: (() => void) | null = null
    let userInputDisposable: { dispose: () => void } | null = null
    let imeBridge: PreviewImeBridge | null = null
    let disposeKeyHandler: (() => void) | null = null
    let disposeTerminalCompatibility: (() => void) | null = null
    // Why: mirrors the pane's tracker — the policy needs the flags the TUI
    // negotiated, and this preview parses the same output stream the pane does.
    const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker()
    let refreshInFlight = false
    let refreshAgain = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    // Why: an attach-only preview can name a pane whose renderer surface is not
    // mounted yet (a lane the user never opened this session), and main can only
    // resolve a view reference once that pane publishes its leaf. Keep retrying
    // so the lane recovers on its own instead of latching "pane has closed".
    let attachRetryTimer: ReturnType<typeof setTimeout> | null = null
    let attachRetryDelay = ATTACH_RETRY_MIN_DELAY_MS
    const scheduleAttachRetry = (): void => {
      if (disposed || attachRetryTimer || !terminalViewRef.current) {
        return
      }
      const delay = attachRetryDelay
      attachRetryDelay = Math.min(ATTACH_RETRY_MAX_DELAY_MS, attachRetryDelay * 2)
      attachRetryTimer = setTimeout(() => {
        attachRetryTimer = null
        void setup()
      }, delay)
    }
    const pendingLivePayloads: Extract<TerminalPreviewDataPayload, { type: 'data' }>[] = []

    const fitToBox = (): void => {
      const screen = container.querySelector<HTMLElement>('.xterm-screen')
      const box = container.parentElement
      if (!screen || !box || !terminal) {
        return
      }
      // Contain, never stretch. The frame's grid is whatever the PTY currently
      // owns — the pane usually takes its geometry straight back after this
      // preview claims it — so scaling on width alone made text size a function
      // of the pane's column count: microscopic for a wide pane, huge for a
      // narrow one. Fitting both axes keeps glyph size proportional to the card,
      // and the readability floor lets a very tall frame clip and anchor instead
      // of shrinking into pixel soup.
      // Why the explicit width: this container is a shrink-to-fit flex item, so
      // .xterm collapses onto the screen and xterm's viewport draws its
      // scrollbar OVER the last cells. A pane never shows this because its
      // .xterm is full-width and the gutter lands past the screen's right edge.
      // The screen is sized from xterm's reported cell; the rows can render a
      // hair wider per column and spill past it, which is what the card clips.
      const frameWidth = measurePreviewFrameWidth(container, screen)
      container.style.width = `${frameWidth}px`
      // The readability floor is a HEIGHT concession: a very tall frame clips
      // and anchors instead of shrinking into pixel soup. Width gets no floor —
      // there is no anchor that saves a clipped column, it just disappears off
      // the card's right edge mid-glyph.
      const widthScale = box.clientWidth / Math.max(1, frameWidth)
      const heightScale = box.clientHeight / Math.max(1, screen.offsetHeight)
      const scale = Math.min(
        widthScale,
        clamp(heightScale, MIN_PREVIEW_SCALE, MAX_PREVIEW_SCALE),
        MAX_PREVIEW_SCALE
      )
      container.style.transform = scale === 1 ? '' : `scale(${scale})`
      // Anchor whichever end keeps the CURSOR row in view when the terminal is
      // taller than the box: a fresh shell prompts at the TOP of its screen
      // (blind bottom-anchoring clipped it away), while a busy TUI keeps its
      // action at the bottom.
      const cellHeight = screen.offsetHeight / Math.max(1, terminal.rows)
      const cursorBottom = (terminal.buffer.active.cursorY + 1) * cellHeight * scale
      const anchorTop = cursorBottom <= box.clientHeight
      box.style.alignItems = anchorTop ? 'flex-start' : 'flex-end'
      container.style.transformOrigin = anchorTop ? 'top left' : 'bottom left'
    }
    // Re-fit after every parsed write (cursor may move ends); rAF coalesces.
    let fitScheduled = false
    const scheduleFit = (): void => {
      if (fitScheduled) {
        return
      }
      fitScheduled = true
      // Why the timer as well as rAF: a dashboard in a hidden or occluded
      // window never gets a frame, and the preview would sit unfitted forever.
      const runFit = (): void => {
        if (!fitScheduled) {
          return
        }
        fitScheduled = false
        fitToBox()
      }
      requestAnimationFrame(runFit)
      setTimeout(runFit, FIT_FALLBACK_DELAY_MS)
    }

    const gridClaim = createPreviewGridClaim({
      ptyId,
      container,
      getTerminal: () => terminal,
      getViewRef: requiresViewReference ? () => viewRef : undefined,
      getLeaseId: () => leaseId,
      // Why: main resizes the PTY, but this terminal keeps rendering the grid
      // its last snapshot was parsed at. Without reconnecting at the new grid
      // the preview shows a frame unrelated to its card, which the scale-to-fit
      // then stretches or shrinks into nonsense.
      onApplied: (size) => {
        if (!terminal || (terminal.cols === size.cols && terminal.rows === size.rows)) {
          return
        }
        void setup(true)
      },
      ...(passive ? { minCols: LANE_MIN_CLAIM_COLS } : {})
    })
    // Why passive lanes claim too: a preview that never claims renders the pane's
    // real grid CSS-scaled into a narrow card, illegible at a full-width pane's
    // cols. `passive` withholds focus, not the size negotiation.
    const reclaimGrid = (): void => {
      gridClaim.schedule()
    }
    container.addEventListener('focusin', reclaimGrid)
    container.addEventListener('pointerdown', reclaimGrid)
    // Box growth/shrink (window resize) changes the reachable grid.
    const boxResizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            scheduleFit()
            gridClaim.schedule()
          })
    if (container.parentElement) {
      boxResizeObserver?.observe(container.parentElement)
    }
    boxResizeObserver?.observe(container)
    // A zoom step resizes the cells, not the card, so no observer above fires.
    const stopZoomWatch = watchDevicePixelRatio(() => {
      scheduleFit()
      gridClaim.schedule()
    })

    let replayDepth = 0
    const writeReplayed = (chunk: string, onDone?: () => void, live = false): void => {
      // Why: a redelivered snapshot repeats the TUI's one-time kitty push, so
      // replayed bytes must apply as idempotent sets (see the tracker's docs).
      if (live) {
        kittyKeyboardModes.scan(chunk)
      } else {
        kittyKeyboardModes.scanReplay(chunk)
      }
      replayDepth++
      terminal?.write(chunk, () => {
        replayDepth--
        scheduleFit()
        onDone?.()
      })
    }

    const writeLive = (payload: Extract<TerminalPreviewDataPayload, { type: 'data' }>): void => {
      if (!terminal) {
        pendingLivePayloads.push(payload)
        return
      }
      const payloadViewRef = viewRef
      writeReplayed(
        payload.data,
        () => {
          if (!disposed) {
            const ackRequest =
              payloadViewRef || payload.leaseId
                ? window.api.terminalPreview.ack(
                    ptyId,
                    payload.bytes,
                    payloadViewRef,
                    payload.leaseId
                  )
                : window.api.terminalPreview.ack(ptyId, payload.bytes)
            void ackRequest
          }
        },
        true
      )
    }

    const pasteClipboardText = createPreviewClipboardPaster({
      ptyId,
      container,
      getTerminal: () => terminal,
      getTerminalInput: () => terminalInputRef.current,
      isDisposed: () => disposed,
      getViewRef: requiresViewReference ? () => viewRef : undefined,
      getLeaseId: () => leaseId
    })

    const disposeImeNativeTextBridge = (): void => {
      imeBridge?.dispose()
      imeBridge = null
    }

    const installImeNativeTextBridge = (): void => {
      if (terminal) {
        // Why a live getter: kitty state can change between keydown and commit,
        // and the tracker outlives every reconnect inside this effect.
        imeBridge = installPreviewImeBridge(terminal, {
          getKittyKeyboardFlags: () => kittyKeyboardModes.flags
        })
      }
    }

    const installKeyHandler = (): void => {
      if (!terminal) {
        return
      }
      disposeKeyHandler = installPreviewTerminalKeyHandler({
        terminal,
        claimImeKeyEvent: (event) => imeBridge?.claimKeyEvent(event) ?? false,
        pasteClipboardText: (activeElement, source) =>
          void pasteClipboardText(activeElement, source),
        // Why: route through terminal.input so the chord's bytes carry core's user-input signal, like typed keys.
        sendInput: (data) => terminal?.input(data),
        getShortcutContext: () => ({
          clientPlatform: getShortcutPlatform(),
          macOptionAsAlt: macOptionAsAltRef.current,
          keybindings: useAppStore.getState().keybindings,
          terminalInput: terminalInputRef.current,
          getKittyKeyboardFlags: () => kittyKeyboardModes.flags,
          terminalShortcutPolicy: settingsRef.current?.terminalShortcutPolicy
        })
      })
    }

    const installTerminalCompatibility = (): void => {
      if (!terminal) {
        return
      }
      disposeTerminalCompatibility = installPreviewTerminalCompatibility(terminal, {
        getSettings: () => settingsRef.current
      })
    }

    const installInputRouting = (): void => {
      if (!terminal) {
        return
      }
      let pendingUserInputSignals = 0
      userInputDisposable = subscribeToTerminalUserInput(terminal, () => {
        pendingUserInputSignals = Math.min(32, pendingUserInputSignals + 1)
      })
      terminal.onData((data) => {
        const signaledUserInput = pendingUserInputSignals > 0
        if (signaledUserInput) {
          pendingUserInputSignals--
        }
        // Why: core's signal distinguishes real input from parser replies, so typing survives live replay without forwarding synthetic CPR/DA bytes.
        if (userInputDisposable ? !signaledUserInput : replayDepth > 0) {
          return
        }
        if (requiresViewReference && !viewRef) {
          return
        }
        reclaimGrid()
        const inputRequest =
          viewRef || leaseId
            ? window.api.terminalPreview.input(ptyId, data, viewRef, leaseId)
            : window.api.terminalPreview.input(ptyId, data)
        void inputRequest
      })
    }

    const replayConnection = (
      connection: Awaited<ReturnType<typeof window.api.terminalPreview.connect>>,
      replaceExisting: boolean,
      requestRefresh: () => void
    ): void => {
      const snap = connection.snapshot!
      if (!terminal) {
        terminal = new Terminal(
          buildPreviewTerminalOptions({
            settings: settingsRef.current,
            terminalInput: terminalInputRef.current,
            macOptionIsMeta: macOptionAsAltRef.current === 'true',
            theme: terminalTheme,
            themeMode: terminalMode,
            cols: clamp(snap.cols ?? FALLBACK_COLS, 2, 500),
            rows: clamp(snap.rows ?? FALLBACK_ROWS, 2, 200),
            scrollback: PREVIEW_SCROLLBACK_BUFFER_ROWS
          })
        )
        try {
          terminal.open(container)
        } catch {
          terminal.dispose()
          terminal = null
          return
        }
        terminalRef.current = terminal
        installTerminalCompatibility()
        installInputRouting()
        installImeNativeTextBridge()
        installKeyHandler()
      } else if (replaceExisting) {
        // Why: keep the old frame visible during capture, then atomically replace it once the authoritative snapshot arrives.
        terminal.resize(
          clamp(snap.cols ?? FALLBACK_COLS, 2, 500),
          clamp(snap.rows ?? FALLBACK_ROWS, 2, 200)
        )
        terminal.reset()
      }
      replayPreviewConnectionSnapshot({
        snapshot: snap,
        replay: connection.replay,
        kittyKeyboardModes,
        write: (chunk, live) => writeReplayed(chunk, undefined, live)
      })
      for (const payload of pendingLivePayloads.splice(0)) {
        writeLive(payload)
      }
      if (connection.resyncRequired) {
        refreshAgain = false
        // Why: sustained output can overflow every capture; delay retries so recovery cannot spin two serializations per event-loop turn.
        writeReplayed('', () => {
          if (disposed || retryTimer) {
            return
          }
          retryTimer = setTimeout(() => {
            retryTimer = null
            requestRefresh()
          }, RESYNC_RETRY_DELAY_MS)
        })
      } else if (refreshAgain) {
        refreshAgain = false
        // Queue behind every replay write so replacement never clears a half-parsed frame.
        writeReplayed('', requestRefresh)
      }
      scheduleFit()
      gridClaim.schedule()
      if (!passive) {
        terminal.focus()
      }
    }

    const installDataListener = (): void => {
      if (offData) {
        return
      }
      offData = window.api.terminalPreview.onData((payload) => {
        if (
          payload.ptyId !== ptyId ||
          (requiresViewReference && (!viewRef || payload.viewId !== viewRef.terminalHandle)) ||
          (!requiresViewReference && payload.viewId) ||
          (leaseId ? payload.leaseId !== leaseId : Boolean(payload.leaseId))
        ) {
          return
        }
        if (payload.type === 'resync') {
          void setup(true)
          return
        }
        writeLive(payload)
      })
    }

    const setup = async (replaceExisting = false): Promise<void> => {
      if (refreshInFlight) {
        refreshAgain = true
        return
      }
      refreshInFlight = true
      // Why: a failed attach tears the live listener down; a retry must own one again.
      installDataListener()
      const connection = await window.api.terminalPreview.connect(ptyId, {
        scrollbackRows: PREVIEW_SCROLLBACK_ROWS,
        lease: true,
        ...(terminalViewRef.current ? { view: terminalViewRef.current } : {})
      })
      if (disposed) {
        if (connection.viewRef || connection.leaseId) {
          void window.api.terminalPreview.unsubscribe(ptyId, connection.viewRef, connection.leaseId)
        }
        return
      }
      const snap = connection.snapshot
      if (!snap) {
        refreshInFlight = false
        setPtyGone(true)
        offData?.()
        offData = null
        userInputDisposable?.dispose()
        userInputDisposable = null
        disposeImeNativeTextBridge()
        disposeTerminalCompatibility?.()
        disposeTerminalCompatibility = null
        disposeKeyHandler?.()
        disposeKeyHandler = null
        terminal?.dispose()
        terminal = null
        terminalRef.current = null
        const unsubscribeRequest =
          viewRef || leaseId
            ? window.api.terminalPreview.unsubscribe(ptyId, viewRef, leaseId)
            : window.api.terminalPreview.unsubscribe(ptyId)
        void unsubscribeRequest
        viewRef = undefined
        leaseId = undefined
        scheduleAttachRetry()
        return
      }
      const previousViewRef = viewRef
      const previousLeaseId = leaseId
      viewRef = connection.viewRef
      leaseId = connection.leaseId
      if (previousLeaseId && previousLeaseId !== leaseId) {
        // Claim under the new lease first — see reclaimForNewLease.
        await gridClaim.reclaimForNewLease()
        if (disposed) {
          return
        }
        void window.api.terminalPreview.unsubscribe(ptyId, previousViewRef, previousLeaseId)
      }
      if (terminalViewRef.current && !viewRef) {
        refreshInFlight = false
        setPtyGone(true)
        scheduleAttachRetry()
        return
      }
      refreshInFlight = false
      attachRetryDelay = ATTACH_RETRY_MIN_DELAY_MS
      setPtyGone(false)
      if (!connection.resyncRequired && retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      replayConnection(connection, replaceExisting, () => void setup(true))
    }

    const disposeAppMenuClipboard = installPreviewTerminalAppMenuClipboard({
      container,
      getTerminal: () => terminal,
      pasteClipboardText
    })

    installDataListener()
    void setup()

    return () => {
      disposed = true
      if (retryTimer) {
        clearTimeout(retryTimer)
      }
      if (attachRetryTimer) {
        clearTimeout(attachRetryTimer)
      }
      gridClaim.dispose()
      container.removeEventListener('focusin', reclaimGrid)
      container.removeEventListener('pointerdown', reclaimGrid)
      boxResizeObserver?.disconnect()
      stopZoomWatch()
      disposeAppMenuClipboard()
      offData?.()
      userInputDisposable?.dispose()
      disposeImeNativeTextBridge()
      disposeTerminalCompatibility?.()
      disposeKeyHandler?.()
      const unsubscribeRequest =
        viewRef || leaseId
          ? window.api.terminalPreview.unsubscribe(ptyId, viewRef, leaseId)
          : window.api.terminalPreview.unsubscribe(ptyId)
      void unsubscribeRequest
      terminal?.dispose()
      terminalRef.current = null
    }
  }, [passive, ptyId, requiresViewReference, terminalViewKey, terminalTheme, terminalMode])

  // Why: appearance settings must land on the open terminal, and the OS input
  // source can flip Option-as-Alt with no settings change at all. A remount
  // would reconnect the pty and repaint the agent's screen from a new snapshot.
  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal) {
      return
    }
    Object.assign(
      terminal.options,
      buildPreviewAppearanceOptions(settings, macOptionAsAlt === 'true')
    )
    syncPreviewTerminalLigatures(terminal, settings)
  }, [settings, macOptionAsAlt])

  return (
    // Why: a size FIXED by the viewport (not shrink-to-fit) + overflow-hidden
    // keeps the dialog stable no matter how wide/tall the pane's serialized
    // buffer is. The terminal keeps the pane's true dimensions and is scaled/
    // clipped to fit; fitToBox anchors whichever end keeps the cursor in view.
    <div
      className={cn(
        'relative h-[calc(100vh-140px)] w-full overflow-hidden bg-background p-1.5',
        className
      )}
      style={terminalTheme?.background ? { backgroundColor: terminalTheme.background } : undefined}
    >
      {ptyGone ? (
        <div className="absolute inset-0 flex items-center justify-center px-2.5 py-8 text-center text-[11px] text-muted-foreground">
          {translate(
            'dashboardPopout.terminal.closed',
            "No live terminal — this agent's pane has closed."
          )}
        </div>
      ) : null}
      <div
        aria-hidden={ptyGone || undefined}
        className={cn('flex h-full w-full items-end overflow-hidden', ptyGone && 'invisible')}
      >
        <div ref={containerRef} className="origin-bottom-left" />
      </div>
    </div>
  )
}
