import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repo-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../../../../shared/workspace-scope'
import { deriveLaneDashboardDescendants } from './lane-dashboard-model'

const repo = { id: 'repo', executionHostId: 'local' } as Repo
function worktree(id: string, instanceId: string, hostId = 'local'): Worktree {
  return { id, instanceId, repoId: 'repo', hostId, displayName: id } as Worktree
}
function lineage(child: Worktree, parent: Worktree): WorktreeLineage {
  return {
    worktreeId: child.id,
    worktreeInstanceId: child.instanceId!,
    parentWorktreeId: parent.id,
    parentWorktreeInstanceId: parent.instanceId!,
    origin: 'orchestration',
    capture: { source: 'orchestration-context', confidence: 'explicit' },
    createdAt: 1
  }
}

describe('deriveLaneDashboardDescendants', () => {
  it('returns same-host transitive children in lineage order', () => {
    const parent = worktree('parent', 'p')
    const child = worktree('child', 'c')
    const grandchild = worktree('grandchild', 'g')
    const result = deriveLaneDashboardDescendants({
      parentWorkspaceKey: worktreeWorkspaceKey(parent.id),
      repos: [repo],
      worktrees: [parent, child, grandchild],
      folderWorkspaces: [],
      worktreeLineageById: {
        [child.id]: lineage(child, parent),
        [grandchild.id]: lineage(grandchild, child)
      },
      workspaceLineageByChildKey: {}
    })
    expect(result).toMatchObject({ ok: true })
    if (result.ok) {
      expect(result.descendants.map((item) => item.worktreeId)).toEqual(['child', 'grandchild'])
    }
  })

  it('fails closed for stale instances, cross-host descendants, and cycles', () => {
    const parent = worktree('parent', 'p')
    const child = worktree('child', 'c')
    const stale = { ...lineage(child, parent), worktreeInstanceId: 'old' }
    const base = {
      parentWorkspaceKey: worktreeWorkspaceKey(parent.id),
      repos: [repo],
      folderWorkspaces: [],
      workspaceLineageByChildKey: {}
    }
    expect(
      deriveLaneDashboardDescendants({
        ...base,
        worktrees: [parent, child],
        worktreeLineageById: { child: stale }
      })
    ).toEqual({ ok: true, descendants: [] })
    expect(
      deriveLaneDashboardDescendants({
        ...base,
        worktrees: [parent, { ...child, hostId: 'ssh:other' }],
        worktreeLineageById: { child: lineage({ ...child, hostId: 'ssh:other' }, parent) }
      })
    ).toEqual({ ok: false, reason: 'stale-lineage' })
    expect(
      deriveLaneDashboardDescendants({
        ...base,
        worktrees: [parent, child],
        worktreeLineageById: { parent: lineage(parent, child), child: lineage(child, parent) }
      })
    ).toEqual({ ok: false, reason: 'cycle' })
  })

  it('returns a worktree child for a folder parent', () => {
    const child = worktree('child', 'c')
    const folder = {
      id: 'parent-folder',
      name: 'Parent folder',
      executionHostId: 'local'
    } as FolderWorkspace
    const result = deriveLaneDashboardDescendants({
      parentWorkspaceKey: folderWorkspaceKey(folder.id),
      repos: [repo],
      worktrees: [child],
      folderWorkspaces: [folder],
      worktreeLineageById: {},
      workspaceLineageByChildKey: {
        [worktreeWorkspaceKey(child.id)]: {
          childWorkspaceKey: worktreeWorkspaceKey(child.id),
          childInstanceId: child.instanceId,
          parentWorkspaceKey: folderWorkspaceKey(folder.id),
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })
    expect(result).toMatchObject({ ok: true })
    if (result.ok) {
      expect(result.descendants.map((item) => item.workspaceKey)).toEqual([
        worktreeWorkspaceKey(child.id)
      ])
    }
  })
})
