import { describe, expect, it } from 'vitest'
import { detectKey, detectTempo, toMono, waveformPeaks } from '../src/studio/analysis.js'
import { midiToFreq } from '../src/studio/music.js'

const SR = 22050

// A drum loop: kick on the beat, a quieter hat on the off-beat, a little noise.
function drumLoop(bpm, seconds, { offset = 0, hats = true } = {}) {
  const out = new Float32Array(Math.floor(SR * seconds))
  let seed = 7
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  const beat = 60 / bpm
  const hit = (time, freq, decay, level, noisy) => {
    const start = Math.floor(time * SR)
    for (let i = 0; i < SR * 0.25 && start + i < out.length; i++) {
      const t = i / SR
      const tone = noisy ? rand() : Math.sin(2 * Math.PI * freq * t * (1 + 2 * Math.exp(-t * 40)))
      out[start + i] += tone * level * Math.exp(-t / decay)
    }
  }
  for (let t = offset; t < seconds; t += beat) {
    hit(t, 55, 0.08, 0.9, false)
    if (hats) hit(t + beat / 2, 0, 0.015, 0.25, true)
  }
  for (let i = 0; i < out.length; i++) out[i] += rand() * 0.004
  return out
}

// Chords as stacked sines with a few overtones, each lasting `beat` seconds.
function chords(progression, beat = 1, repeats = 6) {
  const out = new Float32Array(Math.floor(SR * beat * progression.length * repeats))
  let at = 0
  for (let r = 0; r < repeats; r++) {
    for (const chord of progression) {
      for (const midi of chord) {
        const f = midiToFreq(midi)
        for (let i = 0; i < SR * beat; i++) {
          const t = i / SR
          const env = Math.min(1, t * 40) * Math.exp(-t * 1.5)
          out[at + i] += env * 0.15 * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t) + 0.2 * Math.sin(6 * Math.PI * f * t))
        }
      }
      at += Math.floor(SR * beat)
    }
  }
  return out
}

describe('detectTempo', () => {
  it.each([72, 80, 97, 104, 120, 128, 140])('finds %i bpm in a drum loop', (bpm) => {
    const result = detectTempo(drumLoop(bpm, 40), SR)
    expect(result).not.toBeNull()
    expect(Math.abs(result.bpm - bpm)).toBeLessThanOrEqual(1)
  })

  it('reports a very fast track at half speed (a known limit)', () => {
    expect(Math.abs(detectTempo(drumLoop(174, 40), SR).bpm - 87)).toBeLessThanOrEqual(1)
  })

  it('finds the tempo without off-beat hats too', () => {
    expect(Math.abs(detectTempo(drumLoop(104, 40, { hats: false }), SR).bpm - 104)).toBeLessThanOrEqual(1)
  })

  it('reports where the beats fall', () => {
    for (const offset of [0, 0.13, 0.3]) {
      const { bpm, firstBeat } = detectTempo(drumLoop(120, 40, { offset }), SR)
      expect(bpm).toBe(120)
      // within 25 ms of a real kick, modulo the half-second beat
      const error = Math.abs(((firstBeat - offset + 0.25 + 5) % 0.5) - 0.25)
      expect(error, `offset ${offset}, got ${firstBeat}`).toBeLessThan(0.025)
    }
  })

  it('gives no answer for silence or a clip too short to tell', () => {
    expect(detectTempo(new Float32Array(SR * 20), SR)).toBeNull()
    expect(detectTempo(drumLoop(120, 2), SR)).toBeNull()
  })
})

describe('detectKey', () => {
  const triad = (root, minor = false) => [root, root + (minor ? 3 : 4), root + 7]

  it('hears C major in I–IV–V–I', () => {
    const key = detectKey(chords([triad(60), triad(65), triad(67), triad(60)]), SR)
    expect(key).toMatchObject({ root: 0, scale: 'major' })
    expect(key.confidence).toBeGreaterThan(0)
  })

  it('hears G major in I–vi–IV–V', () => {
    expect(detectKey(chords([triad(55), triad(64, true), triad(60), triad(62)]), SR)).toMatchObject({ root: 7, scale: 'major' })
  })

  it('hears A minor in i–iv–V–i', () => {
    expect(detectKey(chords([triad(57, true), triad(62, true), triad(64), triad(57, true)]), SR)).toMatchObject({ root: 9, scale: 'minor' })
  })

  it('gives no answer for silence or a clip that is too short', () => {
    expect(detectKey(new Float32Array(SR * 10), SR)).toBeNull()
    expect(detectKey(new Float32Array(500), SR)).toBeNull()
  })
})

describe('waveform helpers', () => {
  it('mixes channels down to mono', () => {
    const mono = toMono([Float32Array.from([1, 0, -1]), Float32Array.from([0, 0, -1])])
    expect([...mono]).toEqual([0.5, 0, -1])
    const single = Float32Array.from([0.2])
    expect(toMono([single])).toBe(single)
  })

  it('keeps one peak per slice, between 0 and 1', () => {
    const samples = new Float32Array(SR * 2)
    samples[100] = -0.8
    samples[SR + 5] = 3 // clipped input
    const peaks = waveformPeaks(samples, SR, 2)
    expect(peaks).toEqual([0.8, 0, 1, 0])
  })
})
