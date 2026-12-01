// The arrangement view: one lane per track, clips as blocks on a beat ruler.
// Drag a clip to move it (across lanes too), drag its edges to trim, drag in
// the ruler to move the playhead. All edits go through the store, so they are
// undoable and the transport picks them up while playing.

import { clamp, snap, snapCeil, snapFloor } from './music.js'
import { duplicateClip, findClip, projectLength, visibleNotes } from './model.js'
import { FAMILIES, listPatches } from './instruments.js'
import { drag, esc, instrumentOptions, throttleFrame } from './dom.js'

const HEAD_W = 236
const ROW_H = 68

export function createTimeline(root, { store, actions }) {
  root.innerHTML = `
    <div class="tl__scroll">
      <div class="tl__inner">
        <div class="tl__rulerrow">
          <div class="tl__corner"></div>
          <div class="tl__ruler" title="click or drag: move the playhead · shift+drag: set the loop"></div>
        </div>
        <div class="tl__rows"></div>
        <div class="tl__rec" hidden></div>
        <div class="tl__playhead"></div>
      </div>
    </div>`
  const scroll = root.querySelector('.tl__scroll')
  const inner = root.querySelector('.tl__inner')
  const corner = root.querySelector('.tl__corner')
  const ruler = root.querySelector('.tl__ruler')
  const rows = root.querySelector('.tl__rows')
  const playhead = root.querySelector('.tl__playhead')
  const recGhost = root.querySelector('.tl__rec')

  const ppb = () => store.view.ppb
  const beatAtX = (clientX) => (clientX - ruler.getBoundingClientRect().left) / ppb()

  function totalBeats() {
    const { project } = store
    const bar = project.beatsPerBar
    return Math.max(snapCeil(projectLength(project), bar) + bar * 8, bar * 24, project.loop.end + bar)
  }

  // ---- rendering -----------------------------------------------------------

  // The stretch of a recording's waveform that a clip shows, as an SVG outline.
  function waveform(clip, asset, width) {
    const perBeat = (asset.peaks.length / asset.duration) * (60 / store.project.bpm) // peaks per beat
    const from = clip.offset * perBeat
    const count = clip.length * perBeat
    const bars = Math.max(2, Math.min(Math.floor(width / 2), 800))
    let top = ''
    let bottom = ''
    for (let i = 0; i < bars; i++) {
      const a = Math.floor(from + (i / bars) * count)
      const b = Math.max(a + 1, Math.floor(from + ((i + 1) / bars) * count))
      let peak = 0
      for (let k = a; k < b; k++) peak = Math.max(peak, asset.peaks[k] ?? 0)
      const h = Math.max(1, peak * 46)
      top += `${i},${(50 - h).toFixed(1)} `
      bottom = `${i},${(50 + h).toFixed(1)} ` + bottom
    }
    return `<svg class="clip__wave" viewBox="0 0 ${bars - 1} 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="${top}${bottom}"/></svg>`
  }

  function clipHtml(clip, color) {
    const { view } = store
    const width = Math.max(4, clip.length * ppb())
    if (clip.kind === 'audio') {
      const info = actions.audioInfo(clip)
      const missing = !info?.ready
      return `<div class="clip clip--audio${clip.id === view.selectedClipId ? ' is-selected' : ''}${missing ? ' clip--error' : ''}"
          data-clip="${clip.id}" style="left:${clip.start * ppb()}px;width:${width}px;--c:${esc(color)}"
          title="${esc(missing ? `${clip.name}: the sound is not on this device — import the file again` : clip.name)}">
        <span class="clip__name">♫ ${esc(clip.name)}${missing ? ' (missing)' : ''}</span>
        ${info ? waveform(clip, info.asset, width) : ''}
        <span class="clip__h clip__h--l" data-trim="l"></span><span class="clip__h clip__h--r" data-trim="r"></span>
      </div>`
    }
    const notes = visibleNotes(clip, actions.notesFor(clip))
    let preview = ''
    if (notes.length) {
      let lo = Infinity
      let hi = -Infinity
      for (const n of notes) {
        lo = Math.min(lo, n.n)
        hi = Math.max(hi, n.n)
      }
      const span = Math.max(6, hi - lo)
      preview = notes
        .slice(0, 400)
        .map((n) => {
          const left = (n.time - clip.start) * ppb()
          const w = Math.max(2, n.dur * ppb() - 1)
          const top = 8 + (1 - (n.n - lo) / span) * 84
          return `<i style="left:${left.toFixed(1)}px;width:${w.toFixed(1)}px;top:${top.toFixed(1)}%"></i>`
        })
        .join('')
    }
    const error = actions.patternError(clip)
    return `<div class="clip${clip.id === view.selectedClipId ? ' is-selected' : ''}${clip.kind === 'pattern' ? ' clip--pattern' : ''}${error ? ' clip--error' : ''}"
        data-clip="${clip.id}" style="left:${clip.start * ppb()}px;width:${width}px;--c:${esc(color)}"
        title="${esc(error ?? clip.name)}">
      <span class="clip__name">${clip.kind === 'pattern' ? '{ } ' : ''}${esc(clip.name)}</span>
      <span class="clip__notes">${preview}</span>
      <span class="clip__h clip__h--l" data-trim="l"></span><span class="clip__h clip__h--r" data-trim="r"></span>
    </div>`
  }

  function render() {
    const { project, view } = store
    // Remember which header control had focus so a rebuild does not drop it.
    // (Menus are the exception: once a choice is made they should let go, or
    // the letter keys would type into the menu instead of playing notes.)
    const focused = document.activeElement
    const active = rows.contains(focused) && !(focused instanceof HTMLSelectElement) ? focused : null
    const focusKey = active && { track: active.closest('.tl__row')?.dataset.track, cls: active.classList[1] ?? active.classList[0], act: active.dataset.act }
    const total = totalBeats()
    const bar = project.beatsPerBar
    const width = total * ppb()
    root.style.setProperty('--ppb', `${ppb()}px`)
    root.style.setProperty('--bar', `${ppb() * bar}px`)
    root.style.setProperty('--head', `${HEAD_W}px`)
    root.style.setProperty('--row', `${ROW_H}px`)
    inner.style.width = `${HEAD_W + width}px`
    ruler.style.width = `${width}px`

    const patches = listPatches(project)
    corner.innerHTML = `<select class="tl__add" aria-label="add a track">
        <option value="">+ add track…</option>${instrumentOptions(patches, FAMILIES, null)}
      </select>`

    // Bar numbers; skip some when zoomed far out so they never overlap.
    const every = Math.max(1, Math.ceil(34 / (ppb() * bar)))
    let marks = ''
    for (let b = 0; b * bar < total; b += every) marks += `<span class="tl__bar" style="left:${b * bar * ppb()}px">${b + 1}</span>`
    const { loop } = project
    marks += `<div class="tl__loop${loop.on ? ' is-on' : ''}" style="left:${loop.start * ppb()}px;width:${(loop.end - loop.start) * ppb()}px">
        <span class="tl__looph" data-loop="start"></span><span class="tl__looph" data-loop="end"></span></div>`
    ruler.innerHTML = marks

    rows.innerHTML =
      project.tracks
        .map((track) => {
          const clips = project.clips.filter((c) => c.trackId === track.id)
          const selected = track.id === view.selectedTrackId
          return `<div class="tl__row${selected ? ' is-selected' : ''}" data-track="${track.id}">
            <div class="th" style="--c:${esc(track.color)}">
              <div class="th__line">
                <span class="th__dot"></span>
                <input class="th__name" value="${esc(track.name)}" aria-label="track name" spellcheck="false">
                <button class="th__btn th__m${track.mute ? ' is-on' : ''}" data-act="mute" title="mute" aria-pressed="${track.mute}">M</button>
                <button class="th__btn th__s${track.solo ? ' is-on' : ''}" data-act="solo" title="solo" aria-pressed="${track.solo}">S</button>
                <button class="th__btn" data-act="remove" title="delete track" aria-label="delete track">×</button>
              </div>
              <div class="th__line">
                <select class="th__inst" aria-label="instrument">${instrumentOptions(patches, FAMILIES, track.instrument)}</select>
                <input class="th__vol" type="range" min="0" max="1.2" step="0.01" value="${track.volume}" aria-label="volume" title="volume">
              </div>
            </div>
            <div class="lane" style="width:${width}px">${clips.map((c) => clipHtml(c, track.color)).join('')}</div>
          </div>`
        })
        .join('') ||
      `<div class="tl__empty">No tracks yet — pick an instrument from “+ add track…” above.</div>`

    if (focusKey?.track) {
      const row = rows.querySelector(`[data-track="${focusKey.track}"]`)
      const again = focusKey.act ? row?.querySelector(`[data-act="${focusKey.act}"]`) : row?.querySelector(`.${focusKey.cls}`)
      again?.focus({ preventScroll: true })
    }
  }

  const renderSoon = throttleFrame(render)

  // Selection changes only flip classes. Rebuilding the rows here would
  // replace the very button or menu the pointer is pressing, eating the click.
  function updateSelection() {
    const { view } = store
    for (const row of rows.querySelectorAll('.tl__row')) row.classList.toggle('is-selected', row.dataset.track === view.selectedTrackId)
    for (const clip of rows.querySelectorAll('.clip')) clip.classList.toggle('is-selected', clip.dataset.clip === view.selectedClipId)
  }

  // ---- playhead ------------------------------------------------------------

  function setPlayhead(beat, follow) {
    const x = HEAD_W + Math.max(0, beat) * ppb()
    playhead.style.transform = `translateX(${x}px)`
    // Hide it while it would be drawn over the (sticky) track headers.
    playhead.hidden = x < scroll.scrollLeft + HEAD_W - 1
    if (!follow) return
    const left = scroll.scrollLeft + HEAD_W
    const right = scroll.scrollLeft + scroll.clientWidth
    if (x > right - 24 || x < left) scroll.scrollLeft = Math.max(0, x - HEAD_W - 60)
  }

  // Red block that grows while a take is being recorded.
  function setRecording(rec, beat) {
    if (!rec || beat <= rec.start) {
      recGhost.hidden = true
      return
    }
    const row = store.project.tracks.findIndex((t) => t.id === rec.trackId)
    if (row < 0) return
    recGhost.hidden = false
    recGhost.style.left = `${HEAD_W + rec.start * ppb()}px`
    recGhost.style.width = `${(beat - rec.start) * ppb()}px`
    recGhost.style.top = `${rows.offsetTop + row * ROW_H + 4}px`
  }

  // ---- interaction: lanes --------------------------------------------------

  function rowIndexAt(clientY) {
    const top = rows.getBoundingClientRect().top
    return clamp(Math.floor((clientY - top) / ROW_H), 0, store.project.tracks.length - 1)
  }

  rows.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.tl__row')
    if (!row) return
    const trackId = row.dataset.track
    if (e.target.closest('.th')) {
      if (store.view.selectedTrackId !== trackId) actions.selectTrack(trackId)
      return
    }
    store.view.focus = 'timeline'
    const clipEl = e.target.closest('.clip')
    if (!clipEl) {
      actions.select({ trackId, clipId: null })
      return
    }
    if (e.button !== 0) return
    const clip = findClip(store.project, clipEl.dataset.clip)
    if (!clip) return
    actions.select({ trackId: clip.trackId, clipId: clip.id })
    const trim = e.target.dataset.trim
    const mode = trim === 'l' ? 'trim-l' : trim === 'r' ? 'trim-r' : 'move'
    const orig = { start: clip.start, length: clip.length, offset: clip.offset }
    const min = 0.125
    let target = clip
    e.preventDefault()

    drag(e, {
      onStart: () => {
        store.begin()
        // Alt-drag leaves the original where it is and moves a copy.
        if (mode === 'move' && e.altKey) {
          target = duplicateClip(store.project, clip.id, { start: clip.start })
          store.view.selectedClipId = target.id
        }
        root.classList.add('is-dragging')
      },
      onMove: (ev, dx) => {
        const grid = ev.shiftKey ? 0 : store.view.snap
        const delta = dx / ppb()
        if (mode === 'move') {
          target.start = Math.max(0, snap(orig.start + delta, grid))
          target.trackId = store.project.tracks[rowIndexAt(ev.clientY)].id
          store.view.selectedTrackId = target.trackId
        } else if (mode === 'trim-r') {
          target.length = clamp(snap(orig.start + orig.length + delta, grid) - orig.start, min, actions.maxLength(target))
        } else {
          // The left edge cannot reveal content before beat 0 of the clip.
          const start = clamp(
            snap(orig.start + delta, grid),
            Math.max(0, orig.start - orig.offset),
            orig.start + orig.length - min
          )
          target.start = start
          target.offset = orig.offset + (start - orig.start)
          target.length = orig.length - (start - orig.start)
        }
        renderSoon()
      },
      onEnd: (moved) => {
        root.classList.remove('is-dragging')
        if (moved) store.end()
      }
    })
  })

  rows.addEventListener('dblclick', (e) => {
    const lane = e.target.closest('.lane')
    if (!lane || document.elementFromPoint(e.clientX, e.clientY)?.closest('.clip')) return
    const trackId = lane.parentElement.dataset.track
    actions.createClip(trackId, snapFloor(beatAtX(e.clientX), store.project.beatsPerBar))
  })

  // ---- interaction: track headers ------------------------------------------

  const trackOf = (el) => el.closest('.tl__row')?.dataset.track

  rows.addEventListener('click', (e) => {
    const act = e.target.dataset.act
    const trackId = trackOf(e.target)
    if (!act || !trackId) return
    if (act === 'remove') actions.removeTrack(trackId)
    else actions.updateTrack(trackId, (t) => (t[act] = !t[act]))
  })

  rows.addEventListener('input', (e) => {
    if (!e.target.classList.contains('th__vol')) return
    const track = store.project.tracks.find((t) => t.id === trackOf(e.target))
    if (!track) return
    store.begin()
    track.volume = Number(e.target.value)
    store.emit('mix')
  })

  rows.addEventListener('change', (e) => {
    const trackId = trackOf(e.target)
    if (!trackId) return
    const el = e.target
    if (el.classList.contains('th__vol')) store.end('mix')
    else if (el.classList.contains('th__name')) actions.updateTrack(trackId, (t) => (t.name = el.value.trim() || 'track'))
    else if (el.classList.contains('th__inst')) actions.setInstrument(trackId, el.value)
  })

  rows.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList.contains('th__name') && !e.isComposing) e.target.blur()
  })

  corner.addEventListener('change', (e) => {
    if (e.target.value) actions.addTrack(e.target.value)
  })

  // ---- interaction: ruler --------------------------------------------------

  ruler.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const { project } = store
    const grid = () => store.view.snap || 0.25
    const handle = e.target.dataset.loop

    if (handle || e.shiftKey) {
      const anchor = handle ? null : Math.max(0, snap(beatAtX(e.clientX), grid()))
      store.begin()
      const update = (ev) => {
        const beat = Math.max(0, snap(beatAtX(ev.clientX), grid()))
        const { loop } = project
        if (handle === 'start') loop.start = Math.min(beat, loop.end - grid())
        else if (handle === 'end') loop.end = Math.max(beat, loop.start + grid())
        else {
          loop.start = Math.min(anchor, beat)
          loop.end = Math.max(anchor, beat, loop.start + grid())
          loop.on = true
        }
        renderSoon()
      }
      drag(e, { threshold: 0, onMove: update, onEnd: () => store.end() })
      return
    }

    const seek = (ev) => actions.seek(Math.max(0, snap(beatAtX(ev.clientX), grid())))
    seek(e)
    drag(e, { threshold: 0, onMove: seek })
  })

  // Ctrl/⌘ + wheel zooms around the pointer.
  scroll.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const beat = beatAtX(e.clientX)
      const next = clamp(ppb() * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 6, 160)
      store.view.ppb = next
      render()
      scroll.scrollLeft += beat * next - (e.clientX - ruler.getBoundingClientRect().left)
    },
    { passive: false }
  )

  return { render, updateSelection, setPlayhead, setRecording }
}
