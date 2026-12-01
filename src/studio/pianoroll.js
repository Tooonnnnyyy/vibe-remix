// The clip editor. A note clip opens as a piano roll (pitch up the side, time
// along the top); a pattern clip opens as a code box whose Strudel pattern
// generates the notes.

import { NOTE_NAMES, clamp, inScale, isBlackKey, midiToName, snap, snapCeil, snapFloor, snapToScale } from './music.js'
import { addNote, findClip, findTrack } from './model.js'
import { DRUM_NAMES, resolvePatch } from './instruments.js'
import { drag, esc, throttleFrame } from './dom.js'

const LOW = 24 // C1
const HIGH = 108 // C8
const ROW_H = 13
const KEYS_W = 64

export function createPianoRoll(root, { store, actions }) {
  let shownKey = null // which clip + kind the DOM currently represents
  let lastLength = 0.5
  let els = {}

  const clip = () => findClip(store.project, store.view.selectedClipId)
  const ppb = () => store.view.rollPpb
  const grid = () => store.view.snap || 0
  const selected = () => store.view.selectedNotes

  // ---- structure -----------------------------------------------------------

  function build(c) {
    if (!c) {
      root.innerHTML = `<p class="roll__empty">Never played an instrument? Press <b>✨ arrange</b> and the app writes a song you can then reshape.<br>
        Or play: with <b>scale lock</b> on, <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> <kbd>F</kbd> <kbd>G</kbd> <kbd>H</kbd> <kbd>J</kbd> <kbd>K</kbd> are the scale — every key fits — and <kbd>1</kbd>–<kbd>7</kbd> are chords. <kbd>R</kbd> records what you play.<br>
        Select a clip to edit its notes, or double-click an empty part of a lane to make one.</p>`
      els = {}
      return
    }
    if (c.kind === 'audio') {
      root.innerHTML = `
        <div class="roll__bar">
          <input class="roll__name" aria-label="clip name" spellcheck="false">
          <label class="field">level <input class="roll__gain" type="range" min="0" max="1.5" step="0.01"></label>
          <button class="btn-s" data-act="audio-tempo" title="make the song's tempo match this recording and line its beats up with the grid">use its tempo</button>
          <button class="btn-s" data-act="audio-key" title="make the song's key match this recording, so scale lock and chords fit it">use its key</button>
          <button class="btn-s btn-s--magic" data-act="audio-arrange" title="write parts that play along with this recording">✨ arrange over it</button>
        </div>
        <div class="roll__audio">
          <p class="roll__heard"></p>
          <p class="roll__hint">A recording plays at its own speed: it is never stretched. To play along in time, set the song to its tempo
            (<b>use its tempo</b>); if the beat sounds early or late, hold <kbd>Shift</kbd> and drag the clip a little.<br>
            Move, trim (drag an edge), split (<kbd>Ctrl/⌘ K</kbd>) and duplicate it like any other clip — the cuts can always be dragged back.<br>
            Tempo and key are estimates. A very fast track may be read at half speed; a key may be read as its relative (C major for A minor), which uses the same notes.</p>
        </div>`
      els = { name: root.querySelector('.roll__name'), gain: root.querySelector('.roll__gain'), heard: root.querySelector('.roll__heard') }
      return
    }
    if (c.kind === 'pattern') {
      root.innerHTML = `
        <div class="roll__bar">
          <input class="roll__name" aria-label="clip name" spellcheck="false">
          <label class="field">one cycle = <input class="roll__cycle" type="number" min="0.25" max="64" step="0.25"> beats</label>
          <button class="btn-s" data-act="apply" title="ctrl/cmd + enter">apply</button>
          <button class="btn-s" data-act="bake" title="turn the generated notes into a normal clip you can edit by hand">bake to notes</button>
          <span class="roll__status" role="status"></span>
        </div>
        <div class="roll__codewrap">
          <textarea class="roll__code" spellcheck="false" aria-label="strudel pattern for this clip"></textarea>
          <p class="roll__hint">Strudel code. The pattern supplies the notes; the track's instrument plays them.<br>
            Try <code>note("c4 [e4 g4] b4 g4")</code>, <code>n("0 2 4 &lt;7 9&gt;").scale("D4:dorian")</code>,
            or on a drum track <code>s("bd [~ bd] sd hh*2")</code>.</p>
        </div>`
      els = {
        name: root.querySelector('.roll__name'),
        cycle: root.querySelector('.roll__cycle'),
        code: root.querySelector('.roll__code'),
        status: root.querySelector('.roll__status')
      }
      els.code.value = c.code
      return
    }
    let keys = ''
    let stripes = ''
    for (let midi = HIGH; midi >= LOW; midi--) {
      const black = isBlackKey(midi)
      keys += `<div class="roll__key${black ? ' is-black' : ''}" data-midi="${midi}"></div>`
      stripes += `<div class="roll__stripe${black ? ' is-black' : ''}${midi % 12 === 0 ? ' is-c' : ''}"></div>`
    }
    root.innerHTML = `
      <div class="roll__bar">
        <input class="roll__name" aria-label="clip name" spellcheck="false">
        <button class="btn-s" data-act="quantize" title="move note starts onto the snap grid">quantize</button>
        <span class="btn-group" title="transpose the selected notes (or all)">
          <button class="btn-s" data-act="t-12">−12</button><button class="btn-s" data-act="t-1">−1</button>
          <button class="btn-s" data-act="t+1">+1</button><button class="btn-s" data-act="t+12">+12</button>
        </span>
        <label class="field">velocity <input class="roll__vel" type="range" min="0.05" max="1" step="0.01"></label>
        <span class="btn-group"><button class="btn-s" data-act="zoom-out" aria-label="zoom out">−</button><button class="btn-s" data-act="zoom-in" aria-label="zoom in">+</button></span>
        <span class="roll__status">click: add · drag: move · right edge: length · double-click or right-click: delete</span>
      </div>
      <div class="roll__scroll">
        <div class="roll__inner">
          <div class="roll__keys">${keys}</div>
          <div class="roll__grid">
            <div class="roll__stripes">${stripes}</div>
            <div class="roll__dim roll__dim--l"></div><div class="roll__dim roll__dim--r"></div>
            <div class="roll__notes"></div>
            <div class="roll__playhead" hidden></div>
          </div>
        </div>
      </div>`
    els = {
      name: root.querySelector('.roll__name'),
      stripes: root.querySelector('.roll__stripes'),
      vel: root.querySelector('.roll__vel'),
      scroll: root.querySelector('.roll__scroll'),
      keys: root.querySelector('.roll__keys'),
      gridEl: root.querySelector('.roll__grid'),
      notes: root.querySelector('.roll__notes'),
      dimL: root.querySelector('.roll__dim--l'),
      dimR: root.querySelector('.roll__dim--r'),
      playhead: root.querySelector('.roll__playhead')
    }
    root.style.setProperty('--rowh', `${ROW_H}px`)
    root.style.setProperty('--keys', `${KEYS_W}px`)
    wireGrid()
  }

  // ---- rendering -----------------------------------------------------------

  function render() {
    const c = clip()
    const key = c ? `${c.id}:${c.kind}` : 'none'
    const fresh = key !== shownKey
    if (fresh) {
      build(c)
      shownKey = key
    }
    if (!c) return
    if (document.activeElement !== els.name) els.name.value = c.name

    if (c.kind === 'audio') {
      const info = actions.audioInfo(c)
      if (document.activeElement !== els.gain) els.gain.value = c.gain ?? 1
      if (!info) return
      const { asset, ready } = info
      const key = asset.key ? `${NOTE_NAMES[asset.key.root]} ${asset.key.scale}` : 'not found'
      const length = `${Math.floor(asset.duration / 60)}:${String(Math.round(asset.duration % 60)).padStart(2, '0')}`
      els.heard.innerHTML = ready
        ? `Heard in <b>${esc(asset.name)}</b> (${length}): tempo <b>${asset.bpm ? `${asset.bpm} bpm` : 'no steady beat found'}</b> · key <b>${esc(key)}</b>. The song is at ${store.project.bpm} bpm.`
        : `<span class="is-error">The sound of “${esc(asset.name)}” is not stored on this device.</span> Import the same file again (<b>+ audio</b>) and it reconnects to this clip.`
      for (const [act, ok] of [['audio-tempo', asset.bpm && Math.round(asset.bpm) !== store.project.bpm], ['audio-key', !!asset.key]]) {
        root.querySelector(`[data-act="${act}"]`).disabled = !ok
      }
      return
    }

    if (c.kind === 'pattern') {
      if (document.activeElement !== els.code && els.code.dataset.applied !== c.code) els.code.value = c.code
      els.code.dataset.applied = c.code
      if (document.activeElement !== els.cycle) els.cycle.value = c.cycleBeats
      const error = actions.patternError(c)
      const count = actions.notesFor(c).length
      els.status.textContent = error ? `error: ${error}` : `${count} note${count === 1 ? '' : 's'} in this clip`
      els.status.classList.toggle('is-error', !!error)
      return
    }

    const track = findTrack(store.project, c.trackId)
    const isDrums = track && resolvePatch(store.project, track.instrument).model === 'drums'
    for (const el of els.keys.children) {
      const midi = Number(el.dataset.midi)
      el.textContent = isDrums ? (DRUM_NAMES[midi] ?? '') : midi % 12 === 0 ? midiToName(midi) : ''
    }

    // Tint the rows that belong to the song's key, so the "safe" notes show.
    const songKey = store.project.key
    ;[...els.stripes.children].forEach((el, i) => {
      const midi = HIGH - i
      el.classList.toggle('is-scale', !isDrums && inScale(midi, songKey))
      el.classList.toggle('is-root', !isDrums && (((midi - songKey.root) % 12) + 12) % 12 === 0)
    })

    const bar = store.project.beatsPerBar
    const contentEnd = c.notes.reduce((max, n) => Math.max(max, n.t + n.d), c.offset + c.length)
    const beats = snapCeil(contentEnd, bar) + bar * 2
    root.style.setProperty('--rppb', `${ppb()}px`)
    root.style.setProperty('--rbar', `${ppb() * bar}px`)
    root.style.setProperty('--rgrid', `${ppb() * (grid() || 0.25)}px`)
    els.gridEl.style.minWidth = `${beats * ppb()}px`
    els.dimL.style.width = `${c.offset * ppb()}px`
    els.dimR.style.left = `${(c.offset + c.length) * ppb()}px`

    const sel = selected()
    els.notes.innerHTML = c.notes
      .map((n) => {
        if (n.n < LOW || n.n > HIGH) return ''
        return `<div class="note${sel.has(n.id) ? ' is-selected' : ''}" data-note="${n.id}" title="${midiToName(n.n)}"
          style="left:${n.t * ppb()}px;top:${(HIGH - n.n) * ROW_H}px;width:${Math.max(3, n.d * ppb() - 1)}px;--v:${n.v}"></div>`
      })
      .join('')

    const first = c.notes.find((n) => sel.has(n.id))
    if (document.activeElement !== els.vel) els.vel.value = first?.v ?? store.view.velocity

    if (fresh) {
      // Open centred on the notes that are there (or around middle C).
      const pitches = c.notes.map((n) => n.n)
      const mid = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : isDrums ? 42 : 62
      els.scroll.scrollTop = (HIGH - mid) * ROW_H - els.scroll.clientHeight / 2
      els.scroll.scrollLeft = Math.max(0, c.offset * ppb() - 20)
    }
  }

  const renderSoon = throttleFrame(render)

  // Selection only flips classes. Rebuilding the notes on pointer-down would
  // swap out the element under the pointer and the browser would then never
  // deliver the click / double-click that started on it.
  function markSelection() {
    const c = clip()
    if (!c || !els.notes) return
    const sel = selected()
    for (const el of els.notes.children) el.classList.toggle('is-selected', sel.has(el.dataset.note))
    const first = c.notes.find((n) => sel.has(n.id))
    if (first) els.vel.value = first.v
  }

  function setPlayhead(beat) {
    const c = clip()
    if (!els.playhead || !c) return
    const local = beat - c.start + c.offset
    const inside = local >= c.offset && local <= c.offset + c.length
    els.playhead.hidden = !inside
    if (inside) els.playhead.style.transform = `translateX(${local * ppb()}px)`
  }

  // ---- note editing --------------------------------------------------------

  function position(e) {
    const rect = els.gridEl.getBoundingClientRect()
    return {
      beat: Math.max(0, (e.clientX - rect.left) / ppb()),
      midi: clamp(HIGH - Math.floor((e.clientY - rect.top) / ROW_H), LOW, HIGH)
    }
  }

  // With scale lock on, drawn and dragged notes stay in the key (drums have no key).
  function fit(midi, c) {
    const track = findTrack(store.project, c.trackId)
    const isDrums = track && resolvePatch(store.project, track.instrument).model === 'drums'
    return store.view.scaleLock && !isDrums ? clamp(snapToScale(midi, store.project.key), LOW, HIGH) : midi
  }

  // Grow the clip when a note is placed past its right edge.
  function fitClip(c) {
    const end = c.notes.reduce((max, n) => Math.max(max, n.t + n.d), 0)
    if (end > c.offset + c.length + 1e-6) c.length = snapCeil(end - c.offset, store.project.beatsPerBar)
  }

  function wireGrid() {
    els.gridEl.addEventListener('pointerdown', (e) => {
      const c = clip()
      if (!c || e.button !== 0) return
      e.preventDefault()
      store.view.focus = 'roll'
      const sel = selected()
      const noteEl = e.target.closest('.note')
      const start = position(e)
      let mode
      let anchor

      if (noteEl) {
        anchor = c.notes.find((n) => n.id === noteEl.dataset.note)
        if (!anchor) return
        if (e.shiftKey) sel.has(anchor.id) ? sel.delete(anchor.id) : sel.add(anchor.id)
        else if (!sel.has(anchor.id)) {
          sel.clear()
          sel.add(anchor.id)
        }
        const rect = noteEl.getBoundingClientRect()
        mode = e.clientX > rect.right - Math.min(8, rect.width / 2) ? 'resize' : 'move'
        actions.preview(anchor.n, anchor.v)
        markSelection()
      } else {
        // Empty cell: add a note there, then keep dragging to set its length.
        store.begin()
        const step = grid() || 0.25
        anchor = addNote(c, { t: snapFloor(start.beat, step), d: lastLength, n: fit(start.midi, c), v: store.view.velocity })
        sel.clear()
        sel.add(anchor.id)
        mode = 'resize'
        actions.preview(anchor.n, anchor.v)
        render()
      }

      const originals = c.notes.filter((n) => sel.has(n.id)).map((n) => ({ note: n, t: n.t, d: n.d, n: n.n }))
      let lastPitch = anchor.n
      drag(e, {
        onStart: () => store.begin(),
        onMove: (ev) => {
          const now = position(ev)
          const g = ev.shiftKey ? 0 : grid()
          const dBeat = now.beat - start.beat
          if (mode === 'move') {
            const dt = snap(dBeat, g)
            const dn = now.midi - start.midi
            for (const o of originals) {
              o.note.t = Math.max(0, o.t + dt)
              o.note.n = fit(clamp(o.n + dn, LOW, HIGH), c)
            }
            if (anchor.n !== lastPitch) {
              lastPitch = anchor.n
              actions.preview(anchor.n, anchor.v)
            }
          } else {
            for (const o of originals) o.note.d = Math.max(g || 0.0625, snap(o.d + dBeat, g))
            lastLength = anchor.d
          }
          renderSoon()
        },
        onEnd: () => {
          if (!store.editing) return // a plain click on a note: nothing changed
          fitClip(c)
          store.end()
        }
      })
    })

    const remove = (e) => {
      // The first click of a double-click re-renders the notes, so look up
      // what is under the pointer now instead of trusting the event target.
      const noteEl = document.elementFromPoint(e.clientX, e.clientY)?.closest('.note')
      if (!noteEl) return
      e.preventDefault()
      actions.deleteNotes([noteEl.dataset.note])
    }
    els.gridEl.addEventListener('dblclick', remove)
    els.gridEl.addEventListener('contextmenu', remove)

    // The key column plays the note you press, like a real keyboard.
    els.keys.addEventListener('pointerdown', (e) => {
      const midi = Number(e.target.dataset.midi)
      if (midi) actions.preview(midi, store.view.velocity)
    })

    els.scroll.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        store.view.rollPpb = clamp(ppb() * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 12, 240)
        render()
      },
      { passive: false }
    )
  }

  // ---- toolbar -------------------------------------------------------------

  root.addEventListener('click', (e) => {
    const act = e.target.dataset.act
    const c = clip()
    if (!act || !c) return
    if (act === 'audio-tempo') actions.useAudioTempo(c.id)
    else if (act === 'audio-key') actions.useAudioKey(c.id)
    else if (act === 'audio-arrange') actions.arrangeOver(c.id)
    else if (act === 'apply') actions.setPatternCode(c.id, els.code.value, Number(els.cycle.value))
    else if (act === 'bake') actions.bakePattern(c.id)
    else if (act === 'quantize') actions.quantize()
    else if (act.startsWith('t')) actions.transpose(Number(act.slice(1)))
    else if (act === 'zoom-in' || act === 'zoom-out') {
      store.view.rollPpb = clamp(ppb() * (act === 'zoom-in' ? 1.3 : 1 / 1.3), 12, 240)
      render()
    }
  })

  root.addEventListener('input', (e) => {
    const c = clip()
    if (c && e.target.classList.contains('roll__gain')) return actions.setClipGain(c.id, Number(e.target.value), false)
    if (!c || !e.target.classList.contains('roll__vel')) return
    const value = Number(e.target.value)
    store.view.velocity = value
    const sel = selected()
    if (!sel.size) return
    store.begin()
    for (const n of c.notes) if (sel.has(n.id)) n.v = value
    renderSoon()
  })

  root.addEventListener('change', (e) => {
    const c = clip()
    if (!c) return
    if (e.target.classList.contains('roll__gain')) actions.setClipGain(c.id, Number(e.target.value), true)
    else if (e.target.classList.contains('roll__vel')) store.end()
    else if (e.target.classList.contains('roll__name')) store.change(() => (c.name = e.target.value.trim() || 'clip'))
    else if (e.target.classList.contains('roll__cycle')) actions.setPatternCode(c.id, els.code.value, Number(e.target.value))
  })

  root.addEventListener('keydown', (e) => {
    const c = clip()
    if (!c || e.isComposing) return
    if (e.target.classList.contains('roll__code') && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      actions.setPatternCode(c.id, els.code.value, Number(els.cycle.value))
    } else if (e.target.classList.contains('roll__name') && e.key === 'Enter') {
      e.target.blur()
    }
  })

  return { render, setPlayhead }
}
