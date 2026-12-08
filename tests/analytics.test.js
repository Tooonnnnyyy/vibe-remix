import { describe, expect, it } from 'vitest'
import { describeClick, firstTouch, initAnalytics, readUtm } from '../src/analytics.js'

// The smallest stand-in for an element that describeClick needs.
const el = (dataset, inside = []) => ({ dataset, closest: (sel) => (sel.startsWith('[data-') ? el(dataset, inside) : inside.includes(sel) ? {} : null) })

function fakeWindow({ href = 'https://example.test/', referrer = '', nav = {} } = {}) {
  const store = new Map()
  const listeners = []
  const scripts = []
  return {
    scripts,
    listeners,
    store,
    location: new URL(href),
    navigator: nav,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    document: { referrer, createElement: () => ({}), head: { append: (s) => scripts.push(s) }, addEventListener: (type, fn) => listeners.push(fn) }
  }
}
const calls = (win) => win.dataLayer.map((args) => Array.from(args))

describe('where a visit came from', () => {
  it('reads the five UTM tags and ignores everything else', () => {
    expect(readUtm('https://x.test/?utm_source=xhs&utm_medium=social&utm_campaign=launch&utm_content=video1&utm_term=remix&id=7')).toEqual({ utm_source: 'xhs', utm_medium: 'social', utm_campaign: 'launch', utm_content: 'video1', utm_term: 'remix' })
    expect(readUtm('https://x.test/')).toEqual({})
    expect(readUtm('not a url')).toEqual({})
  })

  it('prefers UTM tags, then the referring site, then direct — and keeps the first answer', () => {
    expect(firstTouch({ url: 'https://x.test/?utm_source=wechat&utm_medium=social&utm_campaign=beta' })).toEqual({ source: 'wechat', medium: 'social', campaign: 'beta' })
    expect(firstTouch({ url: 'https://x.test/', referrer: 'https://www.google.com/search?q=1' })).toEqual({ source: 'www.google.com', medium: 'referral', campaign: '(not set)' })
    expect(firstTouch({ url: 'https://x.test/' })).toEqual({ source: '(direct)', medium: '(none)', campaign: '(not set)' })
    const stored = { source: 'xhs', medium: 'social', campaign: 'launch' }
    expect(firstTouch({ url: 'https://x.test/?utm_source=other', stored })).toBe(stored)
  })
})

describe('which clicks are counted', () => {
  it('names presets, toolbar actions, panels and console or songs actions', () => {
    expect(describeClick(el({ preset: 'lofi-study' }))).toEqual({ name: 'preset_run', params: { preset_id: 'lofi-study' } })
    expect(describeClick(el({ bar: 'wav' }))).toEqual({ name: 'toolbar_action', params: { action: 'wav' } })
    expect(describeClick(el({ panel: 'console' }))).toEqual({ name: 'panel_open', params: { panel: 'console' } })
    expect(describeClick(el({ act: 'call' }, ['#st-console']))).toEqual({ name: 'console_action', params: { action: 'call' } })
    expect(describeClick(el({ act: 'export' }, ['#view-songs']))).toEqual({ name: 'songs_action', params: { action: 'export' } })
  })

  it('leaves out noise, and never carries the words of a suggestion', () => {
    expect(describeClick(el({ bar: 'zoom-in' }))).toBeNull()
    expect(describeClick(el({ act: 'cancel' }))).toBeNull()
    expect(describeClick({ closest: () => null })).toBeNull()
    expect(describeClick(el({ option: 'make my secret song slower' }))).toEqual({ name: 'assistant_option', params: {} })
  })
})

describe('switching measurement on', () => {
  it('stays off without a measurement id, loading nothing', () => {
    const win = fakeWindow()
    expect(initAnalytics({ id: undefined, win, dev: false })).toBe(false)
    expect(initAnalytics({ id: 'UA-123', win, dev: false })).toBe(false)
    expect(win.scripts).toEqual([])
    expect(win.listeners).toEqual([])
  })

  it('stays off for browsers that ask not to be tracked', () => {
    for (const nav of [{ globalPrivacyControl: true }, { doNotTrack: '1' }]) {
      const win = fakeWindow({ nav })
      expect(initAnalytics({ id: 'G-ABC1234', win, dev: false })).toBe(false)
      expect(win.scripts).toEqual([])
    }
  })

  it('loads the tag, turns automatic page views off, and attaches the first touch', () => {
    const win = fakeWindow({ href: 'https://x.test/?utm_source=xhs&utm_medium=social&utm_campaign=launch' })
    expect(initAnalytics({ id: 'G-ABC1234', win, dev: false })).toBe(true)
    expect(win.scripts[0].src).toBe('https://www.googletagmanager.com/gtag/js?id=G-ABC1234')
    const sentNow = calls(win)
    expect(sentNow[0][0]).toBe('js')
    expect(sentNow[1]).toEqual(['config', 'G-ABC1234', { send_page_view: false }])
    expect(sentNow[2]).toEqual(['set', 'user_properties', { first_source: 'xhs', first_medium: 'social', first_campaign: 'launch' }])
    expect(JSON.parse(win.store.get('vibe-remix:first-touch')).campaign).toBe('launch')
    // a counted click becomes an event
    win.listeners[0]({ target: el({ preset: 'jam-loop' }) })
    expect(calls(win).at(-1)).toEqual(['event', 'preset_run', { preset_id: 'jam-loop' }])
  })
})
