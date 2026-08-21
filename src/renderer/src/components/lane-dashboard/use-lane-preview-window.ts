import { useEffect, useRef, useState } from 'react'
import type { WorkspaceKey } from '../../../../shared/folder-workspace-types'

const INITIAL_PREVIEW_COUNT = 2
const PREVIEW_PREFETCH_MARGIN_PX = 960

export function useLanePreviewWindow(keys: WorkspaceKey[]): {
  scrollerRef: React.RefObject<HTMLDivElement | null>
  activePreviewKeys: ReadonlySet<WorkspaceKey>
} {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [activePreviewKeys, setActivePreviewKeys] = useState<Set<WorkspaceKey>>(
    () => new Set(keys.slice(0, INITIAL_PREVIEW_COUNT))
  )
  const keySignature = JSON.stringify(keys)

  useEffect(() => {
    const orderedKeys = JSON.parse(keySignature) as WorkspaceKey[]
    const currentKeys = new Set(orderedKeys)
    const scroller = scrollerRef.current
    if (!scroller || typeof IntersectionObserver === 'undefined') {
      setActivePreviewKeys(currentKeys)
      return
    }

    setActivePreviewKeys((current) => {
      const next = new Set([...current].filter((key) => currentKeys.has(key)))
      for (const key of orderedKeys.slice(0, INITIAL_PREVIEW_COUNT)) {
        next.add(key)
      }
      return next
    })

    // Keep one max-width lane warm on either side so snap scrolling does not flash an empty preview.
    const observer = new IntersectionObserver(
      (entries) => {
        setActivePreviewKeys((current) => {
          const next = new Set(current)
          for (const entry of entries) {
            const key = entry.target.getAttribute('data-lane-workspace-key') as WorkspaceKey | null
            if (!key || !currentKeys.has(key)) {
              continue
            }
            if (entry.isIntersecting) {
              next.add(key)
            } else {
              next.delete(key)
            }
          }
          return next
        })
      },
      { root: scroller, rootMargin: `0px ${PREVIEW_PREFETCH_MARGIN_PX}px` }
    )
    for (const lane of scroller.querySelectorAll('[data-lane-workspace-key]')) {
      observer.observe(lane)
    }
    return () => observer.disconnect()
  }, [keySignature])

  return { scrollerRef, activePreviewKeys }
}
