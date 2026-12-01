// Instrument definitions ("patches"). An instrument is data, not code: the
// engine reads a patch and builds the sound from it, so a patch can be edited
// live, saved inside a project, or written by hand as JSON.
//
// model: 'synth'   — oscillators → filter → body resonances → envelope
//        'piano'   — additive struck-string model (see dsp.js)
//        'pluck'   — Karplus–Strong plucked string (see dsp.js)
//        'drums'   — synthesized drum kit, one sound per MIDI note
//        'strudel' — a sampled sound from the Strudel library (needs network)
//
// Synth patch fields (all optional):
//   osc[]     { wave | partials[], ratio, detune (cents), gain }
//   fm        { ratio, index, decay, sustain }      frequency modulation of every osc
//   noise     { gain, type, freq, q, decay }        decay omitted = sustained (bow, breath)
//   filter    { type, freq, q, keyTrack, velTrack, envAmount (octaves), envDecay }
//   formants[]{ freq, q, gain (dB) }                fixed resonances of the instrument body
//   env       { a, d, s, r }                        seconds, sustain 0–1
//   vibrato   { rate (Hz), depth (cents), delay, fade }

export const BUILTIN_PATCHES = {
  piano: {
    name: 'Piano',
    family: 'keys',
    model: 'piano',
    gain: 1,
    bright: 1,
    decay: 1,
    hammer: 0.5,
    detune: 1,
    env: { r: 0.22 }
  },
  epiano: {
    name: 'Electric Piano',
    family: 'keys',
    model: 'synth',
    gain: 1.1,
    osc: [{ wave: 'sine', gain: 1 }],
    fm: { ratio: 1, index: 1.5, decay: 0.7, sustain: 0.12 },
    filter: { type: 'lowpass', freq: 3200, q: 0.5, keyTrack: 0.4, velTrack: 1 },
    env: { a: 0.003, d: 1.8, s: 0.2, r: 0.3 }
  },
  organ: {
    name: 'Organ',
    family: 'keys',
    model: 'synth',
    gain: 0.75,
    osc: [
      { partials: [1, 0.8, 0.5, 0.35, 0, 0.25, 0, 0.18], gain: 0.8 },
      { wave: 'sine', ratio: 0.5, gain: 0.5 }
    ],
    env: { a: 0.008, d: 0.02, s: 1, r: 0.06 },
    vibrato: { rate: 6.4, depth: 6, delay: 0, fade: 0.05 }
  },
  bells: {
    name: 'Bells',
    family: 'keys',
    model: 'synth',
    gain: 0.9,
    osc: [{ wave: 'sine', gain: 1 }],
    fm: { ratio: 3.5, index: 3.2, decay: 1.4, sustain: 0.05 },
    env: { a: 0.002, d: 2.6, s: 0, r: 1.2 }
  },
  violin: {
    name: 'Violin',
    family: 'strings',
    model: 'synth',
    gain: 1,
    // A bowed string moves in a sawtooth; the wooden body then colours it.
    osc: [
      { wave: 'sawtooth', gain: 0.6 },
      { wave: 'sawtooth', detune: 5, gain: 0.25 }
    ],
    noise: { gain: 0.035, type: 'bandpass', freq: 3200, q: 0.8 },
    filter: { type: 'lowpass', freq: 4200, q: 0.6, keyTrack: 0.35, velTrack: 0.8 },
    formants: [
      { freq: 290, q: 3, gain: 5 },
      { freq: 530, q: 3.5, gain: 4 },
      { freq: 2700, q: 2, gain: 6 }
    ],
    env: { a: 0.07, d: 0.2, s: 0.85, r: 0.16 },
    vibrato: { rate: 5.6, depth: 26, delay: 0.22, fade: 0.3 }
  },
  cello: {
    name: 'Cello',
    family: 'strings',
    model: 'synth',
    gain: 1.1,
    osc: [
      { wave: 'sawtooth', gain: 0.6 },
      { wave: 'sawtooth', detune: -4, gain: 0.25 }
    ],
    noise: { gain: 0.03, type: 'bandpass', freq: 1800, q: 0.8 },
    filter: { type: 'lowpass', freq: 2400, q: 0.6, keyTrack: 0.35, velTrack: 0.8 },
    formants: [
      { freq: 175, q: 3, gain: 5 },
      { freq: 300, q: 3, gain: 4 },
      { freq: 1500, q: 2, gain: 5 }
    ],
    env: { a: 0.09, d: 0.25, s: 0.85, r: 0.22 },
    vibrato: { rate: 5.2, depth: 20, delay: 0.25, fade: 0.35 }
  },
  strings: {
    name: 'String Ensemble',
    family: 'strings',
    model: 'synth',
    gain: 0.9,
    osc: [
      { wave: 'sawtooth', detune: -9, gain: 0.4 },
      { wave: 'sawtooth', gain: 0.4 },
      { wave: 'sawtooth', detune: 8, gain: 0.4 }
    ],
    filter: { type: 'lowpass', freq: 3000, q: 0.5, keyTrack: 0.3, velTrack: 0.6 },
    formants: [{ freq: 450, q: 1.5, gain: 3 }],
    env: { a: 0.22, d: 0.4, s: 0.9, r: 0.5 },
    vibrato: { rate: 5.3, depth: 10, delay: 0.3, fade: 0.5 }
  },
  flute: {
    name: 'Flute',
    family: 'winds',
    model: 'synth',
    gain: 0.8,
    osc: [{ partials: [1, 0.36, 0.13, 0.06, 0.02], gain: 0.9 }],
    noise: { gain: 0.06, type: 'bandpass', freq: 2600, q: 1.2 },
    filter: { type: 'lowpass', freq: 3600, q: 0.5, keyTrack: 0.5 },
    env: { a: 0.06, d: 0.12, s: 0.9, r: 0.12 },
    vibrato: { rate: 5, depth: 10, delay: 0.3, fade: 0.3 }
  },
  clarinet: {
    name: 'Clarinet',
    family: 'winds',
    model: 'synth',
    gain: 0.75,
    // A closed tube sounds mostly the odd harmonics.
    osc: [{ partials: [1, 0.04, 0.55, 0.03, 0.28, 0.02, 0.14, 0.01, 0.07], gain: 0.9 }],
    noise: { gain: 0.015, type: 'bandpass', freq: 2000, q: 1 },
    filter: { type: 'lowpass', freq: 2800, q: 0.6, keyTrack: 0.4, velTrack: 0.6 },
    env: { a: 0.04, d: 0.1, s: 0.9, r: 0.1 }
  },
  trumpet: {
    name: 'Trumpet',
    family: 'winds',
    model: 'synth',
    gain: 0.9,
    // Brass gets brighter as it gets louder: the filter opens with velocity and at the attack.
    osc: [{ wave: 'sawtooth', gain: 0.8 }],
    filter: { type: 'lowpass', freq: 1100, q: 1.2, keyTrack: 0.5, velTrack: 1.6, envAmount: 1.6, envDecay: 0.25 },
    formants: [
      { freq: 1200, q: 2, gain: 4 },
      { freq: 2300, q: 2.5, gain: 3 }
    ],
    env: { a: 0.035, d: 0.15, s: 0.82, r: 0.12 },
    vibrato: { rate: 5.5, depth: 10, delay: 0.35, fade: 0.3 }
  },
  guitar: {
    name: 'Guitar',
    family: 'plucked',
    model: 'pluck',
    gain: 1,
    bright: 0.6,
    decay: 1,
    damping: 0.5,
    pick: 0.18,
    env: { r: 0.12 }
  },
  harp: {
    name: 'Harp',
    family: 'plucked',
    model: 'pluck',
    gain: 1,
    bright: 0.35,
    decay: 1.4,
    damping: 0.4,
    pick: 0.33,
    env: { r: 0.6 }
  },
  bass: {
    name: 'Bass',
    family: 'synth',
    model: 'synth',
    gain: 1.2,
    osc: [
      { wave: 'sawtooth', gain: 0.6 },
      { wave: 'square', ratio: 0.5, gain: 0.35 }
    ],
    filter: { type: 'lowpass', freq: 420, q: 3, keyTrack: 0.3, velTrack: 0.8, envAmount: 2.6, envDecay: 0.2 },
    env: { a: 0.004, d: 0.25, s: 0.65, r: 0.1 }
  },
  lead: {
    name: 'Synth Lead',
    family: 'synth',
    model: 'synth',
    gain: 0.7,
    osc: [
      { wave: 'square', gain: 0.5 },
      { wave: 'sawtooth', detune: 7, gain: 0.5 }
    ],
    filter: { type: 'lowpass', freq: 2600, q: 2, keyTrack: 0.5, velTrack: 0.8, envAmount: 1, envDecay: 0.3 },
    env: { a: 0.01, d: 0.12, s: 0.7, r: 0.15 },
    vibrato: { rate: 5.5, depth: 14, delay: 0.25, fade: 0.2 }
  },
  pad: {
    name: 'Warm Pad',
    family: 'synth',
    model: 'synth',
    gain: 0.75,
    osc: [
      { wave: 'sawtooth', detune: -11, gain: 0.4 },
      { wave: 'sawtooth', detune: 9, gain: 0.4 },
      { wave: 'triangle', ratio: 0.5, gain: 0.3 }
    ],
    filter: { type: 'lowpass', freq: 1500, q: 0.8, keyTrack: 0.3, envAmount: 1, envDecay: 2 },
    env: { a: 0.6, d: 0.8, s: 0.85, r: 1.4 }
  },
  drums: {
    name: 'Drum Kit',
    family: 'drums',
    model: 'drums',
    gain: 1
  },

  // A track that holds imported recordings. It has no instrument of its own.
  audio: { name: 'Audio', family: 'audio', model: 'audio', gain: 1 },

  // Recorded instruments from the Strudel sound library. More lifelike than
  // the models above, but each one is downloaded on first use.
  'piano-sampled': { name: 'Grand Piano', family: 'sampled', model: 'strudel', sound: 'piano', gain: 1, env: { r: 0.3 } },
  'violin-sampled': { name: 'Violin', family: 'sampled', model: 'strudel', sound: 'gm_violin', gain: 1, env: { r: 0.2 } },
  'cello-sampled': { name: 'Cello', family: 'sampled', model: 'strudel', sound: 'gm_cello', gain: 1, env: { r: 0.25 } },
  'strings-sampled': {
    name: 'String Ensemble',
    family: 'sampled',
    model: 'strudel',
    sound: 'gm_string_ensemble_1',
    gain: 1,
    env: { r: 0.4 }
  },
  'flute-sampled': { name: 'Flute', family: 'sampled', model: 'strudel', sound: 'gm_flute', gain: 1, env: { r: 0.15 } },
  'trumpet-sampled': { name: 'Trumpet', family: 'sampled', model: 'strudel', sound: 'gm_trumpet', gain: 1, env: { r: 0.15 } },
  'guitar-sampled': {
    name: 'Nylon Guitar',
    family: 'sampled',
    model: 'strudel',
    sound: 'gm_acoustic_guitar_nylon',
    gain: 1,
    env: { r: 0.2 }
  },
  'choir-sampled': { name: 'Choir', family: 'sampled', model: 'strudel', sound: 'gm_choir_aahs', gain: 1, env: { r: 0.4 } }
}

export const FAMILIES = [
  ['keys', 'Keys'],
  ['strings', 'Strings'],
  ['winds', 'Winds & Brass'],
  ['plucked', 'Plucked'],
  ['synth', 'Synth'],
  ['drums', 'Drums'],
  ['sampled', 'Sampled (downloads)'],
  ['audio', 'Recordings'],
  ['custom', 'Custom']
]

// General MIDI percussion numbers the drum model knows how to play.
export const DRUM_NAMES = {
  35: 'Kick 2',
  36: 'Kick',
  37: 'Rim',
  38: 'Snare',
  39: 'Clap',
  40: 'Snare 2',
  41: 'Tom Lo',
  42: 'Hat Closed',
  43: 'Tom Lo 2',
  44: 'Hat Pedal',
  45: 'Tom Mid',
  46: 'Hat Open',
  47: 'Tom Mid 2',
  48: 'Tom Hi',
  49: 'Crash',
  50: 'Tom Hi 2',
  51: 'Ride',
  56: 'Cowbell'
}

// A project may override a built-in patch or add its own under any id.
export function resolvePatch(project, id) {
  return project?.patches?.[id] ?? BUILTIN_PATCHES[id] ?? BUILTIN_PATCHES.piano
}

export function listPatches(project) {
  const all = { ...BUILTIN_PATCHES, ...(project?.patches ?? {}) }
  return Object.entries(all).map(([id, patch]) => ({
    id,
    name: patch.name ?? id,
    family: BUILTIN_PATCHES[id] ? BUILTIN_PATCHES[id].family : 'custom',
    model: patch.model
  }))
}
