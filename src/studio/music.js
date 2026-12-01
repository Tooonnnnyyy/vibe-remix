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

// ---------------------------------------------------------------------------
// Keys, scales and chords — the theory the app applies so the player need not.
// A "key" is { root: 0–11 (C = 0), scale: name }.
// ---------------------------------------------------------------------------

export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  blues: [0, 3, 5, 6, 7, 10]
}

export const SCALE_LABELS = {
  major: 'major · bright',
  minor: 'minor · moody',
  pentatonic: 'pentatonic · always fits',
  minorPentatonic: 'minor pentatonic · bluesy',
  dorian: 'dorian · jazzy',
  blues: 'blues'
}

export const DEFAULT_KEY = { root: 0, scale: 'major' }

// Chords need seven notes to stack thirds on; five- and six-note scales
// borrow them from the full scale they are cut from.
const PARENT = { pentatonic: 'major', minorPentatonic: 'minor', blues: 'minor' }
export const parentScale = (scale) => PARENT[scale] ?? (SCALES[scale] ? scale : 'major')
export const isMinorKey = (key) => SCALES[parentScale(key.scale)][2] === 3

const intervalsOf = (key) => SCALES[key.scale] ?? SCALES.major

export function inScale(midi, key) {
  return intervalsOf(key).includes(mod12(midi - key.root))
}

// Nearest note of the scale; when two are equally near, the lower one.
export function snapToScale(midi, key) {
  for (let d = 0; d < 7; d++) {
    if (inScale(midi - d, key)) return midi - d
    if (inScale(midi + d, key)) return midi + d
  }
  return midi
}

// The n-th note of the scale counted up from the key's root above `baseC`
// (a MIDI C). Degree 0 is the root; degrees past the top carry on upwards.
export function degreeToMidi(key, degree, baseC = 60) {
  const intervals = intervalsOf(key)
  const octave = Math.floor(degree / intervals.length)
  const step = ((degree % intervals.length) + intervals.length) % intervals.length
  return baseC + key.root + octave * 12 + intervals[step]
}

// Every note of the scale between two MIDI numbers, low to high.
export function scaleRange(key, lo, hi) {
  const out = []
  for (let m = lo; m <= hi; m++) if (inScale(m, key)) out.push(m)
  return out
}

// A chord built on a scale degree by stacking every other scale note
// (root, third, fifth, …). Returned as semitones above the key's root.
export function chordTones(key, degree, size = 3) {
  const intervals = SCALES[parentScale(key.scale)]
  return Array.from({ length: size }, (_, i) => {
    const d = degree + i * 2
    return intervals[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7)
  })
}

// Keys written with flats (F major, D minor, …) name their black notes Bb, Eb
// and so on; the others use sharps.
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
const FLAT_KEYS = { major: [5, 10, 3, 8, 1], minor: [2, 7, 0, 5, 10, 3] }
export const KEY_NAMES = ['C', 'C# / Db', 'D', 'D# / Eb', 'E', 'F', 'F# / Gb', 'G', 'G# / Ab', 'A', 'A# / Bb', 'B']

export function noteNameIn(key, midi) {
  const flats = FLAT_KEYS[isMinorKey(key) ? 'minor' : 'major'].includes(mod12(key.root))
  return (flats ? FLAT_NAMES : NOTE_NAMES)[mod12(midi)]
}

export function chordName(key, degree) {
  const [root, third, fifth] = chordTones(key, degree)
  const quality = { '4,7': '', '3,7': 'm', '3,6': '°', '4,8': '+' }[`${third - root},${fifth - root}`] ?? ''
  return noteNameIn(key, key.root + root) + quality
}

// The chord's notes placed as close as possible to `center`, so moving from
// one chord to the next shifts each finger as little as it can.
export function voiceChord(key, degree, center = 60, size = 3) {
  return chordTones(key, degree, size)
    .map((semis) => {
      const pc = mod12(key.root + semis)
      let midi = Math.round((center - pc) / 12) * 12 + pc
      if (midi - center > 6) midi -= 12
      return midi
    })
    .sort((a, b) => a - b)
}

// Home-row keys in order: with scale lock on they are do-re-mi, left to right.
export const HOME_ROW = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote']
export const HOME_LABELS = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'"]
