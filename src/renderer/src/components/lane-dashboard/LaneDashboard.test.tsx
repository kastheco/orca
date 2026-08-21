// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { DashboardSnapshot } from '../../../../shared/dashboard-snapshot'
import { worktreeWorkspaceKey } from '../../../../shared/workspace-scope'
import { TooltipProvider } from '@/components/ui/tooltip'

const mocks = vi.hoisted(() => ({
  activate: vi.fn(),
  requestMount: vi.fn(),
  setOrder: vi.fn(),
  state: {} as Record<string, unknown>,
  snapshot: { generatedAt: 1, cards: [] } as DashboardSnapshot
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state)
}))
vi.mock('@/lib/worktree-activation', () => ({ activateAndRevealWorkspace: mocks.activate }))
vi.mock('@/components/terminal/background-terminal-worktree-mount', () => ({
  requestBackgroundTerminalWorktreeMount: mocks.requestMount
}))
vi.mock('@/components/dashboard/useLiveDashboardSnapshot', () => ({
  useLiveDashboardSnapshot: () => mocks.snapshot
}))
vi.mock('@/components/dashboard-popout/AgentTerminalPreview', () => ({
  AgentTerminalPreview: ({ ptyId }: { ptyId: string }) => (
    <div data-testid="lane-terminal">{ptyId}</div>
  )
}))
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <span role="tooltip">{children}</span>,
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>
}))

import { LaneDashboard } from './LaneDashboard'

const parent = {
  id: 'parent',
  instanceId: 'ip',
  repoId: 'repo',
  hostId: 'local',
  displayName: 'Parent'
}
const child = (id: string) => ({
  id,
  instanceId: `i-${id}`,
  repoId: 'repo',
  hostId: 'local',
  displayName: id
})

describe('LaneDashboard', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    const first = child('first')
    const second = child('second')
    const lineage = (item: ReturnType<typeof child>) => ({
      worktreeId: item.id,
      worktreeInstanceId: item.instanceId,
      parentWorktreeId: parent.id,
      parentWorktreeInstanceId: parent.instanceId,
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    })
    mocks.state = {
      repos: [{ id: 'repo', executionHostId: 'local' }],
      worktreesByRepo: { repo: [parent, first, second] },
      folderWorkspaces: [],
      worktreeLineageById: { first: lineage(first), second: lineage(second) },
      workspaceLineageByChildKey: {},
      laneDashboardChildOrderByWorkspaceKey: {},
      setLaneDashboardChildOrder: mocks.setOrder
    }
    mocks.snapshot = {
      generatedAt: 1,
      cards: [first, second].map((item, index) => ({
        paneKey: `tab-${index}:leaf`,
        ptyId: `pty-${index}`,
        terminalView: {
          ptyId: `pty-${index}`,
          paneKey: `tab-${index}:leaf`,
          worktreeId: item.id,
          executionHostId: 'local'
        },
        agentType: 'codex',
        bucket: 'working',
        dotState: 'working',
        task: '',
        repoId: 'repo',
        worktreeId: item.id,
        tabId: `tab-${index}`,
        leafId: 'leaf',
        repoName: 'Repo',
        worktreeName: item.id,
        workspaceKind: 'worktree',
        executionHostId: 'local',
        startedAt: 1,
        finishedAt: null,
        stateChangedAt: 1,
        unseen: false
      }))
    }
    vi.clearAllMocks()
  })

  it('renders two attach-only lanes, scrolls horizontally, and routes Open by host', () => {
    render(
      <TooltipProvider>
        <LaneDashboard parentWorkspaceKey={worktreeWorkspaceKey(parent.id)} onClose={() => {}} />
      </TooltipProvider>
    )
    expect(screen.getAllByTestId('lane-terminal')).toHaveLength(2)
    expect(screen.getByRole('tooltip', { name: 'Close Lane Dashboard' })).toBeTruthy()
    expect(
      screen.getByTestId('lane-dashboard-scroller').classList.contains('overflow-x-auto')
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Open first' }))
    expect(mocks.activate).toHaveBeenCalledWith(worktreeWorkspaceKey('first'), {
      executionHostId: 'local'
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove first from dashboard' }))
    expect(mocks.setOrder).toHaveBeenCalledWith(worktreeWorkspaceKey(parent.id), [
      worktreeWorkspaceKey('second')
    ])
  })

  it('background-mounts each lane pane so main can resolve its view reference', () => {
    render(
      <TooltipProvider>
        <LaneDashboard parentWorkspaceKey={worktreeWorkspaceKey(parent.id)} onClose={() => {}} />
      </TooltipProvider>
    )

    expect(mocks.requestMount.mock.calls.map(([detail]) => detail)).toEqual([
      { worktreeId: 'first', tabIds: ['tab-0'] },
      { worktreeId: 'second', tabIds: ['tab-1'] }
    ])
  })

  it('keeps offscreen lanes from mounting live terminal previews', async () => {
    const children = Array.from({ length: 8 }, (_, index) => child(`child-${index}`))
    mocks.state = {
      ...mocks.state,
      worktreesByRepo: { repo: [parent, ...children] },
      worktreeLineageById: Object.fromEntries(
        children.map((item) => [
          item.id,
          {
            worktreeId: item.id,
            worktreeInstanceId: item.instanceId,
            parentWorktreeId: parent.id,
            parentWorktreeInstanceId: parent.instanceId,
            origin: 'orchestration',
            capture: { source: 'orchestration-context', confidence: 'explicit' },
            createdAt: 1
          }
        ])
      )
    }
    mocks.snapshot = {
      generatedAt: 1,
      cards: children.map((item, index) => ({
        paneKey: `tab-${index}:leaf`,
        ptyId: `pty-${index}`,
        terminalView: {
          ptyId: `pty-${index}`,
          paneKey: `tab-${index}:leaf`,
          worktreeId: item.id,
          executionHostId: 'local'
        },
        agentType: 'codex',
        bucket: 'working',
        dotState: 'working',
        task: '',
        repoId: 'repo',
        worktreeId: item.id,
        tabId: `tab-${index}`,
        leafId: 'leaf',
        repoName: 'Repo',
        worktreeName: item.id,
        workspaceKind: 'worktree',
        executionHostId: 'local',
        startedAt: 1,
        finishedAt: null,
        stateChangedAt: 1,
        unseen: false
      }))
    }
    let notifyIntersection: ((entries: IntersectionObserverEntry[]) => void) | undefined
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {
          notifyIntersection = (entries) => this.callback(entries, this)
        }
        observe = (target: Element): void => {
          const key = target.getAttribute('data-lane-workspace-key') ?? ''
          const isIntersecting = key.endsWith('child-0') || key.endsWith('child-1')
          this.callback([{ isIntersecting, target } as IntersectionObserverEntry], this)
        }
        disconnect = (): void => undefined
        unobserve = (): void => undefined
        takeRecords = (): IntersectionObserverEntry[] => []
        root = null
        rootMargin = ''
        scrollMargin = ''
        thresholds = [0]
      }
    )

    render(
      <LaneDashboard parentWorkspaceKey={worktreeWorkspaceKey(parent.id)} onClose={() => {}} />
    )

    expect(await screen.findAllByTestId('lane-terminal')).toHaveLength(2)
    expect(mocks.requestMount).toHaveBeenCalledTimes(2)

    await act(async () => {
      notifyIntersection?.([
        {
          isIntersecting: false,
          target: document.querySelector('[data-lane-workspace-key="worktree:child-0"]')!
        } as IntersectionObserverEntry,
        {
          isIntersecting: true,
          target: document.querySelector('[data-lane-workspace-key="worktree:child-2"]')!
        } as IntersectionObserverEntry
      ])
    })
    expect(screen.getAllByTestId('lane-terminal').map((terminal) => terminal.textContent)).toEqual([
      'pty-1',
      'pty-2'
    ])
    expect(mocks.requestMount).toHaveBeenLastCalledWith({
      worktreeId: 'child-2',
      tabIds: ['tab-2']
    })
  })

  it('keeps lineage errors dismissible', () => {
    const onClose = vi.fn()
    mocks.state = {
      ...mocks.state,
      worktreesByRepo: {
        repo: [parent, { ...child('first'), hostId: 'ssh:other' }, child('second')]
      }
    }

    render(<LaneDashboard parentWorkspaceKey={worktreeWorkspaceKey(parent.id)} onClose={onClose} />)

    expect(screen.getByText(/Lane Dashboard unavailable/)).toBeTruthy()
    expect(screen.getByRole('tooltip', { name: 'Close Lane Dashboard' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close Lane Dashboard' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
