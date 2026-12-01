// The playable keyboard: mouse / touch on the drawn keys, the computer
// keyboard (A W S E D F … like a piano's white and black keys), and any
// MIDI keyboard plugged into the machine.

import { KEY_LABELS, KEY_MAP, clamp, isBlackKey, midiToName } from './music.js'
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
      </div>
      <label class="keys__row"><span class="keys__label">velocity</span>
        <input class="keys__vel" type="range" min="0.1" max="1" step="0.01" title="how hard the keys are struck (C / V)"></label>
      <div class="keys__row">
        <button class="btn-s" data-act="sustain" aria-pressed="false" title="hold notes after the key is lifted">sustain</button>
        <button class="btn-s" data-act="midi" title="use a connected MIDI keyboard">midi in</button>
      </div>
    </div>
    <div class="keys__board" role="group" aria-label="piano keyboard"></div>`
  const board = root.querySelector('.keys__board')
  const instEl = root.querySelector('.keys__inst')
  const octEl = root.querySelector('.keys__oct')
  const velEl = root.querySelector('.keys__vel')
  const sustainBtn = root.querySelector('[data-act="sustain"]')
  const midiBtn = root.querySelector('[data-act="midi"]')

  let low = 48
  const keyEls = new Map()
  const lowFor = (octave) => (octave + 1) * 12 - 12 // one octave below the computer-key octave

  function render() {
    const { view } = store
    low = lowFor(view.octave)
    const high = low + OCTAVES * 12
    const base = (view.octave + 1) * 12
    const whites = []
    for (let m = low; m <= high; m++) if (!isBlackKey(m)) whites.push(m)
    const w = 100 / whites.length
    let html = ''
    whites.forEach((m, i) => {
      const hint = KEY_LABELS[m - base] ?? ''
      html += `<div class="key key--white" data-midi="${m}" style="left:${i * w}%;width:${w}%">
        <span class="key__hint">${esc(hint)}</span><span class="key__name">${m % 12 === 0 ? midiToName(m) : ''}</span></div>`
    })
    whites.forEach((m, i) => {
      if (m + 1 > high || !isBlackKey(m + 1)) return
      const hint = KEY_LABELS[m + 1 - base] ?? ''
      html += `<div class="key key--black" data-midi="${m + 1}" style="left:${(i + 1) * w - w * 0.3}%;width:${w * 0.6}%">
        <span class="key__hint">${esc(hint)}</span></div>`
    })
    board.innerHTML = html
    keyEls.clear()
    for (const el of board.children) keyEls.set(Number(el.dataset.midi), el)
    refresh()
  }

  // The cheap part: labels and control states, without rebuilding the keys.
  function refresh() {
    const { view } = store
    octEl.textContent = `C${view.octave}`
    if (document.activeElement !== velEl) velEl.value = view.velocity
    sustainBtn.setAttribute('aria-pressed', view.sustain)
    sustainBtn.classList.toggle('is-on', view.sustain)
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
    render()
  }

  // ---- pointer: press, slide across keys, lift ------------------------------

  const pointers = new Map() // pointerId → midi
  const keyAt = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.key')
    if (!el || !board.contains(el)) return null
    // Lower on the key = harder hit, like striking nearer the front edge.
    const rect = el.getBoundingClientRect()
    const depth = clamp((e.clientY - rect.top) / rect.height, 0, 1)
    return { midi: Number(el.dataset.midi), velocity: clamp(store.view.velocity * (0.55 + 0.6 * depth), 0.05, 1) }
  }
  board.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    board.setPointerCapture(e.pointerId)
    const key = keyAt(e)
    if (!key) return
    pointers.set(e.pointerId, key.midi)
    actions.noteOn(key.midi, key.velocity)
  })
  board.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return
    const key = keyAt(e)
    const current = pointers.get(e.pointerId)
    if (!key || key.midi === current) return
    actions.noteOff(current)
    pointers.set(e.pointerId, key.midi)
    actions.noteOn(key.midi, key.velocity)
  })
  const lift = (e) => {
    if (!pointers.has(e.pointerId)) return
    actions.noteOff(pointers.get(e.pointerId))
    pointers.delete(e.pointerId)
  }
  board.addEventListener('pointerup', lift)
  board.addEventListener('pointercancel', lift)
  board.addEventListener('lostpointercapture', lift)

  // ---- computer keyboard ---------------------------------------------------

  const keysDown = new Map() // event.code → midi (so an octave change mid-press still releases the right note)
  window.addEventListener('keydown', (e) => {
    if (!isActive() || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return
    if (e.code in KEY_MAP) {
      e.preventDefault()
      const midi = (store.view.octave + 1) * 12 + KEY_MAP[e.code]
      keysDown.set(e.code, midi)
      actions.noteOn(midi, store.view.velocity)
    } else if (e.code === 'KeyZ') setOctave(store.view.octave - 1)
    else if (e.code === 'KeyX') setOctave(store.view.octave + 1)
    else if (e.code === 'KeyC' || e.code === 'KeyV') {
      store.view.velocity = clamp(store.view.velocity + (e.code === 'KeyV' ? 0.1 : -0.1), 0.1, 1)
      velEl.value = store.view.velocity
    }
  })
  window.addEventListener('keyup', (e) => {
    if (!keysDown.has(e.code)) return
    actions.noteOff(keysDown.get(e.code))
    keysDown.delete(e.code)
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
    } else if (act === 'midi') connectMidi()
  })
  velEl.addEventListener('input', () => (store.view.velocity = Number(velEl.value)))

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

  function onMidi({ data }) {
    if (!isActive()) return
    const [status, a, b] = data
    const type = status & 0xf0
    if (type === 0x90 && b > 0) actions.noteOn(a, b / 127)
    else if (type === 0x80 || type === 0x90) actions.noteOff(a)
    else if (type === 0xb0 && a === 64) {
      actions.setSustain(b >= 64) // sustain pedal
      refresh()
    }
  }

  return { render, refresh, setDown, setPlaying }
}
