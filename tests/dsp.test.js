import { describe, expect, it } from 'vitest'
import { encodeWav, renderPianoNote, renderPluckNote } from '../src/studio/dsp.js'
import { midiToFreq } from '../src/studio/music.js'

const SR = 44100

// How far (in cents) the strongest frequency near the expected pitch is from
// it: correlate a windowed half second against sines 1 cent apart.
function centsOff(data, midi) {
  const from = Math.floor(0.05 * SR)
  const len = Math.floor(0.5 * SR)
  const target = midiToFreq(midi)
  let best = -Infinity
  let bestCents = 0
  for (let cents = -40; cents <= 40; cents++) {
    const w = (2 * Math.PI * target * 2 ** (cents / 1200)) / SR
    let re = 0
    let im = 0
    for (let i = 0; i < len; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / len)
      const x = data[from + i] * hann
      re += x * Math.cos(w * i)
      im += x * Math.sin(w * i)
    }
    const power = re * re + im * im
    if (power > best) {
      best = power
      bestCents = cents
    }
  }
  return bestCents
}

const peak = (data, a = 0, b = data.length) => {
  let max = 0
  for (let i = a; i < b; i++) max = Math.max(max, Math.abs(data[i]))
  return max
}

describe.each([
  ['piano', renderPianoNote],
  ['pluck', renderPluckNote]
])('%s model', (_name, render) => {
  it.each([33, 48, 60, 72, 84])('note %i is in tune, finite and within range', (midi) => {
    const data = render(midi, SR)
    expect(data.length).toBeGreaterThan(SR * 0.5)
    expect(data.every(Number.isFinite)).toBe(true)
    expect(peak(data)).toBeLessThanOrEqual(0.9001)
    expect(peak(data)).toBeGreaterThan(0.5)
    expect(Math.abs(centsOff(data, midi))).toBeLessThanOrEqual(6)
  })

  it('dies away instead of ending with a click', () => {
    const data = render(60, SR)
    expect(peak(data, data.length - 64)).toBeLessThan(0.01)
    expect(peak(data, 0, SR * 0.2)).toBeGreaterThan(peak(data, data.length - SR * 0.2) * 5)
  })

  it('renders the same samples every time', () => {
    expect(render(57, SR)).toEqual(render(57, SR))
  })
})

describe('model parameters', () => {
  it('a longer "ring" makes a longer piano note', () => {
    expect(renderPianoNote(60, SR, { decay: 2 }).length).toBeGreaterThan(renderPianoNote(60, SR, { decay: 1 }).length)
  })

  it('low notes ring longer than high ones', () => {
    expect(renderPianoNote(36, SR).length).toBeGreaterThan(renderPianoNote(84, SR).length)
    expect(renderPluckNote(40, SR).length).toBeGreaterThan(renderPluckNote(88, SR).length)
  })

  it('a brighter pluck has more high-frequency energy', () => {
    const roughness = (d) => {
      let sum = 0
      for (let i = 1; i < 4000; i++) sum += Math.abs(d[i] - d[i - 1])
      return sum
    }
    expect(roughness(renderPluckNote(52, SR, { bright: 1 }))).toBeGreaterThan(roughness(renderPluckNote(52, SR, { bright: 0.1 })) * 1.5)
  })
})

describe('encodeWav', () => {
  it('writes a 16-bit PCM header and interleaved, clipped samples', () => {
    const left = Float32Array.from([0, 0.5, -1, 2])
    const right = Float32Array.from([1, -0.5, 0, -2])
    const view = new DataView(encodeWav([left, right], 48000))
    const text = (o) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(o + i)))
    expect(text(0)).toBe('RIFF')
    expect(text(8)).toBe('WAVE')
    expect(view.getUint16(22, true)).toBe(2)
    expect(view.getUint32(24, true)).toBe(48000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(4 * 2 * 2)
    expect(view.byteLength).toBe(44 + 16)
    const samples = Array.from({ length: 8 }, (_, i) => view.getInt16(44 + i * 2, true))
    expect(samples).toEqual([0, 32767, 16383, -16384, -32768, 0, 32767, -32768])
  })
})
