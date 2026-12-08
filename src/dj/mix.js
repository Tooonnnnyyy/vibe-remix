// The arithmetic of DJ mixing, kept free of audio and screen code so it can be
// tested: crossfader curves, the one-knob filter, tempo sync, key matching,
// and the transitions that a single button performs.
//
// Numbers follow Mixxx where it documents them: EQ bands split at 246 Hz and
// 2.5 kHz, a filter knob that is neutral in the middle, echo timed in beats.

export const EQ_LOW_HZ = 246
export const EQ_HIGH_HZ = 2500
export const KILL_DB = -40 // "kill": the band is effectively gone
export const TEMPO_RANGE = 0.08 // the tempo fader moves ±8%
export const LOOP_SIZES = [0.5, 1, 2, 4, 8, 16] // beats

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** Crossfader position −1 (all A) … +1 (all B) → equal-power gains. */
export function crossfade(position) {
  const x = (clamp(position, -1, 1) + 1) / 2
  return { a: Math.cos((x * Math.PI) / 2), b: Math.sin((x * Math.PI) / 2) }
}

/**
 * One-knob filter, −1 … +1. Centre is neutral; left sweeps a low-pass down
 * (darker), right sweeps a high-pass up (thinner). Both on a log scale.
 */
export function filterKnob(value) {
  const v = clamp(value, -1, 1)
  if (Math.abs(v) < 0.03) return { type: 'off', freq: 0 }
  if (v < 0) return { type: 'lowpass', freq: 20000 * (120 / 20000) ** -v }
  return { type: 'highpass', freq: 20 * (8000 / 20) ** v }
}

/** EQ knob −1 … +1 → decibels: full cut is a kill, full boost is +6 dB. */
export const eqDb = (value) => (value >= 0 ? clamp(value, 0, 1) * 6 : -(clamp(-value, 0, 1) ** 2) * -KILL_DB)

/**
 * The playback rate that makes a deck play at `targetBpm`. Halves or doubles
 * the target when that is the nearer tempo (a 70 bpm track against 140).
 * Returns null when the tempo is unknown or out of the fader's reach.
 */
export function syncRate(ownBpm, targetBpm, range = TEMPO_RANGE) {
  if (!(ownBpm > 0) || !(targetBpm > 0)) return null
  const rate = [targetBpm, targetBpm * 2, targetBpm / 2].map((bpm) => bpm / ownBpm).sort((a, b) => Math.abs(Math.log(a)) - Math.abs(Math.log(b)))[0]
  return Math.abs(rate - 1) <= range + 1e-9 ? rate : null
}

/** Seconds from `position` back to the beat just before it (beat grid from firstBeat and bpm). */
export function beatPhase(position, bpm, firstBeat = 0) {
  const beat = 60 / bpm
  return (((position - firstBeat) % beat) + beat) % beat
}

/** Where to move `position` so its beat lines up with the other deck's (the shortest way). */
export function alignedPosition(position, own, other) {
  const beat = 60 / own.bpm
  // Each deck's progress through its current beat, as a fraction, must match.
  const mine = beatPhase(position, own.bpm, own.firstBeat) / beat
  const theirs = beatPhase(other.position, other.bpm, other.firstBeat) / (60 / other.bpm)
  let shift = theirs - mine
  if (shift > 0.5) shift -= 1
  if (shift < -0.5) shift += 1
  return Math.max(0, position + shift * beat)
}

/** Snap a position to the nearest beat. */
export function quantize(position, bpm, firstBeat = 0) {
  if (!(bpm > 0)) return position
  const beat = 60 / bpm
  return Math.max(0, firstBeat + Math.round((position - firstBeat) / beat) * beat)
}

// ---- keys ------------------------------------------------------------------

// Camelot wheel: a number 1–12 and A (minor) or B (major). Index = pitch class.
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1]
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10]

export function camelot(key) {
  if (!key || !Number.isInteger(key.root)) return null
  const minor = key.scale === 'minor'
  return { number: (minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[key.root], letter: minor ? 'A' : 'B' }
}
export const camelotText = (key) => {
  const c = camelot(key)
  return c ? `${c.number}${c.letter}` : '—'
}

/** Do two keys mix well? Same code, a neighbour on the wheel, or the relative major/minor. */
export function keysMatch(a, b) {
  const x = camelot(a)
  const y = camelot(b)
  if (!x || !y) return null
  if (x.letter === y.letter) {
    const gap = Math.abs(x.number - y.number)
    return gap === 0 || gap === 1 || gap === 11
  }
  return x.number === y.number
}

// ---- one-button transitions ------------------------------------------------

export const TRANSITIONS = {
  fade: 'Fade — one track down as the other comes up',
  bass: 'Bass swap — blend in without bass, then swap the bass on the downbeat',
  filter: 'Filter fade — the old track thins out while the new one comes in',
  echo: 'Echo out — the old track trails off in echoes; the new one starts on the beat',
  cut: 'Cut — switch on the next beat'
}

/**
 * The state of the mix at `t` (0 … 1) through a transition from one deck to
 * the other. `from` and `to` describe each side: { level, low, filter, echo }.
 * level and echo are 0–1, low is an EQ knob (−1 kill … 0 flat), filter is the
 * filter knob. The crossfader follows `cross` (0 = all `from`, 1 = all `to`).
 */
export function transitionAt(kind, t) {
  const x = clamp(t, 0, 1)
  const ease = x * x * (3 - 2 * x)
  const flat = { level: 1, low: 0, filter: 0, echo: 0 }
  switch (kind) {
    case 'bass': {
      // First half: the new track rises with its bass cut. At the midpoint
      // (a downbeat) the bass changes hands. Second half: the old track fades.
      const swapped = x >= 0.5
      return {
        cross: swapped ? 0.5 + (x - 0.5) : x, // linear through the middle
        from: { ...flat, low: swapped ? -1 : 0 },
        to: { ...flat, low: swapped ? 0 : -1 }
      }
    }
    case 'filter':
      return { cross: ease, from: { ...flat, filter: x * 0.85 }, to: flat }
    case 'echo':
      // Echo opens over the first third; the old track's own level then drops
      // while its echoes ring on, and the new track is in from the midpoint.
      return { cross: x < 0.5 ? 0.5 * (x / 0.5) ** 2 : 0.5 + (x - 0.5), from: { ...flat, echo: clamp(x * 3, 0, 1), level: x < 0.34 ? 1 : clamp(1 - (x - 0.34) / 0.3, 0, 1) }, to: flat }
    case 'cut':
      return { cross: x > 0 ? 1 : 0, from: flat, to: flat }
    default:
      return { cross: ease, from: flat, to: flat }
  }
}

/** How long a transition lasts, in seconds, for a number of bars at a tempo. */
export const transitionSeconds = (bars, bpm, beatsPerBar = 4) => (bars * beatsPerBar * 60) / (bpm > 0 ? bpm : 120)

/** m:ss for a deck clock. */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
