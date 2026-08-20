/**
 * Calls back whenever the window's device pixel ratio changes — which is what a
 * UI zoom step does. Zoom rescales the terminal's cell metrics without changing
 * the lane card (its width is capped, so no ResizeObserver fires), leaving the
 * grid claimed for the previous zoom and the frame rendering wider than the
 * card it sits in. `matchMedia` is the only change event a renderer gets for
 * this, and each query only reports leaving its own ratio, so it re-arms.
 */
export function watchDevicePixelRatio(onChange: () => void): () => void {
  if (typeof matchMedia !== 'function') {
    return () => {}
  }
  let query: MediaQueryList | null = null
  let stopped = false
  const handle = (): void => {
    if (stopped) {
      return
    }
    arm()
    onChange()
  }
  function arm(): void {
    query?.removeEventListener('change', handle)
    query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', handle)
  }
  arm()
  return () => {
    stopped = true
    query?.removeEventListener('change', handle)
    query = null
  }
}
