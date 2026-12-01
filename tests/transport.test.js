import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Transport } from '../src/studio/transport.js'

// A stand-in audio clock we can move by hand; ticks are called directly.
function rig({ events = [], loop = { on: false, start: 0, end: 4 }, bpm = 120, end = 4 } = {}) {
  const ctx = { currentTime: 0, state: 'running', resume() {} }
  const state = { bpm, beatsPerBar: 4, loop, events, end }
  const scheduled = []
  const clicks = []
  const onStop = vi.fn()
  const transport = new Transport({
    ctx,
    getState: () => state,
    schedule: (event, time, seconds) =>
      scheduled.push(event.audio ? { audio: event.audio, time: +time.toFixed(4), seconds: +seconds.toFixed(4), skip: event.skip ?? 0 } : { n: event.n, time: +time.toFixed(4), seconds }),
    click: (time, accent) => clicks.push({ time: +time.toFixed(4), accent }),
    onStop
  })
  const run = (seconds) => {
    for (let t = 0; t < seconds - 1e-9 && transport.playing; t += 0.025) {
      ctx.currentTime += 0.025
      transport.tick()
    }
  }
  return { ctx, state, scheduled, clicks, transport, run, onStop }
}

const note = (time, n, dur = 1) => ({ time, dur, n, v: 0.8 })

describe('Transport', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('schedules every note exactly once, at its exact time', () => {
    const { transport, scheduled, run } = rig({ events: [note(0, 60), note(1, 62), note(2.5, 64), note(3, 65, 0.5)] })
    transport.play(0)
    run(2.2)
    // 120 bpm → half a second per beat; playback starts 60 ms after play()
    expect(scheduled).toEqual([
      { n: 60, time: 0.06, seconds: 0.5 },
      { n: 62, time: 0.56, seconds: 0.5 },
      { n: 64, time: 1.31, seconds: 0.5 },
      { n: 65, time: 1.56, seconds: 0.25 }
    ])
  })

  it('never schedules a note more than 150 ms ahead of the clock', () => {
    const { transport, scheduled, ctx } = rig({ events: [note(0, 60), note(3, 65)] })
    transport.play(0)
    expect(scheduled.map((s) => s.n)).toEqual([60])
    ctx.currentTime = 1.4
    transport.tick()
    expect(scheduled.map((s) => s.n)).toEqual([60])
    ctx.currentTime = 1.45
    transport.tick()
    expect(scheduled.map((s) => s.n)).toEqual([60, 65])
  })

  it('starts from the middle without replaying earlier notes', () => {
    const { transport, scheduled, run } = rig({ events: [note(0, 60), note(1, 62), note(2, 64)] })
    transport.play(1.5)
    run(1)
    expect(scheduled.map((s) => s.n)).toEqual([64])
    expect(scheduled[0].time).toBeCloseTo(0.06 + 0.25, 4)
  })

  it('reports the current beat, and keeps it when paused', () => {
    const { transport, run } = rig({ end: 100 })
    transport.play(2)
    run(1.06)
    expect(transport.currentBeat()).toBeCloseTo(4, 1)
    transport.stop()
    expect(transport.playing).toBe(false)
    expect(transport.position).toBeCloseTo(4, 1)
  })

  it('loops: notes repeat each pass and the playhead wraps', () => {
    const { transport, scheduled, run } = rig({ events: [note(0, 60), note(1, 62), note(3, 99)], loop: { on: true, start: 0, end: 2 } })
    transport.play(0)
    run(2.3) // a little over two passes of the 2-beat loop (the third has just begun)
    expect(scheduled.map((s) => s.n)).toEqual([60, 62, 60, 62, 60])
    expect(scheduled.map((s) => s.time)).toEqual([0.06, 0.56, 1.06, 1.56, 2.06])
    expect(transport.currentBeat()).toBeGreaterThanOrEqual(0)
    expect(transport.currentBeat()).toBeLessThan(2)
    expect(transport.playing).toBe(true)
  })

  it('ticks the metronome on every beat and accents the bar', () => {
    const { transport, clicks, run } = rig({ end: 100 })
    transport.metronome = true
    transport.play(0)
    run(2.4)
    expect(clicks.map((c) => c.time)).toEqual([0.06, 0.56, 1.06, 1.56, 2.06])
    expect(clicks.map((c) => c.accent)).toEqual([true, false, false, false, true])
  })

  it('counts in from before beat zero when recording', () => {
    const { transport, clicks, run } = rig({ end: 0 })
    transport.recording = true
    transport.play(-4)
    run(2.4)
    expect(clicks.slice(0, 5).map((c) => c.accent)).toEqual([true, false, false, false, true])
    expect(transport.playing).toBe(true) // recording never stops by itself
  })

  it('stops and rewinds one bar after the last clip', () => {
    const { transport, run, onStop } = rig({ events: [note(0, 60)], end: 4 })
    transport.play(0)
    run(10)
    expect(transport.playing).toBe(false)
    expect(transport.position).toBe(0)
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('follows a tempo change without jumping', () => {
    const { transport, state, scheduled, run } = rig({ events: [note(0, 60), note(4, 72)], end: 100 })
    transport.play(0)
    run(1.06) // at beat 2
    state.bpm = 240
    transport.retime()
    expect(transport.currentBeat()).toBeCloseTo(2, 1)
    run(0.5) // two more beats at double speed
    expect(transport.currentBeat()).toBeCloseTo(4, 1)
    expect(scheduled.map((s) => s.n)).toEqual([60, 72])
    expect(scheduled[1].seconds).toBe(0.25)
  })

  describe('recordings', () => {
    const song = { time: 2, dur: 16, audio: 'a1', offset: 0, v: 1 }

    it('starts a recording from its beginning when playback reaches it', () => {
      const { transport, scheduled, run } = rig({ events: [song], end: 100 })
      transport.play(0)
      run(1.2)
      expect(scheduled).toEqual([{ audio: 'a1', time: 1.06, seconds: 8, skip: 0 }])
    })

    it('starts part-way through when playback begins inside it', () => {
      const { transport, scheduled, run } = rig({ events: [note(0, 60), song, note(6, 64)], end: 100 })
      transport.play(6)
      run(0.3)
      // 4 beats in: skip 4 beats (2 s) of sound, 12 beats (6 s) remain
      expect(scheduled).toEqual([{ audio: 'a1', time: 0.06, seconds: 6, skip: 4 }, { n: 64, time: 0.06, seconds: 0.5 }])
    })

    it('does the same after a seek, and never twice', () => {
      const { transport, scheduled, run } = rig({ events: [song], end: 100 })
      transport.play(0)
      run(0.2)
      transport.seek(10)
      run(1)
      expect(scheduled).toHaveLength(1)
      expect(scheduled[0]).toMatchObject({ audio: 'a1', skip: 8, seconds: 4 })
    })

    it('cuts a recording at the end of a loop and restarts it on each pass', () => {
      const { transport, scheduled, run } = rig({ events: [{ ...song, time: 0 }], loop: { on: true, start: 2, end: 6 }, end: 100 })
      transport.play(2)
      run(4.3) // 8.6 beats: two full passes of the 4-beat loop, the third just begun
      expect(scheduled.map((s) => [s.time, s.seconds, s.skip])).toEqual([
        [0.06, 2, 2],
        [2.06, 2, 2],
        [4.06, 2, 2]
      ])
    })
  })

  it('seeks while playing', () => {
    const { transport, scheduled, run } = rig({ events: [note(0, 60), note(8, 80)], end: 100 })
    const onJump = vi.fn()
    transport.onJump = onJump
    transport.play(0)
    run(0.2)
    transport.seek(8)
    run(0.3)
    expect(onJump).toHaveBeenCalled()
    expect(scheduled.map((s) => s.n)).toEqual([60, 80])
    expect(transport.currentBeat()).toBeGreaterThanOrEqual(8)
  })
})
