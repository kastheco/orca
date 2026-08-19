import type { StateCreator } from 'zustand'
import type { WorkspaceKey } from '../../../../shared/folder-workspace-types'
import type { AppState } from '../types'

export type LaneDashboardSlice = {
  laneDashboardChildOrderByWorkspaceKey: Record<string, WorkspaceKey[]>
  setLaneDashboardChildOrder: (workspaceKey: WorkspaceKey, childKeys: WorkspaceKey[]) => void
}

export const createLaneDashboardSlice: StateCreator<AppState, [], [], LaneDashboardSlice> = (
  set
) => ({
  laneDashboardChildOrderByWorkspaceKey: {},
  setLaneDashboardChildOrder: (workspaceKey, childKeys) => {
    set((state) => ({
      laneDashboardChildOrderByWorkspaceKey: {
        ...state.laneDashboardChildOrderByWorkspaceKey,
        [workspaceKey]: [...new Set(childKeys)].filter((key) => key !== workspaceKey)
      }
    }))
  }
})
