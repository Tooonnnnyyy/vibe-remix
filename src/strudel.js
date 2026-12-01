// Granular Strudel setup — mirrors strudel.cc's own `packages/web/web.mjs`,
// but with @strudel/soundfonts enabled. We deliberately do NOT use the
// pre-bundled `@strudel/web` package: it inlines its own private copy of the
// audio engine, so `@strudel/soundfonts` (which imports from the standalone
// `@strudel/webaudio`) would register GM instruments into a different engine
// than the one patterns play through, and sounds like `gm_epiano1` would
// never resolve. Using the granular packages keeps a single shared engine.

import { Pattern, evalScope, setTime, evaluate as evaluateCode, noteToMidi, freqToMidi } from '@strudel/core'
import * as core from '@strudel/core'
import * as mini from '@strudel/mini'
import * as tonal from '@strudel/tonal'
import * as webaudio from '@strudel/webaudio'
import {
  initAudioOnFirstClick,
  registerSynthSounds,
  webaudioRepl,
  samples,
  aliasBank,
  getAudioContext,
  getSound
} from '@strudel/webaudio'
import { registerSoundfonts } from '@strudel/soundfonts'
import { transpiler } from '@strudel/transpiler'
import { miniAllStrings } from '@strudel/mini'

let repl
let initDone
let audioReady

// Load every Strudel function into the global scope (that's how `evaluate()`
// can resolve bare names like `note`, `s`, `stack`, `sine`, `setcps`, ...).
async function defaultPrebake() {
  const loadModules = evalScope(core, mini, tonal, webaudio, { hush, evaluate })
  await Promise.all([loadModules, registerSynthSounds(), registerSoundfonts()])
}

export function initStrudel(options = {}) {
  // Resolves once the first user gesture has resumed the AudioContext and the
  // AudioWorklet modules are loaded. We await it before every evaluate() so the
  // first click doesn't race the worklet loader (shape-processor, supersaw, …).
  audioReady = initAudioOnFirstClick()
  options.miniAllStrings !== false && miniAllStrings()
  const { prebake, ...replOptions } = options
  repl = webaudioRepl({ ...replOptions, transpiler })
  initDone = (async () => {
    await defaultPrebake()
    await prebake?.()
    return repl
  })()
  setTime(() => repl.scheduler.now())
  return initDone
}

Pattern.prototype.play = function () {
  if (!repl) {
    throw new Error('.play: no repl found. Have you called initStrudel?')
  }
  initDone.then(() => {
    repl.setPattern(this, true)
  })
  return this
}

export function hush() {
  repl.stop()
}

export async function evaluate(code, autoplay = true) {
  await audioReady
  return repl.evaluate(code, autoplay)
}

// Same default sound libraries the strudel.cc REPL ships with, so patterns
// can use piano, VCSL instruments, TR drum machines and GM soundfonts
// (gm_epiano1, etc.) in addition to dirt-samples.
export function startStrudel() {
  return initStrudel({
    prebake: () => {
      aliasBank('https://strudel.b-cdn.net/tidal-drum-machines-alias.json')
      return Promise.all([
        samples('github:tidalcycles/dirt-samples'),
        samples('https://strudel.b-cdn.net/piano.json', 'https://strudel.b-cdn.net/piano/'),
        samples('https://strudel.b-cdn.net/vcsl.json', 'https://strudel.b-cdn.net/VCSL/'),
        samples(
          'https://strudel.b-cdn.net/tidal-drum-machines.json',
          'https://strudel.b-cdn.net/tidal-drum-machines/machines/'
        )
      ])
    }
  })
}

// ---------------------------------------------------------------------------
// Bridges used by the studio
// ---------------------------------------------------------------------------

export { getAudioContext }

// Sample names → General MIDI drum notes, so `s("bd sd")` can drive a drum track.
const DRUM_SOUNDS = { bd: 36, kick: 36, rim: 37, sd: 38, sn: 38, cp: 39, hh: 42, ch: 42, oh: 46, lt: 41, mt: 45, ht: 48, cr: 49, rd: 51, cb: 56 }

function hapToMidi(value) {
  if (value == null) return null
  if (typeof value === 'number') return value
  if (typeof value === 'string') return noteToMidi(value)
  if (value.note != null) return typeof value.note === 'string' ? noteToMidi(value.note) : Number(value.note)
  if (value.freq != null) return freqToMidi(value.freq)
  if (typeof value.s === 'string' && DRUM_SOUNDS[value.s] != null) return DRUM_SOUNDS[value.s]
  if (typeof value.n === 'number') return 60 + value.n
  return null
}

/**
 * Run Strudel code without playing it and read the notes it would produce
 * between two beats. One Strudel cycle lasts `cycleBeats` beats. This is how
 * a "pattern clip" on the timeline gets its notes: the pattern supplies what
 * and when, the track's instrument supplies the sound.
 */
export async function patternToNotes(code, fromBeat, toBeat, cycleBeats = 4) {
  await initDone
  const { pattern } = await evaluateCode(code, transpiler)
  if (typeof pattern?.queryArc !== 'function') {
    throw new Error('the code must end with a pattern, e.g. note("c4 e4 g4")')
  }
  const notes = []
  for (const hap of pattern.queryArc(fromBeat / cycleBeats, toBeat / cycleBeats)) {
    if (!hap.hasOnset()) continue
    const midi = hapToMidi(hap.value)
    if (!Number.isFinite(midi)) continue
    const begin = Number(hap.whole.begin)
    const end = Number(hap.whole.end)
    const v = hap.value?.velocity ?? hap.value?.gain ?? 0.8
    notes.push({
      t: begin * cycleBeats,
      d: Math.max(0.03, (end - begin) * cycleBeats * (hap.value?.clip ?? hap.value?.legato ?? 1)),
      n: Math.round(midi),
      v: Math.min(1, Math.max(0.05, Number(v) || 0.8))
    })
    if (notes.length >= 5000) break
  }
  return notes
}

// Lets the studio's engine play Strudel's sampled sounds (piano samples, GM
// soundfonts) note by note. Strudel's own trigger functions return the audio
// node of the started sound; the engine plugs that into its own voice.
export const strudelBridge = {
  has: (sound) => !!getSound(sound),
  gainFor: (sound) => (sound.startsWith('gm_') ? 1.2 : 1.1),
  async trigger(sound, midi, time, hold = 30) {
    await initDone
    const entry = getSound(sound)
    if (!entry) throw new Error('sound is not loaded (offline?)')
    const ctx = getAudioContext()
    const value = () => ({ s: sound, note: midi, n: 0, duration: Math.max(0.05, hold), clip: 1 })
    let handle = await entry.onTrigger(Math.max(time, ctx.currentTime + 0.005), value(), () => {})
    // The sampler drops a note if its file was still downloading at the start
    // time. Now that the file is cached, start it right away instead.
    if (!handle) handle = await entry.onTrigger(ctx.currentTime + 0.005, value(), () => {})
    return handle
  },
  // Download the files for some notes ahead of time by starting them far in
  // the future, unconnected, and stopping them again.
  async preload(sound, midis) {
    await initDone
    const entry = getSound(sound)
    if (!entry) return
    const ctx = getAudioContext()
    await Promise.all(
      midis.map(async (midi) => {
        try {
          const handle = await entry.onTrigger(ctx.currentTime + 600, { s: sound, note: midi, n: 0, duration: 0.05, clip: 1 }, () => {})
          for (const source of handle?.nodes?.source ?? []) source.stop(0)
        } catch {
          /* missing file: the note will simply be silent */
        }
      })
    )
  }
}
