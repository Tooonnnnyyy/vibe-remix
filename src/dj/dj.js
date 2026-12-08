// DJ mode: two decks and a mixer, for mixing the recordings already in the
// project (imported files, microphone takes, song previews). Built for people
// who have never DJed: SYNC lines the tempos and beats up, and one button
// performs a whole transition. The manual controls are all there too, on the
// keys DJ software uses (Mixxx's layout).

import { Deck } from './deck.js'
import { LOOP_SIZES, TEMPO_RANGE, TRANSITIONS, alignedPosition, camelotText, clock, crossfade, keysMatch, syncRate, transitionAt, transitionSeconds } from './mix.js'
import { esc, isTyping } from '../studio/dom.js'
import { track } from '../analytics.js'

const SIDES = ['a', 'b']
// Mixxx's default keyboard layout, deck A / deck B.
const KEYS = {
  KeyD: ['a', 'play'], KeyL: ['b', 'play'],
  KeyF: ['a', 'cue'], Semicolon: ['b', 'cue'],
  Digit1: ['a', 'sync'], Digit6: ['b', 'sync'],
  KeyQ: ['a', 'loop'], KeyU: ['b', 'loop'],
  KeyW: ['a', 'halve'], KeyI: ['b', 'halve'],
  KeyE: ['a', 'double'], KeyO: ['b', 'double'],
  KeyA: ['a', 'back'], KeyJ: ['b', 'back'],
  KeyS: ['a', 'forward'], KeyK: ['b', 'forward'],
  KeyB: ['a', 'kill'], KeyN: ['b', 'kill'],
  KeyZ: ['a', 'hot0'], KeyX: ['a', 'hot1'], KeyC: ['a', 'hot2'], KeyV: ['a', 'hot3'],
  KeyM: ['b', 'hot0'], Comma: ['b', 'hot1'], Period: ['b', 'hot2'], Slash: ['b', 'hot3']
}

export function initDj(root, { ctx, out, getAssets, getBuffer, isActive }) {
  const decks = { a: new Deck(ctx, out), b: new Deck(ctx, out) }
  const loopSize = { a: 4, b: 4 }
  let cross = -1 // crossfader: −1 all A … +1 all B
  let auto = null // a transition in progress: { kind, from, to, start, seconds }
  let note = null // a message that stays until the next load

  const knob = (side, name, label, min, max, value) =>
    `<label class="dj__knob"><span>${label}</span><input type="range" min="${min}" max="${max}" step="0.01" value="${value}" data-side="${side}" data-knob="${name}"></label>`

  const deckHtml = (side) => `
    <section class="dj__deck" data-deck="${side}" aria-label="deck ${side.toUpperCase()}">
      <header class="dj__head">
        <span class="dj__badge">${side.toUpperCase()}</span>
        <select class="dj__load" data-side="${side}" aria-label="track on deck ${side.toUpperCase()}"></select>
      </header>
      <div class="dj__info"><span class="dj__bpm">— bpm</span><span class="dj__key">—</span><span class="dj__time">0:00 / 0:00</span></div>
      <canvas class="dj__wave" width="600" height="64" data-side="${side}" aria-label="waveform — click to jump"></canvas>
      <div class="dj__row">
        <button class="btn-s btn-s--play" type="button" data-side="${side}" data-do="play" title="play / pause (${side === 'a' ? 'D' : 'L'})">▶</button>
        <button class="btn-s" type="button" data-side="${side}" data-do="cue" title="cue: while playing, go back to the cue point; while stopped, set it here (${side === 'a' ? 'F' : ';'})">cue</button>
        <button class="btn-s btn-s--magic" type="button" data-side="${side}" data-do="sync" title="match the other deck's tempo and line the beats up (${side === 'a' ? '1' : '6'})">sync</button>
        <button class="btn-s" type="button" data-side="${side}" data-do="back" title="nudge back (${side === 'a' ? 'A' : 'J'})">◂</button>
        <button class="btn-s" type="button" data-side="${side}" data-do="forward" title="nudge forward (${side === 'a' ? 'S' : 'K'})">▸</button>
        <label class="dj__tempo"><span>tempo</span><input type="range" min="${-TEMPO_RANGE}" max="${TEMPO_RANGE}" step="0.001" value="0" data-side="${side}" data-knob="tempo"><output>0.0%</output></label>
      </div>
      <div class="dj__row">
        <span class="dj__label">loop</span>
        <button class="btn-s" type="button" data-side="${side}" data-do="halve" title="halve the loop (${side === 'a' ? 'W' : 'I'})">÷2</button>
        <button class="btn-s dj__loop" type="button" data-side="${side}" data-do="loop" aria-pressed="false" title="loop from here; press again to release (${side === 'a' ? 'Q' : 'U'})">4 beats</button>
        <button class="btn-s" type="button" data-side="${side}" data-do="double" title="double the loop (${side === 'a' ? 'E' : 'O'})">×2</button>
        <span class="dj__label">hot cues</span>
        ${[0, 1, 2, 3].map((i) => `<button class="btn-s dj__hot" type="button" data-side="${side}" data-do="hot${i}" title="empty: remember this spot · set: jump to it · shift+click: clear (${(side === 'a' ? 'ZXCV' : 'M,./')[i]})">${i + 1}</button>`).join('')}
      </div>
      <div class="dj__knobs">
        ${knob(side, 'high', 'high', -1, 1, 0)}${knob(side, 'mid', 'mid', -1, 1, 0)}${knob(side, 'low', 'low', -1, 1, 0)}
        ${knob(side, 'filter', 'filter', -1, 1, 0)}${knob(side, 'echo', 'echo', 0, 1, 0)}${knob(side, 'level', 'level', 0, 1, 0.85)}
      </div>
    </section>`

  root.innerHTML = `
    <div class="dj">
      ${deckHtml('a')}
      <section class="dj__mixer" aria-label="mixer">
        <h2 class="dj__title">Mix</h2>
        <p class="dj__hint" id="dj-hint"></p>
        <label class="dj__field"><span>transition</span>
          <select id="dj-kind">${Object.entries(TRANSITIONS).map(([id, text]) => `<option value="${id}">${esc(text)}</option>`).join('')}</select></label>
        <label class="dj__field"><span>over</span>
          <select id="dj-bars"><option value="4">4 bars</option><option value="8" selected>8 bars</option><option value="16">16 bars</option></select></label>
        <button class="btn-s btn-s--magic dj__go" id="dj-go" type="button" title="sync the other deck, start it, and mix across (T)">✨ mix to the other deck</button>
        <progress class="dj__progress" id="dj-progress" max="1" value="0" hidden aria-label="transition progress"></progress>
        <label class="dj__cross"><span>A</span><input id="dj-cross" type="range" min="-1" max="1" step="0.01" value="-1" aria-label="crossfader"><span>B</span></label>
        <p class="dj__keys">D / L play · F / ; cue · 1 / 6 sync · Q / U loop · Z X C V / M , . / hot cues · G / H crossfader · B / N bass kill · T mix</p>
      </section>
      ${deckHtml('b')}
    </div>`

  const $ = (sel) => root.querySelector(sel)
  const part = (side, sel) => root.querySelector(`[data-deck="${side}"] ${sel}`)
  const other = (side) => (side === 'a' ? 'b' : 'a')

  // ---- loading ---------------------------------------------------------------

  function fillLoaders() {
    const assets = getAssets()
    for (const side of SIDES) {
      const select = part(side, '.dj__load')
      const current = decks[side].meta?.id ?? ''
      select.innerHTML =
        `<option value="">${assets.length ? 'choose a track…' : 'no recordings yet'}</option>` +
        assets.map((a) => `<option value="${esc(a.id)}"${a.id === current ? ' selected' : ''}>${esc(a.name)}${a.bpm ? ` · ${Math.round(a.bpm)} bpm` : ''}</option>`).join('')
    }
    $('#dj-hint').textContent = assets.length
      ? hintText()
      : 'Nothing to mix yet. Add recordings in the studio (+ audio, 🎤 mic) or put a song on a track from the songs tab, then come back.'
  }

  function say(text) {
    note = text
    $('#dj-hint').textContent = text
  }

  function hintText() {
    const [a, b] = [decks.a.meta, decks.b.meta]
    if (!a || !b) return 'Load a track on each deck, press play on one, then “mix to the other deck”.'
    const match = keysMatch(a.key, b.key)
    const tempo = a.bpm && b.bpm ? (syncRate(b.bpm, a.bpm) ? 'tempos are close enough to sync' : 'tempos are far apart — a cut or echo out will sound cleaner than a long blend') : 'one tempo is unknown, so sync is off for it'
    return `${match === null ? 'Key unknown for one track' : match ? 'These keys go well together' : 'These keys clash a little — keep the overlap short'}; ${tempo}.`
  }

  function load(side, id) {
    const meta = getAssets().find((a) => a.id === id)
    const buffer = meta && getBuffer(id)
    if (!buffer) return
    decks[side].load(buffer, meta)
    note = null
    part(side, '[data-knob="tempo"]').value = 0
    drawWave(side)
    render()
    track('dj_load', { deck: side })
  }

  // ---- drawing ---------------------------------------------------------------

  function drawWave(side) {
    const canvas = part(side, '.dj__wave')
    const g = canvas.getContext('2d')
    const { width: w, height: h } = canvas
    const deck = decks[side]
    const style = getComputedStyle(root)
    g.clearRect(0, 0, w, h)
    const peaks = deck.meta?.peaks ?? []
    g.fillStyle = style.getPropertyValue('--muted') || '#888'
    for (let x = 0; x < w; x++) {
      const p = peaks.length ? peaks[Math.floor((x / w) * peaks.length)] : 0
      const bar = Math.max(1, p * h)
      g.fillRect(x, (h - bar) / 2, 1, bar)
    }
    if (!deck.duration) return
    const at = (seconds) => (seconds / deck.duration) * w
    if (deck.loop) {
      g.fillStyle = 'rgba(120, 200, 255, 0.25)'
      g.fillRect(at(deck.loop.start), 0, Math.max(2, at(deck.loop.end) - at(deck.loop.start)), h)
    }
    g.fillStyle = style.getPropertyValue('--accent-2') || '#7ad4ff'
    deck.hotCues.forEach((cue) => cue !== null && g.fillRect(at(cue), 0, 2, h))
    g.fillStyle = style.getPropertyValue('--rec') || '#ff6b6b'
    g.fillRect(at(deck.cue), 0, 1, h)
    g.fillStyle = style.getPropertyValue('--fg') || '#fff'
    g.fillRect(at(deck.position()), 0, 2, h)
  }

  function render() {
    for (const side of SIDES) {
      const deck = decks[side]
      part(side, '[data-do="play"]').textContent = deck.playing ? '❚❚' : '▶'
      part(side, '[data-do="play"]').classList.toggle('is-on', deck.playing)
      part(side, '.dj__bpm').textContent = deck.bpm ? `${deck.bpm.toFixed(1)} bpm` : '— bpm'
      part(side, '.dj__key').textContent = deck.meta ? `key ${camelotText(deck.meta.key)}` : '—'
      part(side, '.dj__time').textContent = `${clock(deck.position())} / ${clock(deck.duration)}`
      part(side, '.dj__tempo output').textContent = `${((deck.rate - 1) * 100).toFixed(1)}%`
      const loop = part(side, '.dj__loop')
      loop.textContent = `${loopSize[side]} beat${loopSize[side] === 1 ? '' : 's'}`
      loop.classList.toggle('is-on', !!deck.loop)
      loop.setAttribute('aria-pressed', !!deck.loop)
      deck.hotCues.forEach((cue, i) => part(side, `[data-do="hot${i}"]`).classList.toggle('is-on', cue !== null))
      for (const input of root.querySelectorAll(`[data-deck="${side}"] [data-knob]`)) {
        if (input.dataset.knob !== 'tempo' && document.activeElement !== input) input.value = deck.knobs[input.dataset.knob]
      }
    }
    if (document.activeElement !== $('#dj-cross')) $('#dj-cross').value = cross
    if (!note && getAssets().length) $('#dj-hint').textContent = hintText()
  }

  // ---- actions ---------------------------------------------------------------

  function setCross(value) {
    cross = Math.min(1, Math.max(-1, value))
    const gains = crossfade(cross)
    decks.a.setCross(gains.a)
    decks.b.setCross(gains.b)
  }

  function sync(side) {
    const deck = decks[side]
    const lead = decks[other(side)]
    if (!deck.meta?.bpm || !lead.bpm) return false
    const rate = syncRate(deck.meta.bpm, lead.bpm)
    if (rate === null) return false
    deck.setRate(rate)
    part(side, '[data-knob="tempo"]').value = rate - 1
    if (deck.playing && lead.playing) {
      deck.seek(alignedPosition(deck.position(), { bpm: deck.meta.bpm, firstBeat: deck.meta.firstBeat ?? 0 }, { position: lead.position(), bpm: lead.meta.bpm, firstBeat: lead.meta.firstBeat ?? 0 }))
    }
    return true
  }

  function resizeLoop(side, factor) {
    const sizes = LOOP_SIZES
    const next = sizes[Math.min(sizes.length - 1, Math.max(0, sizes.indexOf(loopSize[side]) + factor))]
    const active = !!decks[side].loop
    if (active) decks[side].toggleLoop(loopSize[side]) // release at the old size
    loopSize[side] = next
    if (active) decks[side].toggleLoop(next)
  }

  function act(side, name, { shift = false } = {}) {
    const deck = decks[side]
    if (!deck.buffer) return
    if (name === 'play') deck.toggle()
    else if (name === 'cue') deck.pressCue()
    else if (name === 'sync') sync(side) || say('Sync needs a known tempo on both decks, within the tempo fader’s reach (±8%).')
    else if (name === 'back') deck.playing ? deck.nudge(-1) : deck.seek(deck.position() - 60 / (deck.meta.bpm || 120))
    else if (name === 'forward') deck.playing ? deck.nudge(1) : deck.seek(deck.position() + 60 / (deck.meta.bpm || 120))
    else if (name === 'loop') deck.toggleLoop(loopSize[side]) || say('Loops follow the beat, and this track has no steady beat detected.')
    else if (name === 'halve') resizeLoop(side, -1)
    else if (name === 'double') resizeLoop(side, 1)
    else if (name === 'kill') deck.set('low', deck.knobs.low <= -0.99 ? 0 : -1)
    else if (name.startsWith('hot')) shift ? deck.clearHotCue(Number(name[3])) : deck.pressHotCue(Number(name[3]))
    render()
  }

  // One button: bring the other deck in, in time, and take this one out.
  function startTransition() {
    if (auto) return
    const from = decks.a.playing && (!decks.b.playing || cross <= 0) ? 'a' : decks.b.playing ? 'b' : null
    if (!from) return void say('Press play on one deck first; the mix goes from the playing deck to the other.')
    const to = other(from)
    if (!decks[to].buffer) return void say(`Load a track on deck ${to.toUpperCase()} first.`)
    const kind = $('#dj-kind').value
    const bars = Number($('#dj-bars').value)
    for (const k of ['low', 'mid', 'high', 'filter', 'echo']) decks[to].set(k, 0)
    decks[to].set('level', 0.85)
    if (!decks[to].playing) decks[to].play()
    const synced = sync(to)
    const seconds = kind === 'cut' ? 60 / (decks[from].bpm || 120) : transitionSeconds(bars, decks[from].bpm)
    auto = { kind, from, to, start: ctx.currentTime, seconds, baseLevel: decks[from].knobs.level }
    $('#dj-progress').hidden = false
    say(`${TRANSITIONS[kind].split(' — ')[0]} to deck ${to.toUpperCase()}${synced ? ', in sync' : ' (tempos not synced)'}…`)
    track('dj_transition', { kind, bars, synced })
  }

  function stepTransition() {
    const t = Math.min(1, (ctx.currentTime - auto.start) / auto.seconds)
    const state = transitionAt(auto.kind, t)
    const { from, to } = auto
    setCross(from === 'a' ? -1 + 2 * state.cross : 1 - 2 * state.cross)
    decks[from].set('low', state.from.low)
    decks[from].set('filter', state.from.filter)
    decks[from].set('echo', state.from.echo)
    decks[from].set('level', auto.baseLevel * state.from.level)
    decks[to].set('low', state.to.low)
    $('#dj-progress').value = t
    if (t < 1) return
    // Done: the old deck stops and its controls go back to neutral, ready to be the next one in.
    const done = auto
    auto = null
    $('#dj-progress').hidden = true
    decks[done.from].pause()
    setTimeout(() => {
      for (const k of ['low', 'filter', 'echo']) decks[done.from].set(k, 0)
      decks[done.from].set('level', done.baseLevel)
      render()
    }, done.kind === 'echo' ? 2500 : 0) // let the echoes ring out first
    say(`Deck ${done.to.toUpperCase()} is playing. Load the next track on deck ${done.from.toUpperCase()}.`)
  }

  // ---- events ----------------------------------------------------------------

  root.addEventListener('click', (e) => {
    const button = e.target.closest('[data-do]')
    if (button) return act(button.dataset.side, button.dataset.do, { shift: e.shiftKey })
    if (e.target.id === 'dj-go') return startTransition()
    const wave = e.target.closest('.dj__wave')
    if (wave && decks[wave.dataset.side].duration) {
      const box = wave.getBoundingClientRect()
      decks[wave.dataset.side].seek(((e.clientX - box.left) / box.width) * decks[wave.dataset.side].duration)
    }
  })

  root.addEventListener('input', (e) => {
    const input = e.target
    if (input.id === 'dj-cross') return setCross(Number(input.value))
    const { side, knob: name } = input.dataset
    if (!side || !name) return
    if (name === 'tempo') decks[side].setRate(1 + Number(input.value))
    else decks[side].set(name, Number(input.value))
    render()
  })

  root.addEventListener('change', (e) => {
    if (e.target.classList.contains('dj__load')) {
      load(e.target.dataset.side, e.target.value)
      e.target.blur()
    } else if (e.target instanceof HTMLSelectElement) e.target.blur()
  })

  // A double-click puts a knob back to its resting place.
  root.addEventListener('dblclick', (e) => {
    const input = e.target.closest('[data-knob]')
    if (!input) return
    const rest = input.dataset.knob === 'level' ? 0.85 : 0
    input.value = rest
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

  window.addEventListener('keydown', (e) => {
    if (!isActive() || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
    if (e.code === 'KeyG' || e.code === 'KeyH') setCross(cross + (e.code === 'KeyG' ? -0.1 : 0.1))
    else if (e.code === 'KeyT') startTransition()
    else if (KEYS[e.code]) act(KEYS[e.code][0], KEYS[e.code][1], { shift: e.shiftKey })
    else return
    e.preventDefault()
    render()
  })

  function frame() {
    requestAnimationFrame(frame)
    if (auto) {
      stepTransition()
      if (isActive()) render() // show the knobs and the crossfader moving by themselves
    }
    if (!isActive()) return
    for (const side of SIDES) {
      drawWave(side)
      part(side, '.dj__time').textContent = `${clock(decks[side].position())} / ${clock(decks[side].duration)}`
      const playing = decks[side].playing
      const button = part(side, '[data-do="play"]')
      if (button.classList.contains('is-on') !== playing) render()
    }
  }

  setCross(-1)
  fillLoaders()
  render()
  requestAnimationFrame(frame)

  return {
    decks,
    refresh: fillLoaders,
    stop() {
      // Leaving the tab keeps the music going only if a deck is playing on purpose; nothing to do.
    },
    load,
    act,
    startTransition,
    setCross,
    get cross() {
      return cross
    },
    get auto() {
      return auto
    }
  }
}
