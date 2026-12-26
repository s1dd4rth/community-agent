// New-build reload. `currentBuild` is the build this page's JavaScript came from,
// `seenBuild` the `x-build` of an API reply. Different means the server has been
// redeployed since this page loaded, so reload once to pick up the new code.
//
// Once per build, and a reload loop cannot happen: the build we reload INTO is
// written to storage first, so a second look at the same build says 'ok'. A
// 'dev' or missing id (no build to compare) never reloads. Queued scans live in
// localStorage, so a reload loses nothing.

/** @returns {'reload'|'ok'} */
export function buildCheck(currentBuild, seenBuild, storage) {
  const none = (b) => !b || b === 'dev'
  if (none(currentBuild) || none(seenBuild) || currentBuild === seenBuild) return 'ok'
  const key = `ca_reloaded_${seenBuild}`
  try {
    if (storage?.getItem(key)) return 'ok'
    storage?.setItem(key, '1')
  } catch {
    // Storage blocked: no way to guard a loop, so do not reload at all.
    return 'ok'
  }
  return 'reload'
}

/**
 * Wraps window.fetch so every API reply's `x-build` is checked. The page's own
 * build is in <meta name="x-build"> (put there by the server when it serves the shell).
 */
export function watchBuild(win = window) {
  const current = win.document?.querySelector('meta[name="x-build"]')?.content || null
  if (!current) return
  const original = win.fetch.bind(win)
  win.fetch = async (...args) => {
    const res = await original(...args)
    try {
      if (buildCheck(current, res.headers.get('x-build'), win.sessionStorage) === 'reload') win.location.reload()
    } catch { /* never let a version check break a request */ }
    return res
  }
}
