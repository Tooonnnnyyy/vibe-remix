// Sound design for the selected track's instrument. Every control edits the
// instrument's patch (plain data), so what you hear is always what the JSON
// at the bottom says — and that JSON can be edited directly for anything the
// sliders don't cover.

import { findTrack } from './model.js'
import { BUILTIN_PATCHES, FAMILIES, listPatches, resolvePatch } from './instruments.js'
import { esc, instrumentOptions } from './dom.js'

// [path in the patch, label, min, max, logarithmic?]
const CONTROLS = {
  synth: [
    ['gain', 'level', 0, 2],
    ['env.a', 'attack', 0.001, 2, true],
    ['env.d', 'decay', 0.01, 4, true],
    ['env.s', 'sustain', 0, 1],
    ['env.r', 'release', 0.01, 4, true],
    ['filter.freq', 'brightness', 100, 12000, true],
    ['filter.q', 'resonance', 0.1, 12],
    ['vibrato.depth', 'vibrato', 0, 80],
    ['vibrato.rate', 'vibrato speed', 1, 10],
    ['noise.gain', 'bow / breath', 0, 0.3]
  ],
  piano: [
    ['gain', 'level', 0, 2],
    ['bright', 'brightness', 0.3, 2],
    ['decay', 'ring', 0.3, 2.5],
    ['hammer', 'hammer noise', 0, 1.5],
    ['detune', 'string detune', 0, 4],
    ['env.r', 'damper', 0.03, 2, true]
  ],
  pluck: [
    ['gain', 'level', 0, 2],
    ['bright', 'brightness', 0.05, 1],
    ['decay', 'ring', 0.2, 3],
    ['damping', 'damping', 0.05, 0.5],
    ['pick', 'pluck position', 0.05, 0.5],
    ['env.r', 'release', 0.03, 2, true]
  ],
  drums: [['gain', 'level', 0, 2]],
  audio: [],
  strudel: [
    ['gain', 'level', 0, 2],
    ['env.r', 'release', 0.03, 2, true]
  ]
}

const ABOUT = {
  synth: 'Oscillators shaped by a filter, body resonances and an envelope.',
  piano: 'Struck-string model: stiff-string partials, each with its own decay.',
  pluck: 'Karplus–Strong: a burst of noise circulating in a tuned delay line.',
  drums: 'Synthesized kit. Each MIDI note is one drum (36 kick, 38 snare, 42 hat …).',
  strudel: 'Recorded samples from the Strudel library, downloaded on first use.',
  audio: 'A track for imported recordings. Its level is the track volume; each clip has its own level in the clip editor.'
}

// Effects on the track's channel, after the instrument: [key, label, min, max, logarithmic?, value when unset]
const EFFECTS = [
  ['filter.freq', 'filter cutoff', 80, 16000, true, 1200],
  ['drive', 'drive', 0, 1, false, 0],
  ['delay.mix', 'echo', 0, 1, false, 0],
  ['delay.time', 'echo time (beats)', 0.125, 2, false, 0.75],
  ['delay.feedback', 'echo repeats', 0, 0.85, false, 0.35]
]

const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj)
function set(obj, path, value) {
  const keys = path.split('.')
  const last = keys.pop()
  let o = obj
  for (const k of keys) o = o[k] ??= {}
  o[last] = value
}

const STEPS = 1000
const toSlider = (v, min, max, log) =>
  Math.round((log ? Math.log(Math.max(v, min) / min) / Math.log(max / min) : (v - min) / (max - min)) * STEPS)
const fromSlider = (s, min, max, log) => (log ? min * (max / min) ** (s / STEPS) : min + ((max - min) * s) / STEPS)
const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, ''))

// Write one effect setting, creating its group with sensible companions.
function setEffect(track, path, value) {
  const fx = (track.fx = { ...track.fx })
  if (path === 'drive') fx.drive = value
  else if (path === 'filter.freq') fx.filter = { type: 'lowpass', ...fx.filter, freq: value }
  else if (path.startsWith('delay.')) fx.delay = { mix: 0, time: 0.75, feedback: 0.35, ...fx.delay, [path.slice(6)]: value }
}

export function createInstrumentPanel(root, { store, actions }) {
  const track = () => findTrack(store.project, store.view.selectedTrackId)

  function render() {
    const t = track()
    if (!t) {
      root.innerHTML = `<p class="roll__empty">Select a track to shape its instrument.</p>`
      return
    }
    // Leave the panel alone while a control inside it is being used.
    if (root.contains(document.activeElement) && root.dataset.for === `${t.id}:${t.instrument}`) return
    root.dataset.for = `${t.id}:${t.instrument}`

    const patch = resolvePatch(store.project, t.instrument)
    const controls = CONTROLS[patch.model] ?? CONTROLS.synth
    const overridden = !!store.project.patches[t.instrument]
    const sliders = controls
      .map(([path, label, min, max, log]) => {
        const value = get(patch, path) ?? (path.endsWith('gain') && path !== 'noise.gain' ? 1 : min === 0 ? 0 : min)
        return `<label class="knob"><span class="knob__label">${esc(label)}</span>
          <input type="range" min="0" max="${STEPS}" value="${toSlider(value, min, max, log)}" data-path="${path}" data-min="${min}" data-max="${max}" data-log="${log ? 1 : ''}">
          <output>${fmt(value)}</output></label>`
      })
      .join('')

    root.innerHTML = `
      <div class="inst__head">
        <select class="inst__pick" aria-label="instrument">${instrumentOptions(listPatches(store.project), FAMILIES, t.instrument)}</select>
        <span class="inst__about">${esc(ABOUT[patch.model] ?? '')}</span>
        <span class="inst__actions">
          <button class="btn-s" data-act="clone" title="copy this sound into a new custom instrument for this track">save as new</button>
          ${overridden && BUILTIN_PATCHES[t.instrument] ? `<button class="btn-s" data-act="reset">reset to default</button>` : ''}
        </span>
      </div>
      <div class="inst__knobs">
        <label class="knob"><span class="knob__label">pan</span>
          <input type="range" min="-1" max="1" step="0.01" value="${t.pan}" data-track="pan"><output>${fmt(t.pan)}</output></label>
        <label class="knob"><span class="knob__label">reverb</span>
          <input type="range" min="0" max="1" step="0.01" value="${t.reverb}" data-track="reverb"><output>${fmt(t.reverb)}</output></label>
        ${sliders}
      </div>
      <div class="inst__fx">
        <span class="inst__fx-title">effects on this track</span>
        <label class="knob knob--pick"><span class="knob__label">filter</span>
          <select data-fx-filter aria-label="filter type">
            ${[['off', 'off'], ['lowpass', 'low-pass — darker, warmer'], ['highpass', 'high-pass — thinner, lighter']].map(([v, l]) => `<option value="${v}"${(t.fx?.filter?.type ?? 'off') === v ? ' selected' : ''}>${l}</option>`).join('')}
          </select><output></output></label>
        ${EFFECTS.map(([path, label, min, max, log, unset]) => {
          const value = get(t.fx, path) ?? unset
          return `<label class="knob"><span class="knob__label">${esc(label)}</span>
          <input type="range" min="0" max="${STEPS}" value="${toSlider(value, min, max, log)}" data-fx="${path}" data-min="${min}" data-max="${max}" data-log="${log ? 1 : ''}"${path === 'filter.freq' && !t.fx?.filter ? ' disabled' : ''}>
          <output>${fmt(value)}</output></label>`
        }).join('')}
      </div>
      <details class="inst__json">
        <summary>patch as JSON — edit anything (oscillators, harmonics, FM, formants …)</summary>
        <textarea spellcheck="false" aria-label="instrument patch as JSON">${esc(JSON.stringify(patch, null, 2))}</textarea>
        <div><button class="btn-s" data-act="apply-json">apply</button> <span class="roll__status inst__msg" role="status"></span></div>
      </details>`
  }

  root.addEventListener('input', (e) => {
    const el = e.target
    const t = track()
    if (!t || el.type !== 'range') return
    store.begin()
    let value
    if (el.dataset.track) {
      value = Number(el.value)
      t[el.dataset.track] = value
    } else if (el.dataset.fx) {
      value = Number(fromSlider(Number(el.value), Number(el.dataset.min), Number(el.dataset.max), !!el.dataset.log).toFixed(3))
      setEffect(t, el.dataset.fx, value)
    } else {
      value = fromSlider(Number(el.value), Number(el.dataset.min), Number(el.dataset.max), !!el.dataset.log)
      set(actions.ownPatch(t.instrument), el.dataset.path, Number(value.toFixed(4)))
    }
    el.nextElementSibling.textContent = fmt(value)
    store.emit('mix')
  })

  root.addEventListener('change', (e) => {
    const t = track()
    if (!t) return
    if (e.target.type === 'range') store.end('mix')
    else if ('fxFilter' in e.target.dataset) {
      const type = e.target.value
      store.change(() => {
        const fx = (t.fx = { ...t.fx })
        if (type === 'off') delete fx.filter
        else fx.filter = { type, freq: fx.filter?.freq ?? (type === 'lowpass' ? 1200 : 300) }
      })
      root.dataset.for = '' // the cutoff slider switches on or off
      render()
    }
    else if (e.target.classList.contains('inst__pick')) actions.setInstrument(t.id, e.target.value)
  })

  root.addEventListener('click', (e) => {
    const act = e.target.dataset.act
    const t = track()
    if (!act || !t) return
    root.dataset.for = ''
    if (act === 'clone') actions.clonePatch(t.id)
    else if (act === 'reset') actions.resetPatch(t.instrument)
    else if (act === 'apply-json') {
      const msg = root.querySelector('.inst__msg')
      try {
        const patch = JSON.parse(root.querySelector('.inst__json textarea').value)
        if (!patch || typeof patch !== 'object' || typeof patch.model !== 'string') throw new Error('a patch needs a "model"')
        actions.replacePatch(t.instrument, patch)
      } catch (err) {
        root.dataset.for = `${t.id}:${t.instrument}`
        msg.textContent = `not applied: ${err.message}`
        msg.classList.add('is-error')
      }
    }
  })

  return { render }
}
