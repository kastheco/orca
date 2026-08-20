// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPreviewGridClaim } from './preview-grid-claim'

function dimension(element: HTMLElement, name: string, value: number): void {
  Object.defineProperty(element, name, { configurable: true, value })
}

describe('createPreviewGridClaim', () => {
  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('waits for a resize signal instead of polling while layout is unmeasurable', async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async () => ({ cols: 90, rows: 30 }))
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    box.appendChild(container)
    container.appendChild(screen)
    dimension(box, 'clientWidth', 900)
    dimension(box, 'clientHeight', 480)
    dimension(screen, 'offsetWidth', 0)
    dimension(screen, 'offsetHeight', 0)
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () => ({ cols: 80, rows: 24 }) as never
    })

    claim.schedule()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fit).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    dimension(screen, 'offsetWidth', 800)
    dimension(screen, 'offsetHeight', 384)
    claim.schedule()
    await vi.advanceTimersByTimeAsync(200)
    expect(fit).toHaveBeenCalledWith('pty-1', 90, 30)
    claim.dispose()
  })

  it('measures the cell from the render service, not the lagging frame', async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async (_ptyId: string, cols: number, rows: number) => ({ cols, rows }))
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    box.appendChild(container)
    container.appendChild(screen)
    dimension(box, 'clientWidth', 900)
    dimension(box, 'clientHeight', 480)
    // The frame still shows the pre-resize 200-col grid; the cell is 10x16.
    dimension(screen, 'offsetWidth', 2000)
    dimension(screen, 'offsetHeight', 384)
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () =>
        ({
          cols: 50,
          rows: 24,
          _core: { _renderService: { dimensions: { css: { cell: { width: 10, height: 16 } } } } }
        }) as never
    })

    claim.schedule()
    await vi.advanceTimersByTimeAsync(200)
    expect(fit).toHaveBeenCalledWith('pty-1', 90, 30)
    claim.dispose()
  })

  it("never claims below a lane preview's column floor", async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async (_ptyId: string, cols: number, rows: number) => ({ cols, rows }))
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    box.appendChild(container)
    container.appendChild(screen)
    // A narrow card holds 40 columns; the agent's TUI needs 80.
    dimension(box, 'clientWidth', 400)
    dimension(box, 'clientHeight', 480)
    dimension(screen, 'offsetWidth', 800)
    dimension(screen, 'offsetHeight', 384)
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () => ({ cols: 80, rows: 24 }) as never,
      minCols: 80
    })

    claim.schedule()
    await vi.advanceTimersByTimeAsync(200)
    expect(fit).toHaveBeenCalledWith('pty-1', 80, 30)
    claim.dispose()
  })

  it('re-asks a bounded number of times when the claim is refused', async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async () => null)
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    box.appendChild(container)
    container.appendChild(screen)
    dimension(box, 'clientWidth', 900)
    dimension(box, 'clientHeight', 480)
    dimension(screen, 'offsetWidth', 800)
    dimension(screen, 'offsetHeight', 384)
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () => ({ cols: 80, rows: 24 }) as never
    })

    claim.schedule()
    await vi.advanceTimersByTimeAsync(2_000)
    // A refusal used to latch forever and leave the lane at the pane's grid.
    expect(fit).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    claim.dispose()
  })

  it('coalesces a continuous resize burst into one settled fit request', async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async (_ptyId: string, cols: number, rows: number) => ({ cols, rows }))
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    box.appendChild(container)
    container.appendChild(screen)
    dimension(box, 'clientWidth', 800)
    dimension(box, 'clientHeight', 480)
    dimension(screen, 'offsetWidth', 800)
    dimension(screen, 'offsetHeight', 384)
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () => ({ cols: 80, rows: 24 }) as never
    })

    claim.schedule()
    for (let step = 1; step <= 10; step += 1) {
      await vi.advanceTimersByTimeAsync(100)
      dimension(box, 'clientWidth', 800 + step * 20)
      claim.schedule()
    }

    expect(fit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(fit).toHaveBeenCalledTimes(1)
    expect(fit).toHaveBeenCalledWith('pty-1', 100, 30)
    claim.dispose()
  })
  it('re-claims for a new lease before the old one is released', async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async (_ptyId: string, cols: number, rows: number) => ({ cols, rows }))
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    box.appendChild(container)
    container.appendChild(screen)
    dimension(box, 'clientWidth', 900)
    dimension(box, 'clientHeight', 480)
    dimension(screen, 'offsetWidth', 800)
    dimension(screen, 'offsetHeight', 384)
    let lease = 'lease-1'
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () => ({ cols: 80, rows: 24 }) as never,
      getLeaseId: () => lease
    })

    claim.schedule()
    await vi.advanceTimersByTimeAsync(200)
    expect(fit).toHaveBeenCalledTimes(1)
    // Same target grid: without the reset a reconnect would dedupe itself out
    // and the fresh lease would own nothing.
    lease = 'lease-2'
    await claim.reclaimForNewLease()
    expect(fit).toHaveBeenCalledTimes(2)
    expect(fit).toHaveBeenLastCalledWith('pty-1', 90, 30, undefined, 'lease-2')
    claim.dispose()
  })
  it('reserves the viewport scrollbar gutter so claimed columns stay visible', async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async (_ptyId: string, cols: number, rows: number) => ({ cols, rows }))
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    const viewport = document.createElement('div')
    viewport.className = 'xterm-viewport'
    box.appendChild(container)
    container.append(viewport, screen)
    dimension(box, 'clientWidth', 900)
    dimension(box, 'clientHeight', 480)
    dimension(screen, 'offsetWidth', 800)
    dimension(screen, 'offsetHeight', 384)
    // A 20px scrollbar gutter: 900px holds 88 columns, not 90.
    dimension(viewport, 'offsetWidth', 800)
    dimension(viewport, 'clientWidth', 780)
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () => ({ cols: 80, rows: 24 }) as never
    })

    claim.schedule()
    await vi.advanceTimersByTimeAsync(200)
    expect(fit).toHaveBeenCalledWith('pty-1', 88, 30)
    claim.dispose()
  })
  it('claims against the width a column actually renders at', async () => {
    vi.useFakeTimers()
    const fit = vi.fn(async (_ptyId: string, cols: number, rows: number) => ({ cols, rows }))
    Object.assign(window, { api: { terminalPreview: { fit } } })
    const box = document.createElement('div')
    const container = document.createElement('div')
    const screen = document.createElement('div')
    screen.className = 'xterm-screen'
    const rows = document.createElement('div')
    rows.className = 'xterm-rows'
    box.appendChild(container)
    container.appendChild(screen)
    screen.appendChild(rows)
    dimension(box, 'clientWidth', 900)
    dimension(box, 'clientHeight', 480)
    dimension(screen, 'offsetWidth', 800)
    dimension(screen, 'offsetHeight', 384)
    // 80 columns rendering 840px wide: 10.5px each, so 900px holds 85, not 90.
    dimension(rows, 'scrollWidth', 840)
    const claim = createPreviewGridClaim({
      ptyId: 'pty-1',
      container,
      getTerminal: () => ({ cols: 80, rows: 24 }) as never
    })

    claim.schedule()
    await vi.advanceTimersByTimeAsync(200)
    expect(fit).toHaveBeenCalledWith('pty-1', 85, 30)
    claim.dispose()
  })
})
