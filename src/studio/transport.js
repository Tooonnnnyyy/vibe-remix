// Playback clock and scheduler.
//
// JavaScript timers are too jittery to trigger notes directly, so this uses
// the standard "lookahead" pattern: a coarse timer wakes up every 25 ms and
// hands the audio engine every note due in the next 150 ms, each stamped with
// an exact time on the audio clock. The audio thread then starts them
// sample-accurately no matter how late the timer fired.
//
// Position is tracked as segments { t0, b0 }: "audio time t0 is beat b0".
// Looping (and tempo changes) just append a new segment, so the on-screen
// playhead and the scheduler always agree on where "now" is.

import { firstEventAt } from './model.js'

const TICK_MS = 25
const LOOKAHEAD = 0.15
const START_DELAY = 0.06

export class Transport {
  /**
   * @param {object} deps
   *   ctx         AudioContext
   *   getState()  → { bpm, beatsPerBar, loop, events, end } read fresh on every tick
   *   schedule(event, time, seconds)   start one note
   *   click(time, accent)              metronome tick
   *   onStop()                         called when playback stops (any reason)
   */
  constructor({ ctx, getState, schedule, click, onStop }) {
    Object.assign(this, { ctx, getState, schedule, click, onStop })
    this.playing = false
    this.recording = false
    this.metronome = false
    this.position = 0 // where playback starts from / stopped at
    this.segments = []
    this.cursor = 0 // everything before this beat has been scheduled
    this.timer = null
  }

  get secondsPerBeat() {
    return 60 / this.getState().bpm
  }

  currentBeat() {
    if (!this.playing) return this.position
    const now = this.ctx.currentTime
    // Drop segments we have fully left; the active one is the last started.
    while (this.segments.length > 1 && this.segments[1].t0 <= now) this.segments.shift()
    const seg = this.segments[0]
    return seg.b0 + Math.max(0, now - seg.t0) / seg.spb
  }

  // Audio-clock time of a beat on the newest segment (the one being scheduled).
  timeAt(beat) {
    const seg = this.segments[this.segments.length - 1]
    return seg.t0 + (beat - seg.b0) * seg.spb
  }

  play(from = this.position) {
    if (this.playing) return
    if (this.ctx.state === 'suspended') this.ctx.resume()
    this.playing = true
    this.position = from
    this.segments = [{ t0: this.ctx.currentTime + START_DELAY, b0: from, spb: this.secondsPerBeat }]
    this.cursor = from
    this.startSustained(from)
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.tick()
  }

  // Recordings are long: one that began before `beat` and is still running
  // there has to start part-way through. (Notes that began earlier are just
  // skipped — nobody misses the tail of one note.)
  startSustained(beat) {
    const { events, loop } = this.getState()
    const seg = this.segments[this.segments.length - 1]
    const looping = loop.on && !this.recording && loop.end - loop.start >= 0.25
    for (const event of events) {
      if (event.time >= beat - 1e-6) break
      if (!event.audio || event.time + event.dur <= beat + 1e-6) continue
      const end = looping && beat < loop.end ? Math.min(event.time + event.dur, loop.end) : event.time + event.dur
      this.schedule({ ...event, skip: beat - event.time }, this.timeAt(beat), (end - beat) * seg.spb)
    }
  }

  // Stop where we are (pause). `rewindTo` moves the playhead afterwards.
  stop({ rewindTo } = {}) {
    if (this.playing) {
      this.position = this.currentBeat()
      clearInterval(this.timer)
      this.timer = null
      this.playing = false
      this.recording = false
      this.segments = []
    }
    if (rewindTo !== undefined) this.position = rewindTo
    this.onStop?.()
  }

  seek(beat) {
    const target = Math.max(0, beat)
    if (!this.playing) {
      this.position = target
      return
    }
    // Jump while playing: restart the clock from the new beat.
    this.onJump?.()
    this.segments = [{ t0: this.ctx.currentTime + START_DELAY, b0: target, spb: this.secondsPerBeat }]
    this.cursor = target
    this.startSustained(target)
  }

  // Tempo changed mid-playback: keep the current beat, change the rate.
  retime() {
    if (!this.playing) return
    const beat = this.currentBeat()
    this.segments = [{ t0: this.ctx.currentTime, b0: beat, spb: this.secondsPerBeat }]
    this.cursor = Math.max(this.cursor, beat)
  }

  tick() {
    if (!this.playing) return
    const { events, loop, beatsPerBar, end } = this.getState()
    const horizon = this.ctx.currentTime + LOOKAHEAD
    const looping = loop.on && !this.recording && loop.end - loop.start >= 0.25

    for (let guard = 0; guard < 64; guard++) {
      const seg = this.segments[this.segments.length - 1]
      const horizonBeat = seg.b0 + (horizon - seg.t0) / seg.spb
      const wraps = looping && this.cursor < loop.end && horizonBeat >= loop.end
      const until = wraps ? loop.end : horizonBeat
      if (until > this.cursor) {
        for (let i = firstEventAt(events, this.cursor); i < events.length && events[i].time < until - 1e-6; i++) {
          const event = events[i]
          // A note may ring past the end of a loop; a recording must stop there.
          const dur = looping && event.audio && event.time < loop.end ? Math.min(event.dur, loop.end - event.time) : event.dur
          this.schedule(event, this.timeAt(event.time), dur * seg.spb)
        }
        if (this.metronome || this.recording) {
          for (let beat = Math.ceil(this.cursor - 1e-6); beat < until - 1e-6; beat++) {
            this.click(this.timeAt(beat), ((beat % beatsPerBar) + beatsPerBar) % beatsPerBar === 0)
          }
        }
        this.cursor = until
      }
      if (!wraps) break
      this.segments.push({ t0: this.timeAt(loop.end), b0: loop.start, spb: seg.spb })
      this.cursor = loop.start
      this.startSustained(loop.start)
    }

    // Past the last clip (plus a bar for tails to ring out): stop and rewind.
    if (!looping && !this.recording && this.currentBeat() > end + beatsPerBar) this.stop({ rewindTo: 0 })
  }
}
