// The playable keyboard: mouse / touch on the drawn keys, the computer
// keyboard, and any MIDI keyboard plugged into the machine.
//
// With "scale lock" on (the default) nobody can play a wrong note: the home
// row A S D F G H J K … is simply the scale, low to high, and a press on a
// drawn key outside the scale slides to the nearest note inside it. The
// number keys 1–7 play the key's seven chords with one finger.

import {
  HOME_LABELS,
  HOME_ROW,
  KEY_LABELS,
  KEY_MAP,
  KEY_NAMES,
  SCALE_LABELS,
  chordName,
  clamp,
  degreeToMidi,
  inScale,
  isBlackKey,
  midiToName,
  snapToScale,
  voiceChord
} from './music.js'
import { esc, isTyping } from './dom.js'

const OCTAVES = 4

export function createKeyboard(root, { store, actions, isActive }) {
  root.innerHTML = `
    <div class="keys__side">
      <div class="keys__inst" title="the keyboard plays the selected track"></div>
      <div class="keys__row">
        <span class="keys__label">octave</span>
        <button class="btn-s" data-act="oct-" title="octave down (Z)" aria-label="octave down">−</button>
        <output class="keys__oct"></output>
        <button class="btn-s" data-act="oct+" title="octave up (X)" aria-label="octave up">+</button>
        <button class="btn-s" data-act="sustain" aria-pressed="false" title="hold notes after the key is lifted">sustain</button>
      </div>
      <label class="keys__row"><span class="keys__label">velocity</span>
        <input class="keys__vel" type="range" min="0.1" max="1" step="0.01" title="how hard the keys are struck (C / V)"></label>
      <div class="keys__row">
        <span class="keys__label">key</span>
        <select class="keys__root" aria-label="key" title="the song's key: its home note"></select>
        <select class="keys__scale" aria-label="scale" title="the set of notes that sound right together"></select>
      </div>
      <div class="keys__row">
        <button class="btn-s" data-act="lock" aria-pressed="true" title="every key plays a note of the scale — no wrong notes. A S D F G H J K walk up the scale.">scale lock</button>
        <button class="btn-s" data-act="midi" title="use a connected MIDI keyboard">midi in</button>
      </div>
    </div>
    <div class="keys__main">
      <div class="keys__chords" role="group" aria-label="chords"></div>
      <div class="keys__board" role="group" aria-label="piano keyboard"></div>
    </div>`
  const board = root.querySelector('.keys__board')
  const chords = root.querySelector('.keys__chords')
  const instEl = root.querySelector('.keys__inst')
  const octEl = root.querySelector('.keys__oct')
  const velEl = root.querySelector('.keys__vel')
  const rootEl = root.querySelector('.keys__root')
  const scaleEl = root.querySelector('.keys__scale')
  const sustainBtn = root.querySelector('[data-act="sustain"]')
  const lockBtn = root.querySelector('[data-act="lock"]')
  const midiBtn = root.querySelector('[data-act="midi"]')

  rootEl.innerHTML = KEY_NAMES.map((name, i) => `<option value="${i}">${name}</option>`).join('')
  scaleEl.innerHTML = Object.entries(SCALE_LABELS).map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('')

  const keyEls = new Map()
  const key = () => store.project.key
  const locked = () => store.view.scaleLock
  const baseC = () => (store.view.octave + 1) * 12 // the C the computer keys start from
  const fit = (midi) => (locked() ? snapToScale(midi, key()) : midi)

  // ---- drawing -------------------------------------------------------------

  function render() {
    const low = baseC() - 12
    const high = low + OCTAVES * 12
    // Which letter plays which key: the scale along the home row when locked,
    // the usual piano layout otherwise.
    const hints = new Map()
    if (locked()) HOME_ROW.forEach((_, i) => hints.set(degreeToMidi(key(), i, baseC()), HOME_LABELS[i]))
    else for (const [offset, label] of Object.entries(KEY_LABELS)) hints.set(baseC() + Number(offset), label)

    const cls = (m) => {
      if (!locked()) return ''
      return inScale(m, key()) ? ((((m - key().root) % 12) + 12) % 12 === 0 ? ' is-root' : '') : ' is-out'
    }
    const whites = []
    for (let m = low; m <= high; m++) if (!isBlackKey(m)) whites.push(m)
    const w = 100 / whites.length
    let html = ''
    whites.forEach((m, i) => {
      html += `<div class="key key--white${cls(m)}" data-midi="${m}" style="left:${i * w}%;width:${w}%">
        <span class="key__hint">${esc(hints.get(m) ?? '')}</span><span class="key__name">${m % 12 === 0 ? midiToName(m) : ''}</span></div>`
    })
    whites.forEach((m, i) => {
      if (m + 1 > high || !isBlackKey(m + 1)) return
      html += `<div class="key key--black${cls(m + 1)}" data-midi="${m + 1}" style="left:${(i + 1) * w - w * 0.3}%;width:${w * 0.6}%">
        <span class="key__hint">${esc(hints.get(m + 1) ?? '')}</span></div>`
    })
    board.innerHTML = html
    keyEls.clear()
    for (const el of board.children) keyEls.set(Number(el.dataset.midi), el)

    chords.innerHTML = Array.from({ length: 7 }, (_, d) => `<button class="chord" type="button" data-degree="${d}" title="hold to play this chord (key ${d + 1})"><kbd>${d + 1}</kbd> ${esc(chordName(key(), d))}</button>`).join('')
    refresh()
  }

  // The cheap part: labels and control states, without rebuilding the keys.
  let drawn = ''
  function refresh() {
    const { view } = store
    // Redraw the keys only when what they show has changed.
    const signature = `${view.octave}|${view.scaleLock}|${key().root}|${key().scale}`
    if (signature !== drawn) {
      drawn = signature
      return render()
    }
    octEl.textContent = `C${view.octave}`
    if (document.activeElement !== velEl) velEl.value = view.velocity
    rootEl.value = String(key().root)
    scaleEl.value = key().scale
    for (const [btn, on] of [[sustainBtn, view.sustain], [lockBtn, view.scaleLock]]) {
      btn.setAttribute('aria-pressed', on)
      btn.classList.toggle('is-on', on)
    }
    instEl.innerHTML = actions.keyboardLabel()
  }

  const setDown = (midi, down) => keyEls.get(midi)?.classList.toggle('is-down', down)

  // Light up the keys the timeline is currently playing on the selected track.
  let playing = new Set()
  function setPlaying(next) {
    for (const midi of playing) if (!next.has(midi)) keyEls.get(midi)?.classList.remove('is-playing')
    for (const midi of next) if (!playing.has(midi)) keyEls.get(midi)?.classList.add('is-playing')
    playing = next
  }

  function setOctave(octave) {
    store.view.octave = clamp(octave, 0, 7)
    actions.releaseAll()
    refresh()
  }

  // One finger, one chord: the notes sit just below the melody octave.
  const chordNotes = (degree) => voiceChord(key(), degree, baseC() - 5, 3)

  // ---- pointer: press, slide across keys, lift ------------------------------

  const pointers = new Map() // pointerId → midi
  const keyAt = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.key')
    if (!el || !board.contains(el)) return null
    // Lower on the key = harder hit, like striking nearer the front edge.
    const rect = el.getBoundingClientRect()
    const depth = clamp((e.clientY - rect.top) / rect.height, 0, 1)
    return { midi: fit(Number(el.dataset.midi)), velocity: clamp(store.view.velocity * (0.55 + 0.6 * depth), 0.05, 1) }
  }
  board.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    board.setPointerCapture(e.pointerId)
    const hit = keyAt(e)
    if (!hit) return
    pointers.set(e.pointerId, hit.midi)
    actions.noteOn(hit.midi, hit.velocity)
  })
  board.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return
    const hit = keyAt(e)
    const current = pointers.get(e.pointerId)
    if (!hit || hit.midi === current) return
    actions.noteOff(current)
    pointers.set(e.pointerId, hit.midi)
    actions.noteOn(hit.midi, hit.velocity)
  })
  const lift = (e) => {
    if (!pointers.has(e.pointerId)) return
    actions.noteOff(pointers.get(e.pointerId))
    pointers.delete(e.pointerId)
  }
  board.addEventListener('pointerup', lift)
  board.addEventListener('pointercancel', lift)
  board.addEventListener('lostpointercapture', lift)

  // Chord pads: sound while held.
  const padsDown = new Map() // pointerId → notes
  chords.addEventListener('pointerdown', (e) => {
    const pad = e.target.closest('.chord')
    if (!pad || e.button !== 0) return
    e.preventDefault()
    chords.setPointerCapture(e.pointerId)
    const notes = chordNotes(Number(pad.dataset.degree))
    padsDown.set(e.pointerId, { notes, pad })
    pad.classList.add('is-down')
    for (const n of notes) actions.noteOn(n, store.view.velocity * 0.85)
  })
  const liftPad = (e) => {
    const held = padsDown.get(e.pointerId)
    if (!held) return
    padsDown.delete(e.pointerId)
    held.pad.classList.remove('is-down')
    for (const n of held.notes) actions.noteOff(n)
  }
  chords.addEventListener('pointerup', liftPad)
  chords.addEventListener('pointercancel', liftPad)
  chords.addEventListener('lostpointercapture', liftPad)

  // ---- computer keyboard ---------------------------------------------------

  // event.code → the notes it started, so the right ones stop on key-up even
  // if the octave or the key changed while it was held.
  const keysDown = new Map()
  const padFor = (degree) => chords.querySelector(`[data-degree="${degree}"]`)

  window.addEventListener('keydown', (e) => {
    if (!isActive() || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || document.querySelector('dialog[open]')) return
    const degree = HOME_ROW.indexOf(e.code)
    const digit = /^Digit[1-7]$/.test(e.code) ? Number(e.code.slice(5)) - 1 : -1
    if (digit >= 0) {
      e.preventDefault()
      const notes = chordNotes(digit)
      keysDown.set(e.code, notes)
      padFor(digit)?.classList.add('is-down')
      for (const n of notes) actions.noteOn(n, store.view.velocity * 0.85)
    } else if (locked() && degree >= 0) {
      e.preventDefault()
      const midi = degreeToMidi(key(), degree, baseC())
      keysDown.set(e.code, [midi])
      actions.noteOn(midi, store.view.velocity)
    } else if (e.code in KEY_MAP) {
      e.preventDefault()
      const midi = fit(baseC() + KEY_MAP[e.code])
      keysDown.set(e.code, [midi])
      actions.noteOn(midi, store.view.velocity)
    } else if (e.code === 'KeyZ') setOctave(store.view.octave - 1)
    else if (e.code === 'KeyX') setOctave(store.view.octave + 1)
    else if (e.code === 'KeyC' || e.code === 'KeyV') {
      store.view.velocity = clamp(store.view.velocity + (e.code === 'KeyV' ? 0.1 : -0.1), 0.1, 1)
      velEl.value = store.view.velocity
    }
  })
  window.addEventListener('keyup', (e) => {
    const notes = keysDown.get(e.code)
    if (!notes) return
    keysDown.delete(e.code)
    if (e.code.startsWith('Digit')) padFor(Number(e.code.slice(5)) - 1)?.classList.remove('is-down')
    for (const n of notes) actions.noteOff(n)
  })
  window.addEventListener('blur', () => {
    keysDown.clear()
    actions.releaseAll()
  })

  // ---- side controls -------------------------------------------------------

  root.addEventListener('click', (e) => {
    const act = e.target.dataset.act
    if (act === 'oct-') setOctave(store.view.octave - 1)
    else if (act === 'oct+') setOctave(store.view.octave + 1)
    else if (act === 'sustain') {
      actions.setSustain(!store.view.sustain)
      refresh()
    } else if (act === 'lock') {
      store.view.scaleLock = !store.view.scaleLock
      actions.releaseAll()
      store.emit('view')
    } else if (act === 'midi') connectMidi()
  })
  velEl.addEventListener('input', () => (store.view.velocity = Number(velEl.value)))
  rootEl.addEventListener('change', () => actions.setKey({ root: Number(rootEl.value) }))
  scaleEl.addEventListener('change', () => actions.setKey({ scale: scaleEl.value }))

  // ---- MIDI keyboards ------------------------------------------------------

  async function connectMidi() {
    if (!navigator.requestMIDIAccess) return actions.toast('This browser has no Web MIDI support.')
    try {
      const access = await navigator.requestMIDIAccess()
      const listen = () => {
        let count = 0
        for (const input of access.inputs.values()) {
          input.onmidimessage = onMidi
          count++
        }
        midiBtn.classList.toggle('is-on', count > 0)
        return count
      }
      access.onstatechange = listen
      const count = listen()
      actions.toast(count ? `MIDI: listening to ${count} input${count > 1 ? 's' : ''}.` : 'MIDI is on, but no keyboard is connected yet.')
    } catch {
      actions.toast('MIDI access was not allowed.')
    }
  }

  const midiDown = new Map() // key pressed → note sounded (they differ under scale lock)
  function onMidi({ data }) {
    if (!isActive()) return
    const [status, a, b] = data
    const type = status & 0xf0
    if (type === 0x90 && b > 0) {
      midiDown.set(a, fit(a))
      actions.noteOn(midiDown.get(a), b / 127)
    } else if (type === 0x80 || type === 0x90) {
      actions.noteOff(midiDown.get(a) ?? a)
      midiDown.delete(a)
    } else if (type === 0xb0 && a === 64) {
      actions.setSustain(b >= 64) // sustain pedal
      refresh()
    }
  }

  return { render, refresh, setDown, setPlaying }
}
