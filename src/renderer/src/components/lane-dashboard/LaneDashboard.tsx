import { useEffect, useMemo, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  Plus,
  RefreshCw,
  SquareArrowOutUpRight,
  X
} from 'lucide-react'
import type { DashboardCard } from '../../../../shared/dashboard-snapshot'
import type { WorkspaceKey } from '../../../../shared/folder-workspace-types'
import { worktreeWorkspaceKey } from '../../../../shared/workspace-scope'
import { AgentStateDot, agentStateLabel } from '@/components/AgentStateDot'
import { AgentTerminalPreview } from '@/components/dashboard-popout/AgentTerminalPreview'
import { useLiveDashboardSnapshot } from '@/components/dashboard/useLiveDashboardSnapshot'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/background-terminal-worktree-mount'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { useAppStore } from '@/store'
import { deriveLaneDashboardDescendants } from './lane-dashboard-model'
import { useLanePreviewWindow } from './use-lane-preview-window'

export function LaneDashboard({
  parentWorkspaceKey,
  onClose
}: {
  parentWorkspaceKey: WorkspaceKey
  onClose: () => void
}): React.JSX.Element {
  const snapshot = useLiveDashboardSnapshot()
  const repos = useAppStore((state) => state.repos)
  const worktreesByRepo = useAppStore((state) => state.worktreesByRepo)
  const folderWorkspaces = useAppStore((state) => state.folderWorkspaces)
  const worktreeLineageById = useAppStore((state) => state.worktreeLineageById)
  const workspaceLineageByChildKey = useAppStore((state) => state.workspaceLineageByChildKey)
  const savedOrders = useAppStore((state) => state.laneDashboardChildOrderByWorkspaceKey)
  const setOrder = useAppStore((state) => state.setLaneDashboardChildOrder)
  const [cardIndexByChild, setCardIndexByChild] = useState<Record<string, number>>({})
  const lineage = useMemo(
    () =>
      deriveLaneDashboardDescendants({
        parentWorkspaceKey,
        repos,
        worktrees: Object.values(worktreesByRepo).flat(),
        folderWorkspaces,
        worktreeLineageById,
        workspaceLineageByChildKey
      }),
    [
      folderWorkspaces,
      parentWorkspaceKey,
      repos,
      workspaceLineageByChildKey,
      worktreeLineageById,
      worktreesByRepo
    ]
  )
  const descendants = lineage.ok ? lineage.descendants : []
  const childByKey = new Map(descendants.map((child) => [child.workspaceKey, child]))
  const hasSavedOrder = Object.hasOwn(savedOrders, parentWorkspaceKey)
  const visibleKeys = (
    hasSavedOrder
      ? (savedOrders[parentWorkspaceKey] ?? [])
      : descendants.map((child) => child.workspaceKey)
  ).filter((key) => childByKey.has(key))
  const hidden = descendants.filter((child) => !visibleKeys.includes(child.workspaceKey))
  const { scrollerRef, activePreviewKeys } = useLanePreviewWindow(visibleKeys)
  const persist = (keys: WorkspaceKey[]): void => setOrder(parentWorkspaceKey, keys)
  const attachableCardsByLaneKey = useMemo(() => {
    const byLaneKey = new Map<WorkspaceKey, DashboardCard[]>()
    for (const card of snapshot.cards) {
      if (!card.ptyId || !card.terminalView) {
        continue
      }
      const laneKey = (
        card.workspaceKind === 'folder' ? card.worktreeId : worktreeWorkspaceKey(card.worktreeId)
      ) as WorkspaceKey
      const cards = byLaneKey.get(laneKey)
      if (cards) {
        cards.push(card)
      } else {
        byLaneKey.set(laneKey, [card])
      }
    }
    return byLaneKey
  }, [snapshot.cards])
  const selectedCardIndex = (key: WorkspaceKey): number =>
    Math.min(
      cardIndexByChild[key] ?? 0,
      Math.max(0, (attachableCardsByLaneKey.get(key)?.length ?? 0) - 1)
    )
  // Why: main can only issue a view reference for a pane the renderer publishes
  // as a live leaf, and a lane the user never opened this session has no mounted
  // pane — the preview would sit on "this agent's pane has closed" forever.
  const mountKey = visibleKeys
    .filter((key) => activePreviewKeys.has(key))
    .map((key) => {
      const card = attachableCardsByLaneKey.get(key)?.[selectedCardIndex(key)]
      return card ? `${card.worktreeId}\u0000${card.tabId}` : ''
    })
    .filter(Boolean)
    .join('|')
  useEffect(() => {
    for (const target of mountKey ? mountKey.split('|') : []) {
      const [worktreeId, tabId] = target.split('\u0000')
      requestBackgroundTerminalWorktreeMount({ worktreeId, tabIds: [tabId] })
    }
  }, [mountKey])

  if (!lineage.ok) {
    return (
      <section
        className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background"
        aria-label="Lane Dashboard"
      >
        <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
          <LayoutDashboard className="size-4" />
          <h2 className="text-sm font-semibold">Lane Dashboard</h2>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="ml-auto"
                onClick={onClose}
                aria-label="Close Lane Dashboard"
              >
                <X className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              Close Lane Dashboard
            </TooltipContent>
          </Tooltip>
        </header>
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          Lane Dashboard unavailable: {lineage.reason}.
        </div>
      </section>
    )
  }

  return (
    <section
      className="absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col bg-background"
      aria-label="Lane Dashboard"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <LayoutDashboard className="size-4" />
        <h2 className="text-sm font-semibold">Lane Dashboard</h2>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="ml-auto"
              disabled={hidden.length === 0}
            >
              <Plus className="size-3" /> Add lane
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {hidden.map((child) => (
              <DropdownMenuItem
                key={child.workspaceKey}
                onSelect={() => persist([...visibleKeys, child.workspaceKey])}
              >
                {child.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={onClose}
              aria-label="Close Lane Dashboard"
            >
              <X className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            Close Lane Dashboard
          </TooltipContent>
        </Tooltip>
      </header>
      <div
        ref={scrollerRef}
        className="scrollbar-sleek flex min-h-0 flex-1 snap-x gap-3 overflow-x-auto overflow-y-hidden p-3"
        data-testid="lane-dashboard-scroller"
      >
        {visibleKeys.map((key, index) => {
          const child = childByKey.get(key)!
          const cards = attachableCardsByLaneKey.get(key) ?? []
          const selectedIndex = selectedCardIndex(key)
          const card = cards[selectedIndex]
          return (
            <article
              key={key}
              className="flex min-h-0 w-[min(90vw,960px)] min-w-[640px] shrink-0 snap-start flex-col overflow-hidden rounded-lg border border-border bg-card"
              data-lane-workspace-key={key}
            >
              <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-2.5">
                {card ? <AgentStateDot state={card.dotState} /> : <AgentStateDot state="idle" />}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold">{child.name}</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {card ? agentStateLabel(card.dotState) : 'No live agent terminal'}
                  </div>
                </div>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={cards.length < 2}
                      onClick={() =>
                        setCardIndexByChild((current) => ({
                          ...current,
                          [key]: (selectedIndex + 1) % cards.length
                        }))
                      }
                      aria-label={`Rebind ${child.name} terminal`}
                    >
                      <RefreshCw className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    Rebind terminal
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === 0}
                      onClick={() => {
                        const next = [...visibleKeys]
                        ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
                        persist(next)
                      }}
                      aria-label={`Move ${child.name} left`}
                    >
                      <ChevronLeft className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    Move lane left
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={index === visibleKeys.length - 1}
                      onClick={() => {
                        const next = [...visibleKeys]
                        ;[next[index], next[index + 1]] = [next[index + 1], next[index]]
                        persist(next)
                      }}
                      aria-label={`Move ${child.name} right`}
                    >
                      <ChevronRight className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    Move lane right
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() =>
                        activateAndRevealWorkspace(child.workspaceKey, {
                          executionHostId: child.executionHostId
                        })
                      }
                      aria-label={`Open ${child.name}`}
                    >
                      <SquareArrowOutUpRight className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    Open workspace
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => persist(visibleKeys.filter((candidate) => candidate !== key))}
                      aria-label={`Remove ${child.name} from dashboard`}
                    >
                      <X className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    Remove lane
                  </TooltipContent>
                </Tooltip>
              </div>
              {card?.ptyId && card.terminalView && activePreviewKeys.has(key) ? (
                <AgentTerminalPreview
                  ptyId={card.ptyId}
                  terminalInput={card.terminalInput ?? null}
                  terminalView={card.terminalView}
                  passive
                  className="h-auto min-h-0 flex-1"
                />
              ) : card?.ptyId && card.terminalView ? (
                <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                  Terminal preview loads when this lane is nearby.
                </div>
              ) : (
                <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                  The child has no attachable live agent terminal.
                </div>
              )}
            </article>
          )
        })}
        {visibleKeys.length === 0 ? (
          <div className="m-auto text-sm text-muted-foreground">
            Add a descendant lane to begin.
          </div>
        ) : null}
      </div>
    </section>
  )
}
