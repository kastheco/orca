/* eslint-disable max-lines -- Why: terminal preview subscriptions, incarnation fencing, leases, input, and fit claims share one privileged IPC lifecycle and must clean up through the same authority map. */
import { ipcMain, type WebContents } from 'electron'
import type {
  TerminalPreviewConnectResult,
  TerminalPreviewSnapshot,
  TerminalPreviewViewCandidate,
  TerminalPreviewViewReference
} from '../../shared/terminal-preview'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isDashboardPopoutRenderer } from '../window/dashboard-popout-window'
import { isTrustedUIRenderer } from './ui'
import {
  TERMINAL_PREVIEW_OUTPUT_BATCH_MAX_BYTES,
  TerminalPreviewOutputStream
} from './terminal-preview-output-stream'

const PREVIEW_ID_MAX_LENGTH = 4096
const PREVIEW_LEASE_ID_MAX_LENGTH = 128

function isValidPtyId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PREVIEW_ID_MAX_LENGTH
}

// Why: the preview dialog has two hosts — the pop-out window and the main
// renderer's in-window overlay. The trusted UI renderer already has full PTY
// access through the regular terminal channels, so admitting it adds no reach.
function isTerminalPreviewRenderer(sender: WebContents): boolean {
  return isDashboardPopoutRenderer(sender) || isTrustedUIRenderer(sender)
}
/** Pop-out terminal transport with an atomic snapshot/live boundary. */
export function registerTerminalPreviewHandlers(runtime: OrcaRuntimeService): void {
  ipcMain.removeHandler('terminalPreview:connect')
  ipcMain.removeHandler('terminalPreview:unsubscribe')
  ipcMain.removeHandler('terminalPreview:input')
  ipcMain.removeHandler('terminalPreview:ack')
  ipcMain.removeHandler('terminalPreview:fit')

  const subscriptionsByContents = new Map<number, Map<string, TerminalPreviewOutputStream>>()
  let nextLeaseId = 0
  // Why: the preview dialog claims the PTY grid through the remote-desktop
  // viewer registry so the main-window pane parks and later reclaims its own
  // geometry. Claims are tracked per viewer webContents so an explicit
  // unsubscribe or a destroyed window always releases the size floor.
  const fitClaimsByContents = new Map<
    number,
    Map<string, { ptyId: string; viewerKey: string; token: symbol }>
  >()

  const previewViewerKey = (contentsId: number, viewId?: string): string =>
    viewId ? `dashboard-popout:${contentsId}:${viewId}` : `dashboard-popout:${contentsId}`
  const subscriptionKey = (ptyId: string, viewRef?: TerminalPreviewViewReference): string =>
    viewRef?.terminalHandle ?? ptyId
  const validLeaseId = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= PREVIEW_LEASE_ID_MAX_LENGTH
  const requestKey = (
    ptyId: string,
    viewRef?: TerminalPreviewViewReference,
    leaseId?: string
  ): string => leaseId ?? subscriptionKey(ptyId, viewRef)
  // Why the attached check and not exact surface identity: a window-graph
  // reload or a transient second leaf fails the exact one for a beat. Gating
  // live traffic on it froze the lane permanently — input dropped, acks refused
  // (so backpressure never released), stream disposed with nobody told.
  const currentView = (viewRef: unknown): viewRef is TerminalPreviewViewReference =>
    Boolean(
      viewRef &&
      typeof viewRef === 'object' &&
      runtime.isTerminalPreviewViewReferenceAttached(viewRef as TerminalPreviewViewReference)
    )
  const currentViewForPty = (
    ptyId: string,
    viewRef: unknown
  ): viewRef is TerminalPreviewViewReference => currentView(viewRef) && viewRef.ptyId === ptyId
  const exactViewForPty = (
    ptyId: string,
    viewRef: unknown
  ): viewRef is TerminalPreviewViewReference =>
    Boolean(
      viewRef &&
      typeof viewRef === 'object' &&
      (viewRef as TerminalPreviewViewReference).ptyId === ptyId &&
      typeof (viewRef as TerminalPreviewViewReference).terminalHandle === 'string' &&
      (viewRef as TerminalPreviewViewReference).terminalHandle.length > 0
    )

  const releaseFitClaim = (contentsId: number, key: string): void => {
    const claimed = fitClaimsByContents.get(contentsId)
    const claim = claimed?.get(key)
    if (!claimed || !claim) {
      return
    }
    claimed.delete(key)
    if (claimed.size === 0) {
      fitClaimsByContents.delete(contentsId)
    }
    void runtime.unregisterRemoteDesktopViewer(claim.ptyId, claim.viewerKey).catch(() => undefined)
  }

  const removeSubscription = (subscription: TerminalPreviewOutputStream): void => {
    const perPty = subscriptionsByContents.get(subscription.contents.id)
    const key = subscription.leaseId ?? subscription.viewId ?? subscription.ptyId
    if (perPty?.get(key) === subscription) {
      perPty.delete(key)
    }
  }

  const disposeContents = (contentsId: number): void => {
    const perPty = subscriptionsByContents.get(contentsId)
    if (perPty) {
      for (const subscription of perPty.values()) {
        subscription.dispose()
      }
      subscriptionsByContents.delete(contentsId)
    }
    // Why: releasing one claim mutates this map while the remaining claims still need teardown.
    for (const key of fitClaimsByContents.get(contentsId)?.keys() ?? []) {
      releaseFitClaim(contentsId, key)
    }
  }

  const subscriptionsFor = (contents: WebContents): Map<string, TerminalPreviewOutputStream> => {
    let perPty = subscriptionsByContents.get(contents.id)
    if (!perPty) {
      perPty = new Map()
      subscriptionsByContents.set(contents.id, perPty)
      contents.once('destroyed', () => disposeContents(contents.id))
    }
    return perPty
  }

  const subscriptionForRequest = (
    contentsId: number,
    ptyId: string,
    viewRef?: TerminalPreviewViewReference,
    leaseId?: string
  ): TerminalPreviewOutputStream | undefined => {
    const subscription = subscriptionsByContents
      .get(contentsId)
      ?.get(requestKey(ptyId, viewRef, leaseId))
    if (
      !subscription ||
      subscription.ptyId !== ptyId ||
      (viewRef && subscription.viewId !== viewRef.terminalHandle) ||
      (leaseId && subscription.leaseId !== leaseId)
    ) {
      return undefined
    }
    return subscription
  }

  ipcMain.handle(
    'terminalPreview:connect',
    async (
      event,
      args: {
        ptyId?: unknown
        view?: TerminalPreviewViewCandidate
        opts?: { scrollbackRows?: unknown; lease?: unknown }
      }
    ): Promise<TerminalPreviewConnectResult> => {
      if (!isTerminalPreviewRenderer(event.sender) || !isValidPtyId(args?.ptyId)) {
        return { snapshot: null, replay: [] }
      }
      const ptyId = args.ptyId
      const viewRef = args.view
        ? (runtime.resolveTerminalPreviewViewReference(args.view) ?? undefined)
        : undefined
      if (args.view && !viewRef) {
        return { snapshot: null, replay: [] }
      }
      const leaseId = args.opts?.lease === true ? `${event.sender.id}:${++nextLeaseId}` : undefined
      const perPty = subscriptionsFor(event.sender)
      const key = requestKey(ptyId, viewRef, leaseId)
      if (leaseId) {
        for (const existing of perPty.values()) {
          if (existing.ptyId === ptyId && existing.viewId === viewRef?.terminalHandle) {
            existing.dispose()
          }
        }
      } else {
        perPty.get(key)?.dispose()
      }

      const subscription = new TerminalPreviewOutputStream(
        event.sender,
        ptyId,
        viewRef?.terminalHandle,
        leaseId,
        runtime.registerRawTerminalViewSubscriber(ptyId),
        removeSubscription
      )
      const viewIsCurrent = (): boolean =>
        !viewRef || runtime.isTerminalPreviewViewReferenceAttached(viewRef)
      // Why resync instead of dispose: disposing is invisible to the renderer,
      // so the preview keeps painting a frozen frame forever. A resync makes it
      // reconnect, where the reference is re-resolved (and fails loudly if the
      // pane really is gone).
      const unsubscribeData = runtime.subscribeToTerminalData(ptyId, (data, meta) => {
        if (!viewIsCurrent()) {
          subscription.requestResync()
          return
        }
        subscription.append(data, meta)
      })
      let previewSize = runtime.getTerminalSize(ptyId)
      // Why: any grid change (dialog fit landing, host reclaim, phone takeover)
      // invalidates bytes parsed at the old width — push a resync so the
      // renderer reconnects and repaints from a snapshot at the new grid.
      const unsubscribeResize = runtime.subscribeToTerminalResize(ptyId, (event) => {
        if (!viewIsCurrent()) {
          subscription.requestResync()
          return
        }
        if (previewSize?.cols === event.cols && previewSize.rows === event.rows) {
          return
        }
        previewSize = { cols: event.cols, rows: event.rows }
        subscription.requestResync()
      })
      subscription.setDataSubscription(() => {
        unsubscribeData()
        unsubscribeResize()
      })
      perPty.set(key, subscription)

      const requestedRows = args.opts?.scrollbackRows
      const scrollbackRows =
        typeof requestedRows === 'number' && Number.isFinite(requestedRows)
          ? Math.max(0, Math.min(1000, Math.floor(requestedRows)))
          : undefined
      let snapshot: TerminalPreviewSnapshot | null
      let resyncRequired = false
      try {
        snapshot = await runtime.serializeTerminalBuffer(ptyId, { scrollbackRows })
        if (subscription.consumeInitialOverflow() && !subscription.disposed) {
          snapshot = await runtime.serializeTerminalBuffer(ptyId, { scrollbackRows })
          if (subscription.consumeInitialOverflow()) {
            // Why: never replay a tail with a silently missing middle; the renderer keeps its old frame while reconnecting.
            resyncRequired = true
          }
        }
      } catch {
        subscription.dispose()
        return { snapshot: null, replay: [] }
      }
      if (subscription.disposed || !viewIsCurrent()) {
        subscription.dispose()
        return { snapshot: null, replay: [] }
      }
      if (!snapshot) {
        // Why: a failed lookup has no future live boundary; release raw presence even if the renderer never invokes unsubscribe.
        subscription.dispose()
        return { snapshot: null, replay: [] }
      }
      previewSize = { cols: snapshot.cols, rows: snapshot.rows }

      const replay = subscription.completeSnapshot(snapshot.seq)
      if (resyncRequired) {
        // Why: no live writes may outlive this stream and acknowledge bytes against its replacement.
        subscription.pauseForReconnect()
      }
      return {
        snapshot,
        replay,
        ...(resyncRequired ? { resyncRequired: true } : {}),
        ...(viewRef ? { viewRef } : {}),
        ...(leaseId ? { leaseId } : {})
      }
    }
  )

  ipcMain.handle(
    'terminalPreview:input',
    (
      event,
      args: { ptyId?: unknown; viewRef?: unknown; leaseId?: unknown; data?: unknown }
    ): Promise<boolean> => {
      if (
        !isTerminalPreviewRenderer(event.sender) ||
        !isValidPtyId(args?.ptyId) ||
        typeof args.data !== 'string'
      ) {
        return Promise.resolve(false)
      }
      if (args.viewRef && !currentViewForPty(args.ptyId, args.viewRef)) {
        return Promise.resolve(false)
      }
      if (args.leaseId !== undefined) {
        if (!validLeaseId(args.leaseId)) {
          return Promise.resolve(false)
        }
        const viewRef = args.viewRef as TerminalPreviewViewReference | undefined
        if (!subscriptionForRequest(event.sender.id, args.ptyId, viewRef, args.leaseId)) {
          return Promise.resolve(false)
        }
      }
      return runtime.writeTerminalPreviewInput(args.ptyId, args.data)
    }
  )

  ipcMain.handle(
    'terminalPreview:ack',
    (
      event,
      args: { ptyId?: unknown; viewRef?: unknown; leaseId?: unknown; bytes?: unknown }
    ): void => {
      if (
        !isTerminalPreviewRenderer(event.sender) ||
        !isValidPtyId(args?.ptyId) ||
        typeof args.bytes !== 'number' ||
        !Number.isFinite(args.bytes) ||
        args.bytes <= 0 ||
        args.bytes > TERMINAL_PREVIEW_OUTPUT_BATCH_MAX_BYTES
      ) {
        return
      }
      if (args.viewRef && !currentViewForPty(args.ptyId, args.viewRef)) {
        return
      }
      if (args.leaseId !== undefined && !validLeaseId(args.leaseId)) {
        return
      }
      subscriptionForRequest(
        event.sender.id,
        args.ptyId,
        args.viewRef as TerminalPreviewViewReference | undefined,
        args.leaseId
      )?.acknowledge(args.bytes)
    }
  )

  // Why: the dialog asks for a grid matching its own box; the PTY resizes to
  // it through the remote-desktop viewer registry (host pane parks, phone
  // still wins). Returns the size actually in effect so the renderer can keep
  // its scale-to-fit fallback when the claim did not land.
  ipcMain.handle(
    'terminalPreview:fit',
    async (
      event,
      args: {
        ptyId?: unknown
        viewRef?: unknown
        leaseId?: unknown
        cols?: unknown
        rows?: unknown
      }
    ): Promise<{ cols: number; rows: number } | null> => {
      if (
        !isTerminalPreviewRenderer(event.sender) ||
        !isValidPtyId(args?.ptyId) ||
        typeof args.cols !== 'number' ||
        typeof args.rows !== 'number' ||
        !Number.isFinite(args.cols) ||
        !Number.isFinite(args.rows)
      ) {
        return null
      }
      if (args.viewRef && !currentViewForPty(args.ptyId, args.viewRef)) {
        return null
      }
      if (args.leaseId !== undefined && !validLeaseId(args.leaseId)) {
        return null
      }
      const ptyId = args.ptyId
      const viewRef = args.viewRef as TerminalPreviewViewReference | undefined
      const leaseId = args.leaseId as string | undefined
      if (leaseId && !subscriptionForRequest(event.sender.id, ptyId, viewRef, leaseId)) {
        return null
      }
      const key = requestKey(ptyId, viewRef, leaseId)
      // Why: guarantees the destroyed hook exists even if this claim outlives
      // the current output stream across a resync reconnect.
      subscriptionsFor(event.sender)
      let claimed = fitClaimsByContents.get(event.sender.id)
      if (!claimed) {
        claimed = new Map()
        fitClaimsByContents.set(event.sender.id, claimed)
      }
      const claimToken = Symbol('terminal-preview-fit')
      const viewerKey = previewViewerKey(event.sender.id, leaseId ?? viewRef?.terminalHandle)
      claimed.set(key, { ptyId, viewerKey, token: claimToken })
      try {
        const applied = await runtime.updateRemoteDesktopViewer(
          ptyId,
          viewerKey,
          viewerKey,
          args.cols,
          args.rows
        )
        if (fitClaimsByContents.get(event.sender.id)?.get(key)?.token !== claimToken) {
          return null
        }
        if (!applied) {
          releaseFitClaim(event.sender.id, key)
          return null
        }
      } catch {
        if (fitClaimsByContents.get(event.sender.id)?.get(key)?.token === claimToken) {
          releaseFitClaim(event.sender.id, key)
        }
        return null
      }
      return runtime.getTerminalSize(ptyId)
    }
  )

  ipcMain.handle(
    'terminalPreview:unsubscribe',
    (event, args: { ptyId?: unknown; viewRef?: unknown; leaseId?: unknown }): void => {
      if (!isTerminalPreviewRenderer(event.sender) || !isValidPtyId(args?.ptyId)) {
        return
      }
      if (args.viewRef && !exactViewForPty(args.ptyId, args.viewRef)) {
        return
      }
      if (args.leaseId !== undefined && !validLeaseId(args.leaseId)) {
        return
      }
      const viewRef = args.viewRef as TerminalPreviewViewReference | undefined
      const leaseId = args.leaseId as string | undefined
      const key = requestKey(args.ptyId, viewRef, leaseId)
      subscriptionForRequest(event.sender.id, args.ptyId, viewRef, leaseId)?.dispose()
      releaseFitClaim(event.sender.id, key)
    }
  )
}
