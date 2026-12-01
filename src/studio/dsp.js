// Instrument models that are cheaper to compute once into a buffer than to
// build out of live Web Audio nodes. Pure functions: (midi, sampleRate, params)
// → Float32Array. No Web Audio here, so they run (and are tested) in Node too.

import { clamp, midiToFreq } from './music.js'

function fadeOut(out, sampleRate, seconds = 0.03) {
  const n = Math.min(out.length, Math.floor(sampleRate * seconds))
  for (let i = 0; i < n; i++) out[out.length - 1 - i] *= i / n
}

function normalize(out, peak = 0.9) {
  let max = 0
  for (let i = 0; i < out.length; i++) {
    const a = Math.abs(out[i])
    if (a > max) max = a
  }
  if (max > 0) {
    const k = peak / max
    for (let i = 0; i < out.length; i++) out[i] *= k
  }
  return out
}

// Deterministic noise so a given note always renders the same samples.
function makeRandom(seed) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 4294967296
  }
}

/**
 * Piano string by additive synthesis.
 *
 * A struck string is a sum of partials that are (1) slightly sharp of the
 * harmonic series because the string is stiff — f_n = n·f0·√(1 + B·n²) — and
 * (2) each decaying at its own rate, high partials fastest. The hammer hits
 * about 1/8 along the string, which notches out every 8th partial. Mid and
 * high notes have two or three strings tuned a hair apart, which gives the
 * slow beating and the two-stage decay ("prompt" then "aftersound").
 */
export function renderPianoNote(midi, sampleRate, params = {}) {
  const { bright = 1, decay = 1, hammer = 0.5, detune = 1 } = params
  const f0 = midiToFreq(midi)
  const seconds = clamp(7 * 2 ** (-(midi - 28) / 20), 1, 7) * clamp(decay, 0.2, 3)
  const length = Math.floor(seconds * sampleRate)
  const out = new Float32Array(length)

  const B = 7.5e-5 * 2 ** (((midi - 21) / 12) * 0.9) // string stiffness
  const rolloff = 0.9 + ((midi - 21) / 87) * 0.9 - (clamp(bright, 0.2, 2) - 1) * 0.35
  const tau1 = seconds / 5.5 // time constant of the fundamental's prompt decay
  const strings = midi > 40 ? 2 : 1
  const cents = midi > 40 ? 0.7 * detune : 0
  const nyquist = sampleRate * 0.45

  for (let n = 1; n <= 48; n++) {
    const fn = n * f0 * Math.sqrt(1 + B * n * n)
    if (fn > nyquist) break
    const strike = 0.15 + 0.85 * Math.abs(Math.sin((Math.PI * n) / 8))
    const amp = strike / n ** rolloff
    if (amp < 1e-4) continue
    const tauFast = tau1 / (1 + 0.14 * (n - 1) ** 1.25)
    const kFast = Math.exp(-1 / (tauFast * sampleRate))
    const kSlow = Math.exp(-1 / (tauFast * 4 * sampleRate))
    const voices = n <= 6 ? strings : 1

    for (let v = 0; v < voices; v++) {
      const f = fn * 2 ** (((v === 0 ? -1 : 1) * (voices > 1 ? cents : 0)) / 1200)
      const w = (2 * Math.PI * f) / sampleRate
      // Recursive sine: y[k] = 2cos(w)·y[k-1] − y[k-2] — no Math.sin per sample.
      const c = 2 * Math.cos(w)
      let y1 = 0
      let y2 = -Math.sin(w)
      let eFast = (0.75 * amp) / voices
      let eSlow = (0.25 * amp) / voices
      for (let i = 0; i < length; i++) {
        const y = c * y1 - y2
        y2 = y1
        y1 = y
        const e = eFast + eSlow
        if (e < 2e-5) break
        out[i] += y * e
        eFast *= kFast
        eSlow *= kSlow
      }
    }
  }

  // Hammer thump: a few milliseconds of low-passed noise at the onset.
  if (hammer > 0) {
    const rand = makeRandom(midi * 7919)
    const n = Math.min(length, Math.floor(sampleRate * 0.04))
    const k = Math.exp(-1 / (0.006 * sampleRate))
    const a = clamp(1200 + midi * 40, 800, 6000) / sampleRate
    let lp = 0
    let e = 0.12 * hammer
    for (let i = 0; i < n; i++) {
      lp += a * (rand() * 2 - 1 - lp)
      out[i] += lp * e
      e *= k
    }
  }

  fadeOut(out, sampleRate)
  return normalize(out)
}

/**
 * Plucked string by the extended Karplus–Strong algorithm.
 *
 * A burst of noise circulates in a delay line one period long. Every trip
 * round it is averaged with its neighbour (a gentle low-pass, i.e. the string
 * losing its high harmonics first) and scaled down slightly (energy loss).
 * A first-order all-pass supplies the fractional part of the delay so every
 * note is in tune, and the excitation is comb-filtered to mimic where along
 * the string the finger plucks.
 */
export function renderPluckNote(midi, sampleRate, params = {}) {
  const { bright = 0.7, decay = 1, damping = 0.5, pick = 0.18 } = params
  const f0 = midiToFreq(midi)
  const t60 = clamp(6 * 2 ** (-(midi - 40) / 24), 0.6, 8) * clamp(decay, 0.1, 4)
  const length = Math.floor(Math.min(t60 * 1.15, 9) * sampleRate)
  const out = new Float32Array(length)

  const S = clamp(damping, 0.02, 0.5) // loop low-pass mix; also its delay in samples
  const period = sampleRate / f0
  let L = Math.floor(period - S)
  let frac = period - S - L
  if (frac < 0.1) {
    L -= 1
    frac += 1
  }
  if (L < 2) return out
  const C = (1 - frac) / (1 + frac) // all-pass coefficient for the fractional delay
  const rho = 10 ** (-3 / (f0 * t60)) // per-period loss for the wanted decay time

  // Excitation: one period of noise, tone-shaped and pick-position combed.
  const rand = makeRandom(midi * 104729)
  const ring = new Float32Array(L)
  const a = clamp(0.08 + bright * 0.9, 0.05, 1)
  let lp = 0
  for (let i = 0; i < L; i++) {
    lp += a * (rand() * 2 - 1 - lp)
    ring[i] = lp
  }
  const offset = Math.max(1, Math.round(clamp(pick, 0.02, 0.5) * L))
  const dry = Float32Array.from(ring)
  for (let i = 0; i < L; i++) ring[i] = dry[i] - dry[(i - offset + L) % L]

  let idx = 0
  let prev = 0
  let apIn = 0
  let apOut = 0
  for (let i = 0; i < length; i++) {
    const x = ring[idx]
    const low = (1 - S) * x + S * prev
    prev = x
    const ap = C * low + apIn - C * apOut
    apIn = low
    apOut = ap
    ring[idx] = ap * rho
    out[i] = x
    idx = idx + 1 === L ? 0 : idx + 1
  }

  fadeOut(out, sampleRate)
  return normalize(out)
}

// 16-bit PCM WAV file from per-channel Float32Arrays.
export function encodeWav(channels, sampleRate) {
  const numChannels = channels.length
  const frames = channels[0]?.length ?? 0
  const bytes = frames * numChannels * 2
  const buffer = new ArrayBuffer(44 + bytes)
  const view = new DataView(buffer)
  const text = (offset, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  text(0, 'RIFF')
  view.setUint32(4, 36 + bytes, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * numChannels * 2, true)
  view.setUint16(32, numChannels * 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, bytes, true)
  let p = 44
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = clamp(channels[c][i], -1, 1)
      view.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      p += 2
    }
  }
  return buffer
}
