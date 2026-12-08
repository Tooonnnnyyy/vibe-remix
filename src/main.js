// Entry point. Two views share one audio engine:
//   studio    — code-modelled instruments, a playable keyboard and a timeline
//   songs     — a library of reference songs, filled from screenshots or search
//   live code — the Strudel pattern editor
// Strudel keeps running when you switch, so you can play the keyboard over a
// live-coded pattern.

import { startStrudel, getAudioContext, strudelBridge, patternToNotes } from './strudel.js'
import { initCodeMode } from './code-mode.js'
import { initStudio } from './studio/studio.js'
import { initLibrary } from './library/library.js'
import { initDj } from './dj/dj.js'
import { initPhoneReceiver } from './phone/receive.js'
import { initAnalytics, sent, trackView } from './analytics.js'

const MODE_KEY = 'vibe-remix:mode'
const TAGLINES = {
  studio: 'play instruments, record takes, arrange them on a timeline',
  dj: 'mix your recordings on two decks — sync and transitions are one button',
  songs: 'collect the songs you hear — from a screenshot or a search',
  code: 'live-code the vibe with Strudel'
}

initAnalytics()
startStrudel()

const views = {
  studio: document.getElementById('view-studio'),
  dj: document.getElementById('view-dj'),
  songs: document.getElementById('view-songs'),
  code: document.getElementById('view-code')
}

initCodeMode(views.code)
const studio = initStudio(views.studio, { getAudioContext, strudelBridge, patternToNotes })
const library = initLibrary(views.songs, {
  isActive: () => !views.songs.hidden,
  // "Arrange" on a saved song: open the studio's arranger at that song's tempo.
  // "→ track": load the song's preview onto a studio track.
  onAddToTrack(song) {
    setMode('studio')
    return studio.addSongPreview(song)
  },
  onArrange(preset) {
    setMode('studio')
    studio.arrangeLike(preset)
  }
})
const dj = initDj(views.dj, {
  ctx: getAudioContext(),
  out: studio.engine.master, // through the same limiter and meter as the studio
  isActive: () => !views.dj.hidden,
  // Every recording in the project that has finished loading.
  getAssets: () => Object.entries(studio.store.project.audio).filter(([id]) => studio.audio.has(id)).map(([id, a]) => ({ id, ...a })),
  getBuffer: (id) => studio.audio.get(id)
})
// Takes recorded on a paired phone arrive on a new track at the playhead.
const phone = initPhoneReceiver(document.getElementById('st-phone'), {
  toast: studio.toast,
  // True only if the take really became a track.
  async importTake(file) {
    const before = studio.store.project.tracks.length
    await studio.importAudio([file], { at: studio.currentBeat() })
    return studio.store.project.tracks.length > before
  }
})
views.studio.addEventListener('open-phone', () => phone.open())
if (import.meta.env.DEV) Object.assign(window, { studio, library, dj, phone, analyticsSent: sent })

let shown = null
function setMode(mode) {
  if (!views[mode]) mode = 'studio'
  for (const [name, view] of Object.entries(views)) view.hidden = name !== mode
  for (const tab of document.querySelectorAll('.tab')) {
    const on = tab.dataset.mode === mode
    tab.classList.toggle('is-on', on)
    tab.setAttribute('aria-selected', on)
  }
  document.body.dataset.mode = mode
  document.getElementById('tagline').textContent = TAGLINES[mode]
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    /* private mode: just don't remember */
  }
  if (location.hash.slice(1) !== mode) history.replaceState(null, '', `#${mode}`)
  if (mode !== 'studio') studio.actions.releaseAll()
  if (mode !== 'songs') library.stop()
  if (mode === 'dj') dj.refresh()
  if (mode !== shown) trackView((shown = mode))
}

document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => setMode(tab.dataset.mode)))
window.addEventListener('hashchange', () => setMode(location.hash.slice(1)))

let remembered = null
try {
  remembered = localStorage.getItem(MODE_KEY)
} catch {
  /* ignore */
}
setMode(location.hash.slice(1) || remembered || 'studio')
