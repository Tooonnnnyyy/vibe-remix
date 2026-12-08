import { describe, expect, it } from 'vitest'
import { alignedPosition, beatPhase, camelotText, clock, crossfade, eqDb, filterKnob, keysMatch, quantize, syncRate, transitionAt, transitionSeconds } from '../src/dj/mix.js'

const near = (a, b, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps)

describe('crossfader', () => {
  it('is all A at the left, all B at the right, and equal power in between', () => {
    expect(crossfade(-1)).toEqual({ a: 1, b: expect.closeTo(0, 9) })
    near(crossfade(1).a, 0)
    near(crossfade(1).b, 1)
    for (const x of [-0.6, 0, 0.3]) near(crossfade(x).a ** 2 + crossfade(x).b ** 2, 1)
    near(crossfade(0).a, Math.SQRT1_2)
    expect(crossfade(5)).toEqual(crossfade(1))
  })
})

describe('filter knob and EQ', () => {
  it('is neutral in the middle, darker to the left, thinner to the right', () => {
    expect(filterKnob(0).type).toBe('off')
    expect(filterKnob(0.01).type).toBe('off')
    const left = [filterKnob(-0.2), filterKnob(-0.6), filterKnob(-1)]
    expect(left.every((f) => f.type === 'lowpass')).toBe(true)
    expect(left[0].freq).toBeGreaterThan(left[1].freq)
    near(left[2].freq, 120, 1e-3)
    const right = [filterKnob(0.2), filterKnob(1)]
    expect(right.every((f) => f.type === 'highpass')).toBe(true)
    expect(right[0].freq).toBeLessThan(right[1].freq)
    near(right[1].freq, 8000, 1e-3)
  })

  it('kills a band at full cut and boosts gently', () => {
    expect(eqDb(0)).toBe(0)
    expect(eqDb(-1)).toBe(-40)
    expect(eqDb(1)).toBe(6)
    expect(eqDb(-0.5)).toBe(-10)
  })
})

describe('tempo sync', () => {
  it('gives the rate that matches the other deck', () => {
    near(syncRate(120, 126), 1.05)
    near(syncRate(128, 124), 124 / 128)
  })

  it('matches half and double tempos', () => {
    near(syncRate(70, 140), 1)
    near(syncRate(150, 76), 152 / 150)
  })

  it('declines when the tempos are too far apart or unknown', () => {
    expect(syncRate(100, 128)).toBeNull()
    expect(syncRate(null, 128)).toBeNull()
    expect(syncRate(120, 0)).toBeNull()
  })

  it('lines beats up by the shortest move', () => {
    near(beatPhase(1.3, 120, 0.1), 0.2)
    const own = { bpm: 120, firstBeat: 0 }
    // the other deck is a quarter of a beat into its beat; this deck is on the beat
    const moved = alignedPosition(10, own, { position: 4.125, bpm: 120, firstBeat: 0 })
    near(moved, 10.125)
    // nearly a whole beat ahead is really a little behind
    near(alignedPosition(10, own, { position: 4.45, bpm: 120, firstBeat: 0 }), 9.95)
    // different tempos: phase is compared as a fraction of each deck's own beat
    near(alignedPosition(10, own, { position: 0.3, bpm: 100, firstBeat: 0 }), 10.25)
  })

  it('snaps positions to the beat grid', () => {
    near(quantize(10.2, 120, 0.1), 10.1)
    near(quantize(10.4, 120, 0.1), 10.6)
    expect(quantize(3.3, null)).toBe(3.3)
  })
})

describe('keys', () => {
  it('names keys on the Camelot wheel', () => {
    expect(camelotText({ root: 0, scale: 'major' })).toBe('8B')
    expect(camelotText({ root: 9, scale: 'minor' })).toBe('8A')
    expect(camelotText({ root: 7, scale: 'major' })).toBe('9B')
    expect(camelotText(null)).toBe('—')
  })

  it('knows which keys mix: same, neighbours, and relative major/minor', () => {
    const C = { root: 0, scale: 'major' }
    expect(keysMatch(C, C)).toBe(true)
    expect(keysMatch(C, { root: 7, scale: 'major' })).toBe(true) // 8B–9B
    expect(keysMatch(C, { root: 9, scale: 'minor' })).toBe(true) // 8B–8A
    expect(keysMatch({ root: 4, scale: 'major' }, { root: 11, scale: 'major' })).toBe(true) // 12B–1B wraps
    expect(keysMatch(C, { root: 1, scale: 'major' })).toBe(false)
    expect(keysMatch(C, { root: 2, scale: 'minor' })).toBe(false)
    expect(keysMatch(C, null)).toBeNull()
  })
})

describe('one-button transitions', () => {
  it.each(['fade', 'bass', 'filter', 'echo', 'cut'])('%s starts on the old deck and ends on the new one', (kind) => {
    expect(transitionAt(kind, 0).cross).toBe(0)
    expect(transitionAt(kind, 1).cross).toBe(1)
    let last = 0
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const c = transitionAt(kind, t).cross
      expect(c).toBeGreaterThanOrEqual(last - 1e-9)
      last = c
    }
  })

  it('bass swap: only one deck carries the bass, and it changes hands at the midpoint', () => {
    const before = transitionAt('bass', 0.3)
    const after = transitionAt('bass', 0.7)
    expect([before.from.low, before.to.low]).toEqual([0, -1])
    expect([after.from.low, after.to.low]).toEqual([-1, 0])
  })

  it('filter fade thins the old deck; echo out opens the echo and then drops the old deck', () => {
    expect(transitionAt('filter', 0.5).from.filter).toBeGreaterThan(0.3)
    expect(transitionAt('filter', 0.5).to.filter).toBe(0)
    expect(transitionAt('echo', 0.34).from.echo).toBe(1)
    expect(transitionAt('echo', 0.34).from.level).toBeCloseTo(1)
    expect(transitionAt('echo', 0.7).from.level).toBe(0)
  })

  it('lasts a number of bars at the playing tempo', () => {
    expect(transitionSeconds(8, 120)).toBe(16)
    expect(transitionSeconds(4, 0)).toBe(8)
    expect(clock(125.9)).toBe('2:05')
  })
})
