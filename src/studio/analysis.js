// Listening to a recording: how fast is it, where do its beats fall, what key
// is it in, and what does its waveform look like. Pure functions over mono
// samples (Float32Array), so they run in tests and in the browser alike.
//
// These are estimates. Tempo is usually right for music with a steady beat;
// the key is the best match of 24 and is sometimes the "relative" key
// (C major for A minor) — which share the same notes, so scale lock still fits.

import { clamp } from './music.js'

const HOP = 256

// Stereo (or more) channels → one mono track.
export function toMono(channels) {
  if (channels.length === 1) return channels[0]
  const out = new Float32Array(channels[0].length)
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length
  return out
}

// A few numbers per second that draw the waveform: the peak in each slice.
export function waveformPeaks(samples, sampleRate, perSecond = 20) {
  const size = Math.max(1, Math.floor(sampleRate / perSecond))
  const peaks = []
  for (let start = 0; start < samples.length; start += size) {
    let max = 0
    const end = Math.min(samples.length, start + size)
    for (let i = start; i < end; i++) {
      const a = samples[i] < 0 ? -samples[i] : samples[i]
      if (a > max) max = a
    }
    peaks.push(Math.round(Math.min(1, max) * 100) / 100)
  }
  return peaks
}

/**
 * "Onset strength": how much louder each short frame is than the one before.
 * Drum hits and note starts show up as spikes; held sound shows up as nothing.
 * Loudness is the frame's RMS level, measured on the signal plus its
 * sample-to-sample difference so a hi-hat's tick registers as well as a bass
 * drum's thump — but stays smaller than it, which is what tells the beat from
 * the off-beat. The result is smoothed slightly so that a beat that falls
 * between two frames still lines up with itself a beat later.
 */
export function onsetEnvelope(samples, hop = HOP) {
  const frames = Math.floor(samples.length / hop)
  const raw = new Float32Array(frames)
  let previous = 0
  for (let f = 0; f < frames; f++) {
    const base = f * hop
    let energy = 0
    for (let i = 1; i < hop; i++) {
      const s = samples[base + i]
      const d = s - samples[base + i - 1]
      energy += s * s + d * d
    }
    const level = Math.sqrt(energy / hop)
    raw[f] = Math.max(0, level - previous)
    previous = level
  }
  const env = new Float32Array(frames)
  for (let f = 0; f < frames; f++) {
    env[f] = 0.4 * raw[f] + 0.24 * ((raw[f - 1] ?? 0) + (raw[f + 1] ?? 0)) + 0.06 * ((raw[f - 2] ?? 0) + (raw[f + 2] ?? 0))
  }
  return env
}

// The best a click track with this beat period (in frames) can line up with
// the onsets: for every possible starting offset, average the envelope at the
// clicks, and keep the best. Returns that average and the offset.
function pulseFit(env, period) {
  let best = { score: -Infinity, phase: 0 }
  for (let phase = 0; phase < period; phase++) {
    let sum = 0
    let n = 0
    for (let t = phase; t < env.length - 0.5; t += period, n++) sum += env[Math.round(t)]
    if (n && sum / n > best.score) best = { score: sum / n, phase }
  }
  return best
}

/**
 * Tempo in two steps.
 *
 * 1. Autocorrelation finds a pulse: slide the onset envelope against itself
 *    and see at which delay it lines up best. This is precise (to a hundredth
 *    of a bpm) but easily fooled about which pulse it found — syncopated
 *    music lines up just as well at 3/4 or 4/3 of the beat, and at half or
 *    double.
 * 2. So that pulse and its simple relatives (×2, ÷2, ×3/2, ×2/3, ×4/3, ×3/4)
 *    are each tried as a click track against the onsets, and the one whose
 *    clicks land on the most onset energy wins. Counting off-beats as beats
 *    dilutes a click track, so double speed loses unless the off-beats really
 *    are as strong as the beats.
 *
 * What is left is the tie between a tempo and half of it, settled by
 * preferring everyday tempos (centred on 100 bpm). The price: outside roughly
 * 70–140 a track may be reported an octave away (a 68 bpm ballad as 136, a
 * 174 bpm track as 87).
 *
 * @returns {{ bpm, firstBeat (seconds), confidence 0–1 } | null}
 */
export function detectTempo(samples, sampleRate, { minBpm = 55, maxBpm = 190 } = {}) {
  // Up to 90 seconds from early in the track is plenty and keeps this fast.
  const from = Math.min(Math.floor(sampleRate * 5), Math.max(0, samples.length - sampleRate * 30))
  const excerpt = samples.subarray(from, Math.min(samples.length, from + sampleRate * 90))
  const env = onsetEnvelope(excerpt)
  const rate = sampleRate / HOP
  if (env.length < rate * 4) return null
  let mean = 0
  for (const v of env) mean += v / env.length
  if (mean < 1e-5) return null // silence

  // Step 1: a pulse, by autocorrelation of the (mean-removed) envelope.
  const centred = Float32Array.from(env, (v) => v - mean)
  const maxLag = Math.ceil((rate * 60) / minBpm)
  const ac = new Float32Array(maxLag * 4 + 4)
  for (let lag = 1; lag < ac.length; lag++) {
    let sum = 0
    for (let i = lag; i < centred.length; i++) sum += centred[i] * centred[i - lag]
    ac[lag] = sum / (centred.length - lag)
  }
  const at = (x) => {
    const i = Math.floor(x)
    return i + 1 < ac.length ? ac[i] + (ac[i + 1] - ac[i]) * (x - i) : 0
  }
  // Agreement at 1, 2, 3 and 4 periods: the fourth is four times as sharp as the first.
  const agreement = (bpm) => {
    const period = (60 * rate) / bpm
    return at(period) + at(2 * period) + at(3 * period) + at(4 * period)
  }
  const argmax = (lo, hi, step) => {
    let best = lo
    let top = -Infinity
    for (let bpm = lo; bpm <= hi; bpm += step) {
      const value = agreement(bpm)
      if (value > top) {
        top = value
        best = bpm
      }
    }
    return top > 0 ? best : null
  }
  const rough = argmax(minBpm, maxBpm, 0.25)
  if (rough === null) return null
  const pulse = argmax(rough - 0.5, rough + 0.5, 0.01)

  // Step 2: which relative of that pulse is the beat?
  const prior = (bpm) => Math.exp(-0.5 * (Math.log2(bpm / 100) / 0.7) ** 2)
  let best = null
  let runnerUp = 0
  for (const ratio of [1, 2, 1 / 2, 3 / 2, 2 / 3, 4 / 3, 3 / 4]) {
    const bpm = pulse * ratio
    if (bpm < minBpm || bpm > maxBpm) continue
    const fit = pulseFit(env, (60 * rate) / bpm)
    const score = fit.score * prior(bpm)
    if (!best || score > best.score) {
      runnerUp = best?.score ?? 0
      best = { bpm, score, phase: fit.phase }
    } else if (score > runnerUp) runnerUp = score
  }
  if (!best) return null

  // The click track is a far sharper ruler than the autocorrelation was: over
  // a minute, a hundredth of a beat too long and the clicks drift off the
  // onsets. Use it to settle the exact tempo, and with it where the beats fall.
  for (let bpm = best.bpm - 0.4; bpm <= best.bpm + 0.4; bpm += 0.02) {
    const fit = pulseFit(env, (60 * rate) / bpm)
    if (fit.score * prior(bpm) > best.score) best = { bpm, score: fit.score * prior(bpm), phase: fit.phase }
  }

  let bpm = best.bpm
  if (Math.abs(bpm - Math.round(bpm)) < 0.3) bpm = Math.round(bpm) // produced music is nearly always a whole number
  else bpm = Math.round(bpm * 10) / 10
  const beatSeconds = 60 / bpm
  const { phase } = pulseFit(env, (60 * rate) / bpm) // the offset that goes with the tempo as reported
  // A hit shows up in the frame where the level rises, anywhere within it:
  // on average half a frame after that frame's start.
  const firstBeat = ((((from + (phase + 0.5) * HOP) / sampleRate) % beatSeconds) + beatSeconds) % beatSeconds
  return { bpm, firstBeat, confidence: clamp(1 - runnerUp / best.score, 0, 1) }
}

// In-place radix-2 FFT (length must be a power of two).
function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len
    const wRe = Math.cos(angle)
    const wIm = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let curRe = 1
      let curIm = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k
        const b = a + len / 2
        const tRe = re[b] * curRe - im[b] * curIm
        const tIm = re[b] * curIm + im[b] * curRe
        re[b] = re[a] - tRe
        im[b] = im[a] - tIm
        re[a] += tRe
        im[a] += tIm
        const next = curRe * wRe - curIm * wIm
        curIm = curRe * wIm + curIm * wRe
        curRe = next
      }
    }
  }
}

// How strongly each of the 12 note names tends to sound in a major and in a
// minor key (Krumhansl & Kessler's listener ratings), starting from the key note.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

function correlation(a, b) {
  const meanA = a.reduce((s, v) => s + v, 0) / a.length
  const meanB = b.reduce((s, v) => s + v, 0) / b.length
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - meanA) * (b[i] - meanB)
    da += (a[i] - meanA) ** 2
    db += (b[i] - meanB) ** 2
  }
  return da && db ? num / Math.sqrt(da * db) : 0
}

/**
 * Key by pitch-class profile: measure how much of each of the 12 note names
 * the recording contains (a "chroma" histogram, from short spectra), then find
 * which of the 24 major and minor keys that histogram resembles most.
 *
 * @returns {{ root 0–11, scale 'major'|'minor', confidence 0–1 } | null}
 */
export function detectKey(samples, sampleRate) {
  // Notes live below ~2 kHz: thin the signal to about 11 kHz first.
  const step = Math.max(1, Math.floor(sampleRate / 11025))
  const rate = sampleRate / step
  const from = Math.min(Math.floor(sampleRate * 5), Math.max(0, samples.length - sampleRate * 30))
  const end = Math.min(samples.length, from + sampleRate * 120)
  const thin = new Float32Array(Math.floor((end - from) / step))
  for (let i = 0; i < thin.length; i++) {
    let sum = 0
    for (let k = 0; k < step; k++) sum += samples[from + i * step + k]
    thin[i] = sum / step
  }
  const N = 4096
  if (thin.length < N) return null
  const window = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
  // Which note name each spectrum bin belongs to (C2 to C7).
  const binPc = new Int8Array(N / 2).fill(-1)
  for (let bin = 1; bin < N / 2; bin++) {
    const freq = (bin * rate) / N
    if (freq < 65 || freq > 2100) continue
    const midi = 69 + 12 * Math.log2(freq / 440)
    if (Math.abs(midi - Math.round(midi)) < 0.35) binPc[bin] = ((Math.round(midi) % 12) + 12) % 12
  }
  const chroma = new Float64Array(12)
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  const frame = new Float64Array(12)
  for (let start = 0; start + N <= thin.length; start += N / 2) {
    for (let i = 0; i < N; i++) {
      re[i] = thin[start + i] * window[i]
      im[i] = 0
    }
    fft(re, im)
    frame.fill(0)
    let total = 0
    for (let bin = 1; bin < N / 2; bin++) {
      if (binPc[bin] < 0) continue
      const mag = Math.hypot(re[bin], im[bin])
      frame[binPc[bin]] += mag
      total += mag
    }
    // Every moment counts the same, loud or quiet.
    if (total > 1e-6) for (let pc = 0; pc < 12; pc++) chroma[pc] += frame[pc] / total
  }
  if (!chroma.some((v) => v > 0)) return null

  const scores = []
  for (let root = 0; root < 12; root++) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(i + root) % 12])
    scores.push({ root, scale: 'major', score: correlation(rotated, MAJOR_PROFILE) })
    scores.push({ root, scale: 'minor', score: correlation(rotated, MINOR_PROFILE) })
  }
  scores.sort((a, b) => b.score - a.score)
  const [best, second] = scores
  return { root: best.root, scale: best.scale, confidence: clamp((best.score - second.score) * 5 + best.score * 0.5, 0, 1) }
}
