import type { ExecutionHostId } from '../../../../shared/execution-host'
import { getWorktreeExecutionHostId } from '../../../../shared/execution-host'
import type { FolderWorkspace, WorkspaceKey } from '../../../../shared/folder-workspace-types'
import type { Repo } from '../../../../shared/repo-types'
import type { WorkspaceLineage, WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace-scope'

export type LaneDashboardWorkspace = {
  workspaceKey: WorkspaceKey
  worktreeId: string
  name: string
  executionHostId: ExecutionHostId
}

export type LaneDashboardLineageResult =
  | { ok: true; descendants: LaneDashboardWorkspace[] }
  | { ok: false; reason: 'missing-parent' | 'host-ambiguous' | 'stale-lineage' | 'cycle' }

type LaneDashboardLineageError = Extract<LaneDashboardLineageResult, { ok: false }>['reason']

type Args = {
  parentWorkspaceKey: WorkspaceKey
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  folderWorkspaces: readonly FolderWorkspace[]
  worktreeLineageById: Readonly<Record<string, WorktreeLineage>>
  workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage>>
}

function collectWorkspaceNodes(args: Args): Map<WorkspaceKey, LaneDashboardWorkspace> | null {
  const repoById = new Map(args.repos.map((repo) => [repo.id, repo]))
  const nodes = new Map<WorkspaceKey, LaneDashboardWorkspace>()
  for (const worktree of args.worktrees) {
    const repo = repoById.get(worktree.repoId)
    if (!repo) {
      continue
    }
    const workspaceKey = worktreeWorkspaceKey(worktree.id)
    const next = {
      workspaceKey,
      worktreeId: worktree.id,
      name: worktree.displayName,
      executionHostId: getWorktreeExecutionHostId(worktree, repo)
    }
    const previous = nodes.get(workspaceKey)
    if (previous && previous.executionHostId !== next.executionHostId) {
      return null
    }
    nodes.set(workspaceKey, next)
  }
  for (const folder of args.folderWorkspaces) {
    const workspaceKey = folderWorkspaceKey(folder.id)
    const executionHostId = folder.executionHostId ?? 'local'
    const previous = nodes.get(workspaceKey)
    if (previous && previous.executionHostId !== executionHostId) {
      return null
    }
    nodes.set(workspaceKey, {
      workspaceKey,
      worktreeId: workspaceKey,
      name: folder.name,
      executionHostId
    })
  }
  return nodes
}

function buildValidatedParentByChild(args: Args, nodes: Map<WorkspaceKey, LaneDashboardWorkspace>) {
  const parentByChild = new Map<WorkspaceKey, WorkspaceKey>()
  const worktreeById = new Map(args.worktrees.map((worktree) => [worktree.id, worktree]))
  for (const lineage of Object.values(args.workspaceLineageByChildKey)) {
    const child = nodes.get(lineage.childWorkspaceKey)
    const parent = nodes.get(lineage.parentWorkspaceKey)
    if (!child || !parent) {
      continue
    }
    const childScope = parseWorkspaceKey(lineage.childWorkspaceKey)
    const parentScope = parseWorkspaceKey(lineage.parentWorkspaceKey)
    if (
      (childScope?.type === 'worktree' &&
        lineage.childInstanceId != null &&
        worktreeById.get(childScope.worktreeId)?.instanceId !== lineage.childInstanceId) ||
      (parentScope?.type === 'worktree' &&
        lineage.parentInstanceId != null &&
        worktreeById.get(parentScope.worktreeId)?.instanceId !== lineage.parentInstanceId)
    ) {
      continue
    }
    parentByChild.set(lineage.childWorkspaceKey, lineage.parentWorkspaceKey)
  }
  for (const lineage of Object.values(args.worktreeLineageById)) {
    const child = worktreeById.get(lineage.worktreeId)
    const parent = worktreeById.get(lineage.parentWorktreeId)
    if (
      !child ||
      !parent ||
      child.instanceId !== lineage.worktreeInstanceId ||
      parent.instanceId !== lineage.parentWorktreeInstanceId
    ) {
      continue
    }
    const childKey = worktreeWorkspaceKey(child.id)
    if (!parentByChild.has(childKey)) {
      parentByChild.set(childKey, worktreeWorkspaceKey(parent.id))
    }
  }
  return parentByChild
}

export function deriveLaneDashboardDescendants(args: Args): LaneDashboardLineageResult {
  const nodes = collectWorkspaceNodes(args)
  if (!nodes) {
    return { ok: false, reason: 'host-ambiguous' }
  }
  const parent = nodes.get(args.parentWorkspaceKey)
  if (!parent) {
    return { ok: false, reason: 'missing-parent' }
  }
  const parentByChild = buildValidatedParentByChild(args, nodes)
  const childrenByParent = new Map<WorkspaceKey, WorkspaceKey[]>()
  for (const [childKey, parentKey] of parentByChild) {
    const children = childrenByParent.get(parentKey) ?? []
    children.push(childKey)
    childrenByParent.set(parentKey, children)
  }
  const descendants: LaneDashboardWorkspace[] = []
  const visiting = new Set<WorkspaceKey>()
  const visited = new Set<WorkspaceKey>()
  let invalidReason: LaneDashboardLineageError | undefined
  const visit = (key: WorkspaceKey): void => {
    if (visiting.has(key)) {
      invalidReason = 'cycle'
      return
    }
    if (visited.has(key) || invalidReason) {
      return
    }
    visiting.add(key)
    for (const childKey of childrenByParent.get(key) ?? []) {
      const child = nodes.get(childKey)
      if (!child || child.executionHostId !== parent.executionHostId) {
        invalidReason = 'stale-lineage'
        continue
      }
      descendants.push(child)
      visit(childKey)
    }
    visiting.delete(key)
    visited.add(key)
  }
  visit(args.parentWorkspaceKey)
  return invalidReason ? { ok: false, reason: invalidReason } : { ok: true, descendants }
}
