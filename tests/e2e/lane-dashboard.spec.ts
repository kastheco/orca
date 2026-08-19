import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActiveTerminalManager, waitForPaneIdentitySnapshot } from './helpers/terminal'

async function captureEvidence(page: Page, name: string): Promise<void> {
  if (process.env.ORCA_CAPTURE_EVIDENCE !== '1') {
    return
  }
  const outputDir = resolve(process.cwd(), 'pr-evidence')
  mkdirSync(outputDir, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { visualViewport } = await cdp.send('Page.getLayoutMetrics')
    const screenshot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
      clip: {
        x: visualViewport?.pageX ?? 0,
        y: visualViewport?.pageY ?? 0,
        width: visualViewport.clientWidth,
        height: visualViewport.clientHeight,
        scale: 1
      }
    })
    writeFileSync(resolve(outputDir, name), Buffer.from(screenshot.data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

test.describe('Lane Dashboard', () => {
  test.setTimeout(90_000)

  async function assertLaneDashboardScenario(
    orcaPage: Page,
    electronApp: ElectronApplication,
    capture = false
  ): Promise<void> {
    await waitForSessionReady(orcaPage)
    await waitForActiveWorktree(orcaPage)
    await orcaPage.setViewportSize({ width: 900, height: 720 })

    const { parentId, childIds } = await orcaPage.evaluate(async () => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is unavailable')
      }
      const state = store.getState()
      let worktrees = Object.values(state.worktreesByRepo)
        .flat()
        .filter((worktree) => !worktree.isArchived)
      if (worktrees.length < 3) {
        const repoId = worktrees[0]?.repoId ?? state.repos[0]?.id
        if (!repoId) {
          throw new Error('Lane Dashboard needs a seeded repo')
        }
        await state.createWorktree(repoId, `lane-dashboard-child-${Date.now()}`)
        worktrees = Object.values(store.getState().worktreesByRepo)
          .flat()
          .filter((worktree) => !worktree.isArchived)
      }
      if (worktrees.length < 3) {
        throw new Error('Lane Dashboard needs three seeded worktrees')
      }
      const [parent, ...children] = worktrees.slice(0, 3)
      state.setShowSleepingWorkspaces(true)
      state.setHideDefaultBranchWorkspace(false)
      state.setFilterRepoIds([])
      state.updateSettings({ experimentalAgentDashboardShowIdle: true })
      store.setState((current) => ({
        worktreesByRepo: Object.fromEntries(
          Object.entries(current.worktreesByRepo).map(([repoId, entries]) => [
            repoId,
            entries.map((entry) =>
              entry.id === parent.id
                ? { ...entry, displayName: 'E2E parent' }
                : children.some((child) => child.id === entry.id)
                  ? { ...entry, displayName: `E2E ${entry.id}` }
                  : entry
            )
          ])
        )
      }))
      return { parentId: parent.id, childIds: children.map((child) => child.id) }
    })

    for (const childId of childIds) {
      const tabId = await orcaPage.evaluate((id) => {
        const state = window.__store!.getState()
        const tab =
          state.tabsByWorktree[id]?.[0] ??
          state.createTab(id, undefined, undefined, { activate: false })
        state.setActiveWorktree(id)
        state.setActiveTab(tab.id)
        state.setActiveTabType('terminal')
        return tab.id
      }, childId)
      await waitForActiveTerminalManager(orcaPage, 30_000)
      const pane = await waitForPaneIdentitySnapshot(orcaPage, 1)
      const identity = pane.panes[0]
      if (!identity?.ptyId) {
        throw new Error(`No live PTY for ${childId}`)
      }
      await orcaPage.evaluate(
        ({ childId: worktreeId, tabId: targetTabId, paneKey }) => {
          window
            .__store!.getState()
            .setAgentStatus(
              paneKey,
              { state: 'working', prompt: `Lane ${worktreeId}`, agentType: 'codex' },
              'codex',
              undefined,
              { tabId: targetTabId, worktreeId }
            )
        },
        { childId, tabId, paneKey: `${tabId}:${identity.leafId}` }
      )
    }

    await orcaPage.evaluate((id) => {
      const state = window.__store!.getState()
      const tab =
        state.tabsByWorktree[id]?.[0] ??
        state.createTab(id, undefined, undefined, { activate: false })
      state.setActiveWorktree(id)
      state.setActiveTab(tab.id)
      state.setActiveTabType('terminal')
    }, parentId)
    const seedLaneLineage = async (): Promise<void> => {
      await orcaPage.evaluate(
        async ({ parentId, childIds }) => {
          const state = window.__store!.getState()
          for (const childId of childIds) {
            await state.updateWorktreeLineage(childId, { parentWorktreeId: parentId })
          }
          state.setLaneDashboardChildOrder(
            `worktree:${parentId}`,
            childIds.map((childId) => `worktree:${childId}` as const)
          )
        },
        { parentId, childIds }
      )
    }
    await seedLaneLineage()
    await waitForActiveTerminalManager(orcaPage, 30_000)
    await expect
      .poll(() => orcaPage.evaluate(() => window.__store!.getState().activeWorktreeId))
      .toBe(parentId)
    // Child workspaces remain mounted but hidden; assert the active parent's strip directly.
    const parentStrip = orcaPage.locator(
      `[data-tab-group-strip-id][data-worktree-id="${parentId}"]`
    )
    await expect(parentStrip).toBeVisible()
    const ptysBefore = await orcaPage.evaluate(() =>
      Object.values(window.__store!.getState().ptyIdsByTabId).flat().filter(Boolean).sort()
    )

    const openLaneDashboard = orcaPage.getByRole('button', { name: 'Open Lane Dashboard' })
    await expect(openLaneDashboard).toBeVisible()
    await openLaneDashboard.click({ force: true })
    await expect(orcaPage.getByRole('region', { name: 'Lane Dashboard' })).toBeVisible()
    await expect(orcaPage.locator('[data-lane-workspace-key]')).toHaveCount(2)
    await expect(orcaPage.locator('[data-lane-workspace-key] .xterm')).toHaveCount(2)
    const firstChildLane = orcaPage.locator(`[data-lane-workspace-key="worktree:${childIds[0]}"]`)
    const secondChildLane = orcaPage.locator(`[data-lane-workspace-key="worktree:${childIds[1]}"]`)
    await expect(firstChildLane).toBeVisible()
    await expect(secondChildLane).toBeVisible()
    await expect(orcaPage.locator(`[data-worktree-id="${parentId}"]`).first()).toBeVisible()
    await expect(orcaPage.locator(`[data-worktree-id="${childIds[0]}"]`).first()).toBeVisible()
    await expect(orcaPage.locator(`[data-worktree-id="${childIds[1]}"]`).first()).toBeVisible()
    const overflow = await orcaPage.getByTestId('lane-dashboard-scroller').evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth
    }))
    expect(overflow.scrollWidth).toBeGreaterThan(overflow.clientWidth)
    if (capture) {
      await electronApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 900)
      })
      await orcaPage.setViewportSize({ width: 1600, height: 900 })
      await expect
        .poll(() => orcaPage.evaluate(() => ({ width: innerWidth, height: innerHeight })))
        .toEqual({ width: 1600, height: 900 })
      await orcaPage.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      )
      await expect(orcaPage.locator('[data-lane-workspace-key]')).toHaveCount(2)
      await expect(orcaPage.locator('[data-lane-workspace-key] .xterm')).toHaveCount(2)
      await expect(firstChildLane).toBeVisible()
      await expect(secondChildLane).toBeVisible()
      await expect(firstChildLane.locator('.xterm')).toBeVisible()
      await expect(secondChildLane.locator('.xterm')).toBeVisible()
      await captureEvidence(orcaPage, 'lane-dashboard.png')
      expect(
        await orcaPage.evaluate(() =>
          Object.values(window.__store!.getState().ptyIdsByTabId).flat().filter(Boolean).sort()
        )
      ).toEqual(ptysBefore)
      return
    }
    await firstChildLane.evaluate((lane) =>
      lane.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    )
    await firstChildLane
      .getByRole('button', { name: /^Open / })
      .evaluate((button) => (button as HTMLElement).click())
    await expect
      .poll(() => orcaPage.evaluate(() => window.__store!.getState().activeWorktreeId))
      .toBe(childIds[0])
    expect(
      await orcaPage.evaluate(() =>
        Object.values(window.__store!.getState().ptyIdsByTabId).flat().filter(Boolean).sort()
      )
    ).toEqual(ptysBefore)
  }

  test('renders two live child lanes without respawning and opens a child workspace', async ({
    electronApp,
    orcaPage
  }) => {
    await assertLaneDashboardScenario(orcaPage, electronApp)
  })

  test('captures two live child lanes on the GPU compositor @headful', async ({
    electronApp,
    orcaPage
  }) => {
    await assertLaneDashboardScenario(orcaPage, electronApp, true)
  })
})
