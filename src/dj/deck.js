// One DJ deck: plays a recording at a variable speed and passes it through
// a three-band EQ, a one-knob filter, an echo send and a level fader.
//
//   source → low → mid → high → filter → fader → cross → out
//                                              └→ echo send → delay ⟲ → out
//
// The echo is taken after the fader's input but mixed in after `cross`, so
// its tail keeps ringing when the fader or crossfader closes ("echo out").

import { EQ_HIGH_HZ, EQ_LOW_HZ, TEMPO_RANGE, eqDb, filterKnob, quantize } from './mix.js'

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export class Deck {
  constructor(ctx, out) {
    this.ctx = ctx
    this.buffer = null
    this.meta = null // { id, name, bpm, firstBeat, key, peaks, duration }
    this.source = null
    this.playing = false
    this.rate = 1
    this.anchorPos = 0 // position (seconds into the track) at anchorTime
    this.anchorTime = 0
    this.cue = 0
    this.hotCues = [null, null, null, null]
    this.loop = null // { start, end } seconds
    this.knobs = { low: 0, mid: 0, high: 0, filter: 0, level: 0.85, echo: 0 }

    const n = (this.nodes = {
      low: ctx.createBiquadFilter(),
      mid: ctx.createBiquadFilter(),
      high: ctx.createBiquadFilter(),
      filter: ctx.createBiquadFilter(),
      fader: ctx.createGain(),
      cross: ctx.createGain(),
      send: ctx.createGain(),
      delay: ctx.createDelay(4),
      feedback: ctx.createGain(),
      wet: ctx.createGain()
    })
    n.low.type = 'lowshelf'
    n.low.frequency.value = EQ_LOW_HZ
    n.mid.type = 'peaking'
    n.mid.frequency.value = Math.sqrt(EQ_LOW_HZ * EQ_HIGH_HZ)
    n.mid.Q.value = 0.7
    n.high.type = 'highshelf'
    n.high.frequency.value = EQ_HIGH_HZ
    n.filter.type = 'allpass'
    n.fader.gain.value = this.knobs.level
    n.send.gain.value = 0
    n.feedback.gain.value = 0.45
    n.low.connect(n.mid).connect(n.high).connect(n.filter).connect(n.fader).connect(n.cross).connect(out)
    n.fader.connect(n.send).connect(n.delay).connect(n.wet).connect(out)
    n.delay.connect(n.feedback).connect(n.delay)
    this.setEchoBeats(0.75)
  }

  // ---- loading and position --------------------------------------------------

  load(buffer, meta) {
    this.pause()
    this.buffer = buffer
    this.meta = meta
    this.rate = 1
    this.loop = null
    this.hotCues = [null, null, null, null]
    this.cue = Math.max(0, meta.firstBeat ?? 0)
    this.anchorPos = this.cue
    this.setEchoBeats(this.echoBeats)
  }

  get duration() {
    return this.buffer?.duration ?? 0
  }
  get bpm() {
    return this.meta?.bpm ? this.meta.bpm * this.rate : null
  }

  position(at = this.ctx.currentTime) {
    if (!this.playing) return this.anchorPos
    let pos = this.anchorPos + (at - this.anchorTime) * this.rate
    if (this.loop && pos >= this.loop.end) {
      const span = this.loop.end - this.loop.start
      pos = this.loop.start + ((pos - this.loop.start) % span)
    }
    return Math.min(pos, this.duration)
  }

  _start(pos) {
    this._stopSource()
    if (!this.buffer) return
    const source = this.ctx.createBufferSource()
    source.buffer = this.buffer
    source.playbackRate.value = this.rate
    if (this.loop) {
      source.loop = true
      source.loopStart = this.loop.start
      source.loopEnd = this.loop.end
    }
    source.connect(this.nodes.low)
    const from = clamp(pos, 0, Math.max(0, this.duration - 0.01))
    source.start(0, from)
    source.onended = () => {
      if (this.source === source) {
        this.anchorPos = this.duration
        this.playing = false
        this.source = null
      }
    }
    this.source = source
    this.anchorPos = from
    this.anchorTime = this.ctx.currentTime
    this.playing = true
  }

  _stopSource() {
    const source = this.source
    this.source = null
    if (!source) return
    source.onended = null
    try {
      source.stop()
    } catch {
      /* never started */
    }
    source.disconnect()
  }

  play() {
    if (!this.buffer || this.playing) return
    if (this.ctx.state === 'suspended') this.ctx.resume()
    this._start(this.anchorPos >= this.duration - 0.02 ? this.cue : this.anchorPos)
  }

  pause() {
    if (!this.playing) return
    this.anchorPos = this.position()
    this.playing = false
    this._stopSource()
  }

  toggle() {
    this.playing ? this.pause() : this.play()
  }

  seek(pos) {
    const to = clamp(pos, 0, this.duration)
    if (this.playing) this._start(to)
    else this.anchorPos = to
  }

  // ---- speed -----------------------------------------------------------------

  setRate(rate) {
    const next = clamp(rate, 1 - TEMPO_RANGE, 1 + TEMPO_RANGE)
    if (this.playing) {
      // Re-anchor so the position stays continuous across the change.
      this.anchorPos = this.position()
      this.anchorTime = this.ctx.currentTime
      this.source.playbackRate.setValueAtTime(next, this.ctx.currentTime)
    }
    this.rate = next
    this.setEchoBeats(this.echoBeats)
  }

  /** Push or pull for a moment (pitch bend), then return to the set speed. */
  nudge(direction, seconds = 0.25) {
    if (!this.playing) return
    const now = this.ctx.currentTime
    const bent = this.rate * (1 + 0.04 * direction)
    this.source.playbackRate.setValueAtTime(bent, now)
    this.source.playbackRate.setValueAtTime(this.rate, now + seconds)
    this.anchorPos = this.position() + (bent - this.rate) * seconds
    this.anchorTime = now
  }

  // ---- cue, hot cues, loops ---------------------------------------------------

  snap(pos) {
    return this.meta?.bpm ? quantize(pos, this.meta.bpm, this.meta.firstBeat ?? 0) : pos
  }

  /** CDJ-style: while playing, go back to the cue point and stop; while stopped, set it here. */
  pressCue() {
    if (this.playing) {
      this.pause()
      this.anchorPos = this.cue
    } else if (Math.abs(this.anchorPos - this.cue) < 0.02) {
      this.play()
    } else {
      this.cue = this.snap(this.anchorPos)
      this.anchorPos = this.cue
    }
  }

  /** An empty pad remembers this spot; a set pad jumps to it. */
  pressHotCue(i) {
    if (this.hotCues[i] === null) this.hotCues[i] = this.snap(this.position())
    else this.seek(this.hotCues[i])
  }
  clearHotCue(i) {
    this.hotCues[i] = null
  }

  /** Loop the next `beats` beats from here; pressing the same size again releases it. */
  toggleLoop(beats) {
    if (!this.meta?.bpm) return false
    if (this.loop && Math.abs(this.loop.beats - beats) < 1e-6) {
      this.loop = null
    } else {
      const start = this.loop ? this.loop.start : this.snap(this.position())
      this.loop = { start, end: Math.min(this.duration, start + (beats * 60) / this.meta.bpm), beats }
    }
    if (this.playing) this._start(this.loop ? Math.max(this.loop.start, Math.min(this.position(), this.loop.end - 0.01)) : this.position())
    return true
  }

  // ---- mixer -----------------------------------------------------------------

  set(knob, value) {
    const now = this.ctx.currentTime
    const n = this.nodes
    const glide = (param, v) => param.setTargetAtTime(v, now, 0.012)
    this.knobs[knob] = value
    if (knob === 'low' || knob === 'mid' || knob === 'high') glide(n[knob].gain, eqDb(value))
    else if (knob === 'level') glide(n.fader.gain, clamp(value, 0, 1))
    else if (knob === 'echo') glide(n.send.gain, clamp(value, 0, 1) * 0.6)
    else if (knob === 'filter') {
      const f = filterKnob(value)
      if (f.type === 'off') n.filter.type = 'allpass'
      else {
        n.filter.type = f.type
        n.filter.Q.value = 0.9
        glide(n.filter.frequency, f.freq)
      }
    }
  }

  setCross(gain) {
    this.nodes.cross.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.012)
  }

  /** Echo time in beats of this deck's current tempo (half a second when the tempo is unknown). */
  setEchoBeats(beats) {
    this.echoBeats = beats
    const seconds = this.bpm ? (beats * 60) / this.bpm : 0.5
    this.nodes.delay.delayTime.setTargetAtTime(clamp(seconds, 0.03, 4), this.ctx.currentTime, 0.02)
  }

  dispose() {
    this._stopSource()
    for (const node of Object.values(this.nodes)) node.disconnect()
  }
}
