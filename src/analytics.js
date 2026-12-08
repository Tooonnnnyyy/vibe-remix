// Visit and usage measurement with Google Analytics 4.
//
// Off unless the build has a measurement id (VITE_GA_ID=G-XXXXXXX) and the
// visitor's browser does not ask not to be tracked. What is sent: which tab was
// opened, which buttons were used, and where the visit came from (UTM tags and
// the referring site). Never sent: what is typed or said to the assistant, song
// contents, file names, or anything from imported recordings.

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']
const FIRST_TOUCH_KEY = 'vibe-remix:first-touch'

// Buttons worth counting, by the data attribute that names them. Left out on
// purpose: zoom, undo/redo, rewind and other moves that say nothing about what
// people come here to do.
const TRACKED = {
  bar: new Set(['play', 'rec', 'arrange', 'console', 'audio', 'mic', 'phone', 'pattern', 'clip', 'split', 'save', 'open', 'wav', 'demo', 'new', 'help']),
  act: new Set(['mic', 'call', 'run', 'import', 'export', 'undo-answer', 'clear', 'add', 'add-typed', 'batch', 'arrange', 'to-track', 'tap', 'search'])
}

/** utm_* parameters of a URL as a plain object (empty when there are none). */
export function readUtm(url) {
  const out = {}
  try {
    const params = new URL(url).searchParams
    for (const key of UTM_KEYS) {
      const value = params.get(key)?.trim().slice(0, 100)
      if (value) out[key] = value
    }
  } catch {
    /* not a URL: nothing to read */
  }
  return out
}

/** Where this visitor first came from: the UTM tags if any, else the referring site. */
export function firstTouch({ url, referrer = '', stored = null }) {
  if (stored) return stored
  const utm = readUtm(url)
  let host = ''
  try {
    host = referrer ? new URL(referrer).hostname : ''
  } catch {
    /* odd referrer: treat as none */
  }
  return {
    source: utm.utm_source ?? (host || '(direct)'),
    medium: utm.utm_medium ?? (host ? 'referral' : '(none)'),
    campaign: utm.utm_campaign ?? '(not set)'
  }
}

/** What a click on `target` should be recorded as, or null. Pure, for tests. */
export function describeClick(target) {
  const el = target?.closest?.('[data-preset], [data-option], [data-bar], [data-act], [data-panel]')
  if (!el) return null
  const d = el.dataset
  const area = el.closest('#view-songs') ? 'songs' : el.closest('#st-console') ? 'console' : 'studio'
  if (d.preset) return { name: 'preset_run', params: { preset_id: d.preset } }
  if (d.option !== undefined) return { name: 'assistant_option', params: {} } // the option's text is the person's words: not sent
  if (d.bar && TRACKED.bar.has(d.bar)) return { name: 'toolbar_action', params: { action: d.bar } }
  if (d.act && TRACKED.act.has(d.act)) return { name: `${area}_action`, params: { action: d.act } }
  if (d.panel) return { name: 'panel_open', params: { panel: d.panel } }
  return null
}

const optedOut = (win) => win.navigator?.globalPrivacyControl === true || win.navigator?.doNotTrack === '1'

let send = () => {} // replaced by init() when measurement is on
export const sent = [] // in development: what would have been sent, for checks

/** Record something that happened. Safe to call anywhere; a no-op when measurement is off. */
export function track(name, params = {}) {
  send('event', name, params)
}

/** A tab of the app counts as a page. */
export function trackView(mode, win = window) {
  send('event', 'page_view', { page_title: `vibe.remix — ${mode}`, page_location: `${win.location.origin}${win.location.pathname}${win.location.search}#${mode}` })
}

export function initAnalytics({ id = import.meta.env?.VITE_GA_ID, win = window, dev = import.meta.env?.DEV } = {}) {
  const on = /^G-[A-Z0-9]{4,}$/.test(id ?? '') && !optedOut(win)
  if (on) {
    win.dataLayer = win.dataLayer || []
    // gtag must push the `arguments` object itself, not an array copy.
    win.gtag = function gtag() {
      win.dataLayer.push(arguments)
    }
    send = win.gtag
    const script = win.document.createElement('script')
    script.async = true
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`
    win.document.head.append(script)
    win.gtag('js', new Date())
    // Tabs are views here, so page views are sent by trackView(), not automatically.
    win.gtag('config', id, { send_page_view: false })
  } else if (dev) {
    send = (...args) => sent.push(args)
  } else {
    return false
  }

  // Remember where the visitor first came from, and attach it to them.
  let stored = null
  try {
    stored = JSON.parse(win.localStorage.getItem(FIRST_TOUCH_KEY) ?? 'null')
  } catch {
    /* unreadable: work it out again */
  }
  const touch = firstTouch({ url: win.location.href, referrer: win.document.referrer, stored })
  try {
    if (!stored) win.localStorage.setItem(FIRST_TOUCH_KEY, JSON.stringify(touch))
  } catch {
    /* private mode */
  }
  send('set', 'user_properties', { first_source: touch.source, first_medium: touch.medium, first_campaign: touch.campaign })

  win.document.addEventListener(
    'click',
    (e) => {
      const hit = describeClick(e.target)
      if (hit) track(hit.name, hit.params)
    },
    true
  )
  return on
}
