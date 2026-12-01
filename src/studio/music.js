// Small music-theory helpers shared by the studio modules. Pure functions only.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

const mod12 = (n) => ((n % 12) + 12) % 12

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export const midiToFreq = (midi) => 440 * 2 ** ((midi - 69) / 12)

export const freqToMidi = (freq) => 69 + 12 * Math.log2(freq / 440)

export const midiToName = (midi) => NOTE_NAMES[mod12(midi)] + (Math.floor(midi / 12) - 1)

export const isBlackKey = (midi) => [1, 3, 6, 8, 10].includes(mod12(midi))

const LETTERS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }

// 'c4', 'C#4', 'eb3', 'f##2' → midi number. Octave defaults to 3 like Strudel.
export function nameToMidi(name) {
  const m = /^([a-gA-G])([#bs]*)(-?\d+)?$/.exec(String(name).trim())
  if (!m) return null
  let semis = LETTERS[m[1].toLowerCase()]
  for (const acc of m[2]) semis += acc === 'b' ? -1 : 1
  const octave = m[3] === undefined ? 3 : Number(m[3])
  return (octave + 1) * 12 + semis
}

// Round to the nearest grid line. A grid of 0 means "no snapping".
export function snap(value, grid) {
  if (!(grid > 0)) return value
  return Math.round(value / grid) * grid
}

export function snapFloor(value, grid) {
  if (!(grid > 0)) return value
  return Math.floor(value / grid + 1e-9) * grid
}

export function snapCeil(value, grid) {
  if (!(grid > 0)) return value
  return Math.ceil(value / grid - 1e-9) * grid
}

// Beat position → "bar.beat.sixteenth" (all 1-based), the way DAWs print it.
export function formatPosition(beat, beatsPerBar = 4) {
  const b = Math.max(0, beat)
  const bar = Math.floor(b / beatsPerBar)
  const inBar = b - bar * beatsPerBar
  const whole = Math.floor(inBar + 1e-9)
  const sixteenth = Math.floor((inBar - whole) * 4 + 1e-9)
  return `${bar + 1}.${whole + 1}.${sixteenth + 1}`
}

export function formatSeconds(seconds) {
  const s = Math.max(0, seconds)
  const m = Math.floor(s / 60)
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`
}

// Computer keyboard → semitone offset from the current base octave's C.
// Uses KeyboardEvent.code so the layout is the same on AZERTY, QWERTZ, etc.
export const KEY_MAP = {
  KeyA: 0,
  KeyW: 1,
  KeyS: 2,
  KeyE: 3,
  KeyD: 4,
  KeyF: 5,
  KeyT: 6,
  KeyG: 7,
  KeyY: 8,
  KeyH: 9,
  KeyU: 10,
  KeyJ: 11,
  KeyK: 12,
  KeyO: 13,
  KeyL: 14,
  KeyP: 15,
  Semicolon: 16,
  Quote: 17
}

export const KEY_LABELS = Object.fromEntries(
  Object.entries(KEY_MAP).map(([code, offset]) => [
    offset,
    code === 'Semicolon' ? ';' : code === 'Quote' ? "'" : code.replace('Key', '')
  ])
)
