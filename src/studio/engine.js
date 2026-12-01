// The sound engine: turns "play this note on this instrument" into Web Audio
// nodes. It only needs a BaseAudioContext, so the same class drives the live
// output and the offline (faster-than-real-time) WAV render.
//
//   voice → channel strip (volume, pan, reverb send) → master → limiter → out
//
// Every voice ends in its own "release" gain. Note-off is a single automation
// on that gain, which works the same whether the note-off is known up front
// (timeline playback) or arrives later from a key being lifted.

import { clamp, midiToFreq } from './music.js'
import { renderPianoNote, renderPluckNote } from './dsp.js'

const MAX_VOICES = 64
const MAX_NOTE_BUFFERS = 120

// Loudness is roughly a power law of key velocity.
const velocityGain = (v) => clamp(v, 0.02, 1) ** 1.4

function makeNoiseBuffer(ctx, seconds = 2) {
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  return buffer
}

// Soft clipping: the louder the input, the more it is squashed. More drive
// pushes the signal further into the squashed region, adding overtones.
const DRIVE_LEVEL = 0.12
function driveCurve(amount) {
  const k = 1 + amount * 24
  // Scaled so a signal at a typical track level comes out as loud as it went
  // in: more drive adds grit and squashes peaks instead of just adding volume.
  const scale = DRIVE_LEVEL / Math.tanh(k * DRIVE_LEVEL)
  const curve = new Float32Array(1024)
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1
    curve[i] = Math.tanh(k * x) * scale
  }
  return curve
}

// A room in two lines: noise that fades out and gets darker as it fades.
function makeImpulse(ctx, seconds = 2.4) {
  const length = Math.floor(ctx.sampleRate * seconds)
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate)
  const predelay = Math.floor(ctx.sampleRate * 0.012)
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c)
    let lp = 0
    for (let i = predelay; i < length; i++) {
      const t = (i - predelay) / (length - predelay)
      lp += (1 - 0.9 * t) * 0.6 * (Math.random() * 2 - 1 - lp)
      data[i] = lp * Math.exp(-5.5 * t) * (1 - t)
    }
  }
  return buffer
}

export class AudioEngine {
  constructor(ctx, { strudel = null } = {}) {
    this.ctx = ctx
    this.strudel = strudel
    this.voices = new Set()
    this.channels = new Map()
    this.noteBuffers = new Map()
    this.waves = new Map()
    this.noise = makeNoiseBuffer(ctx)

    this.master = ctx.createGain()
    this.master.gain.value = 0.9
    this.limiter = ctx.createDynamicsCompressor()
    this.limiter.threshold.value = -8
    this.limiter.knee.value = 8
    this.limiter.ratio.value = 10
    this.limiter.attack.value = 0.003
    this.limiter.release.value = 0.2
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = 1024
    this.master.connect(this.limiter)
    this.limiter.connect(ctx.destination)
    this.limiter.connect(this.analyser)

    this.reverb = ctx.createConvolver()
    this.reverb.buffer = makeImpulse(ctx)
    this.reverb.connect(this.master)
  }

  // ---- mixer ---------------------------------------------------------------

  // A channel strip, in signal order:
  //   input → drive (distortion) → filter → volume → pan → master
  //                                            ├→ reverb send
  //                                            └→ delay (echo, with feedback) → master
  channel(id = 'main') {
    let ch = this.channels.get(id)
    if (!ch) {
      const ctx = this.ctx
      ch = {
        input: ctx.createGain(),
        drive: ctx.createWaveShaper(),
        filter: ctx.createBiquadFilter(),
        volume: ctx.createGain(),
        pan: ctx.createStereoPanner(),
        send: ctx.createGain(),
        delaySend: ctx.createGain(),
        delay: ctx.createDelay(4),
        feedback: ctx.createGain()
      }
      ch.filter.type = 'allpass' // "off": passes everything
      ch.volume.gain.value = 0.8
      ch.send.gain.value = 0.2
      ch.delaySend.gain.value = 0
      ch.feedback.gain.value = 0
      ch.input.connect(ch.drive)
      ch.drive.connect(ch.filter)
      ch.filter.connect(ch.volume)
      ch.volume.connect(ch.pan)
      ch.pan.connect(this.master)
      ch.volume.connect(ch.send)
      ch.send.connect(this.reverb)
      ch.volume.connect(ch.delaySend)
      ch.delaySend.connect(ch.delay)
      ch.delay.connect(ch.feedback)
      ch.feedback.connect(ch.delay)
      ch.delay.connect(this.master)
      this.channels.set(id, ch)
    }
    return ch
  }

  /**
   * Apply a track's mix and effects. `immediate` sets values outright (for
   * offline rendering, where there is no "now" to glide from).
   */
  setChannel(id, { volume = 0.8, pan = 0, reverb = 0.2, mute = false, fx = null, bpm = 120 } = {}, immediate = false) {
    const ch = this.channel(id)
    const now = this.ctx.currentTime
    const set = (param, value) => (immediate ? (param.value = value) : param.setTargetAtTime(value, now, 0.015))
    set(ch.volume.gain, mute ? 0 : volume)
    set(ch.pan.pan, clamp(pan, -1, 1))
    set(ch.send.gain, clamp(reverb, 0, 1))

    // Drive: a soft-clipping curve. Amount 0 is a straight line (no change).
    const drive = clamp(fx?.drive ?? 0, 0, 1)
    if (ch.driveAmount !== drive) {
      ch.driveAmount = drive
      ch.drive.curve = drive > 0 ? driveCurve(drive) : null
      ch.drive.oversample = drive > 0 ? '2x' : 'none'
    }
    if (fx?.filter) {
      ch.filter.type = fx.filter.type
      ch.filter.Q.value = 0.9
      set(ch.filter.frequency, clamp(fx.filter.freq, 40, 18000))
    } else {
      ch.filter.type = 'allpass'
    }
    const delay = fx?.delay && fx.delay.mix > 0 ? fx.delay : null
    set(ch.delaySend.gain, delay ? clamp(delay.mix, 0, 1) : 0)
    set(ch.feedback.gain, delay ? clamp(delay.feedback, 0, 0.85) : 0)
    // Echo time follows the tempo: it is given in beats.
    if (delay) set(ch.delay.delayTime, clamp((delay.time * 60) / bpm, 0.01, 4))
  }

  // Turn the music down while someone is speaking to the assistant (or it is
  // speaking back), and bring it up again afterwards.
  duck(on) {
    this.master.gain.setTargetAtTime(on ? 0.22 : 0.9, this.ctx.currentTime, on ? 0.04 : 0.15)
  }

  removeChannel(id) {
    const ch = this.channels.get(id)
    if (!ch) return
    for (const node of Object.values(ch)) node?.disconnect?.() // (the strip also keeps a number or two)
    this.channels.delete(id)
  }

  // Peak level of the master output, 0–1, for the meter.
  level() {
    const data = (this._meter ??= new Float32Array(this.analyser.fftSize))
    this.analyser.getFloatTimeDomainData(data)
    let peak = 0
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]))
    return peak
  }

  // ---- notes ---------------------------------------------------------------

  /**
   * Start a note. Returns a voice; call voice.release(time) for note-off.
   * `hold` (seconds) is a hint for sampled sounds, which must know up front
   * how long they may ring.
   */
  noteOn(patch, midi, velocity = 0.8, time, channelId = 'main', { hold = 30 } = {}) {
    const ctx = this.ctx
    const at = Math.max(time ?? ctx.currentTime, ctx.currentTime)
    const voice = this._voice(patch, channelId, at)
    try {
      if (patch.model === 'piano') this._bufferVoice(voice, patch, midi, velocity, at, 'piano')
      else if (patch.model === 'pluck') this._bufferVoice(voice, patch, midi, velocity, at, 'pluck')
      else if (patch.model === 'drums') this._drumVoice(voice, patch, midi, velocity, at)
      else if (patch.model === 'strudel') this._strudelVoice(voice, patch, midi, velocity, at, hold)
      else if (patch.model === 'audio') return this._dispose(voice), voice // an audio track has no notes to play
      else this._synthVoice(voice, patch, midi, velocity, at)
    } catch (err) {
      console.error('[studio] could not start note', err)
      this._dispose(voice)
      return voice
    }
    this.voices.add(voice)
    if (this.voices.size > MAX_VOICES) this.voices.values().next().value.kill()
    return voice
  }

  // Play part of a recording: `offset` seconds in, for `duration` seconds.
  // Short fades at both ends keep a cut in the middle of a sound from clicking.
  playBuffer(buffer, time, offset, duration, channelId = 'main', gain = 1) {
    const ctx = this.ctx
    const at = Math.max(time, ctx.currentTime)
    const length = Math.min(duration, buffer.duration - offset)
    const voice = this._voice({ env: { r: 0.02 } }, channelId, at)
    if (!(length > 0.005)) {
      this._dispose(voice)
      return voice
    }
    const src = voice.own(ctx.createBufferSource())
    src.buffer = buffer
    const level = this._gain(voice, 0)
    const fade = Math.min(0.008, length / 4)
    level.gain.setValueAtTime(0, at)
    level.gain.linearRampToValueAtTime(gain, at + fade)
    level.gain.setValueAtTime(gain, at + length - fade)
    level.gain.linearRampToValueAtTime(0, at + length)
    src.connect(level)
    level.connect(voice.rel)
    src.start(at, Math.max(0, offset), length)
    voice.oneShot = true // it ends by itself; note-off does not apply
    this.voices.add(voice)
    return voice
  }

  // A note whose length is already known: start it and schedule its release.
  play(patch, midi, velocity, time, duration, channelId) {
    const voice = this.noteOn(patch, midi, velocity, time, channelId, { hold: duration })
    voice.release(Math.max(time, this.ctx.currentTime) + duration)
    return voice
  }

  allNotesOff() {
    for (const voice of [...this.voices]) voice.kill()
  }

  // Metronome tick.
  click(time, accent = false) {
    const ctx = this.ctx
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = accent ? 1760 : 1175
    gain.gain.setValueAtTime(accent ? 0.3 : 0.18, time)
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05)
    osc.connect(gain)
    gain.connect(this.limiter)
    osc.start(time)
    osc.stop(time + 0.06)
    osc.onended = () => gain.disconnect()
  }

  // Render buffer-based notes ahead of time, a few per idle slice, so the
  // first key press does not have to wait for the maths.
  prewarm(patch, midis) {
    if (patch.model !== 'piano' && patch.model !== 'pluck') return
    const queue = [...midis]
    const step = () => {
      const started = performance.now()
      while (queue.length && performance.now() - started < 8) this._noteBuffer(patch.model, patch, queue.shift())
      if (queue.length) setTimeout(step, 30)
    }
    setTimeout(step, 0)
  }

  // ---- voices --------------------------------------------------------------

  _voice(patch, channelId, time) {
    const ctx = this.ctx
    const rel = ctx.createGain()
    rel.gain.setValueAtTime(1, time)
    rel.connect(this.channel(channelId).input)
    const voice = {
      rel,
      sources: [],
      nodes: [rel],
      pending: 0,
      startTime: time,
      releaseTime: Math.max(0.01, patch.env?.r ?? 0.2),
      oneShot: false,
      released: false,
      stopTime: null
    }
    // Register a source node; the voice is torn down once all of them ended.
    voice.own = (source) => {
      voice.sources.push(source)
      voice.pending++
      source.addEventListener('ended', () => {
        if (--voice.pending <= 0) this._dispose(voice)
      })
      return source
    }
    voice.stopAt = (t) => {
      voice.stopTime = t
      for (const source of voice.sources) {
        try {
          source.stop(t)
        } catch {
          /* already stopped */
        }
      }
    }
    voice.release = (t) => {
      if (voice.released || voice.oneShot) return
      voice.released = true
      const at = Math.max(t ?? ctx.currentTime, ctx.currentTime, voice.startTime)
      // Exponential fall towards zero; after 1.5 × release it is ~50 dB down.
      rel.gain.setTargetAtTime(0, at, voice.releaseTime / 4)
      voice.stopAt(at + voice.releaseTime * 1.5 + 0.05)
    }
    voice.kill = () => {
      const now = ctx.currentTime
      voice.released = true
      rel.gain.cancelScheduledValues(now)
      rel.gain.setTargetAtTime(0, now, 0.01)
      voice.stopAt(now + 0.08)
      if (!voice.sources.length) this._dispose(voice)
    }
    return voice
  }

  _dispose(voice) {
    if (voice.dead) return
    voice.dead = true
    this.voices.delete(voice)
    for (const node of voice.nodes) {
      try {
        node.disconnect()
      } catch {
        /* never connected */
      }
    }
  }

  _gain(voice, value) {
    const node = this.ctx.createGain()
    node.gain.value = value
    voice.nodes.push(node)
    return node
  }

  _wave(partials) {
    const key = partials.join(',')
    let wave = this.waves.get(key)
    if (!wave) {
      const imag = new Float32Array(partials.length + 1)
      partials.forEach((amp, i) => (imag[i + 1] = amp))
      wave = this.ctx.createPeriodicWave(new Float32Array(imag.length), imag)
      this.waves.set(key, wave)
    }
    return wave
  }

  _synthVoice(voice, patch, midi, velocity, time) {
    const ctx = this.ctx
    const f0 = midiToFreq(midi)
    const env = { a: 0.01, d: 0.1, s: 0.8, r: 0.2, ...patch.env }
    const peak = velocityGain(velocity) * (patch.gain ?? 1) * 0.24

    // Amplitude envelope: attack ramp, then decay towards the sustain level.
    const amp = this._gain(voice, 0)
    amp.gain.setValueAtTime(0, time)
    amp.gain.linearRampToValueAtTime(peak, time + Math.max(0.001, env.a))
    amp.gain.setTargetAtTime(peak * env.s, time + Math.max(0.001, env.a), Math.max(0.005, env.d / 3))
    amp.connect(voice.rel)

    const mix = this._gain(voice, 1)

    // Vibrato: a slow sine nudging the pitch, fading in after a short delay
    // the way a player's hand starts to rock once the note has settled.
    let vibrato = null
    if (patch.vibrato?.depth > 0) {
      const { rate = 5.5, depth, delay = 0, fade = 0.2 } = patch.vibrato
      const lfo = voice.own(ctx.createOscillator())
      lfo.frequency.value = rate
      vibrato = this._gain(voice, 0)
      vibrato.gain.setValueAtTime(0, time + delay)
      vibrato.gain.linearRampToValueAtTime(depth, time + delay + Math.max(0.01, fade))
      lfo.connect(vibrato)
      lfo.start(time)
    }

    // FM: a second oscillator wobbles the pitch at audio rate, which adds
    // overtones. The amount decays, so the tone starts bright and mellows.
    let fm = null
    if (patch.fm) {
      const { ratio = 1, index = 1, decay = 0.5, sustain = 0.2 } = patch.fm
      const mod = voice.own(ctx.createOscillator())
      mod.frequency.value = f0 * ratio
      const depth = index * f0 * ratio * (0.4 + 0.6 * velocity)
      fm = this._gain(voice, depth)
      fm.gain.setValueAtTime(depth, time)
      fm.gain.setTargetAtTime(depth * sustain, time, Math.max(0.01, decay / 3))
      vibrato?.connect(mod.detune)
      mod.connect(fm)
      mod.start(time)
    }

    for (const def of patch.osc ?? [{ wave: 'sawtooth' }]) {
      const osc = voice.own(ctx.createOscillator())
      if (def.partials) osc.setPeriodicWave(this._wave(def.partials))
      else osc.type = def.wave ?? 'sawtooth'
      osc.frequency.value = f0 * (def.ratio ?? 1)
      osc.detune.value = def.detune ?? 0
      vibrato?.connect(osc.detune)
      fm?.connect(osc.frequency)
      const gain = this._gain(voice, def.gain ?? 1)
      osc.connect(gain)
      gain.connect(mix)
      osc.start(time)
    }

    if (patch.noise?.gain > 0) {
      const { gain, type = 'bandpass', freq = 2000, q = 1, decay } = patch.noise
      const src = voice.own(ctx.createBufferSource())
      src.buffer = this.noise
      src.loop = true
      const filter = ctx.createBiquadFilter()
      filter.type = type
      filter.frequency.value = freq
      filter.Q.value = q
      const level = this._gain(voice, gain)
      if (decay) {
        level.gain.setValueAtTime(gain, time)
        level.gain.setTargetAtTime(0, time, decay / 3)
      }
      voice.nodes.push(filter)
      src.connect(filter)
      filter.connect(level)
      level.connect(mix)
      src.start(time, Math.random() * 1.5)
    }

    let node = mix
    if (patch.filter) {
      const { type = 'lowpass', freq = 2000, q = 0.7, keyTrack = 0, velTrack = 0, envAmount = 0, envDecay = 0.3 } = patch.filter
      const filter = ctx.createBiquadFilter()
      filter.type = type
      filter.Q.value = q
      const base = clamp(freq * 2 ** ((keyTrack * (midi - 60)) / 12) * 2 ** (velTrack * (velocity - 0.7)), 40, 18000)
      if (envAmount) {
        filter.frequency.setValueAtTime(clamp(base * 2 ** envAmount, 40, 18000), time)
        filter.frequency.setTargetAtTime(base, time, Math.max(0.01, envDecay / 3))
      } else {
        filter.frequency.value = base
      }
      voice.nodes.push(filter)
      node.connect(filter)
      node = filter
    }
    for (const f of patch.formants ?? []) {
      const peakFilter = ctx.createBiquadFilter()
      peakFilter.type = 'peaking'
      peakFilter.frequency.value = f.freq
      peakFilter.Q.value = f.q ?? 2
      peakFilter.gain.value = f.gain ?? 4
      voice.nodes.push(peakFilter)
      node.connect(peakFilter)
      node = peakFilter
    }
    node.connect(amp)
  }

  _noteBuffer(kind, patch, midi) {
    const params =
      kind === 'piano'
        ? { bright: patch.bright, decay: patch.decay, hammer: patch.hammer, detune: patch.detune }
        : { bright: patch.bright, decay: patch.decay, damping: patch.damping, pick: patch.pick }
    const key = `${kind}|${midi}|${JSON.stringify(params)}`
    let buffer = this.noteBuffers.get(key)
    if (buffer) {
      this.noteBuffers.delete(key) // re-insert: Map order doubles as LRU order
    } else {
      const render = kind === 'piano' ? renderPianoNote : renderPluckNote
      const data = render(midi, this.ctx.sampleRate, params)
      buffer = this.ctx.createBuffer(1, Math.max(1, data.length), this.ctx.sampleRate)
      buffer.copyToChannel(data, 0)
      if (this.noteBuffers.size >= MAX_NOTE_BUFFERS) this.noteBuffers.delete(this.noteBuffers.keys().next().value)
    }
    this.noteBuffers.set(key, buffer)
    return buffer
  }

  _bufferVoice(voice, patch, midi, velocity, time, kind) {
    const ctx = this.ctx
    const src = voice.own(ctx.createBufferSource())
    src.buffer = this._noteBuffer(kind, patch, midi)
    // Softer playing is duller as well as quieter.
    const tone = ctx.createBiquadFilter()
    tone.type = 'lowpass'
    tone.Q.value = 0.3
    tone.frequency.value = clamp((500 + 15000 * velocity ** 2) * 2 ** ((midi - 60) / 24), 300, 18000)
    const gain = this._gain(voice, velocityGain(velocity) * (patch.gain ?? 1) * 0.5)
    voice.nodes.push(tone)
    src.connect(tone)
    tone.connect(gain)
    gain.connect(voice.rel)
    src.start(time)
  }

  _drumVoice(voice, patch, midi, velocity, time) {
    const ctx = this.ctx
    voice.oneShot = true // drums ring out; lifting the key does not choke them
    const out = this._gain(voice, velocityGain(velocity) * (patch.gain ?? 1) * 0.8)
    out.connect(voice.rel)

    const tone = (type, from, to, sweep, peak, decay, when = time) => {
      const osc = voice.own(ctx.createOscillator())
      osc.type = type
      osc.frequency.setValueAtTime(from, when)
      osc.frequency.exponentialRampToValueAtTime(to, when + sweep)
      const gain = this._gain(voice, 0)
      gain.gain.setValueAtTime(peak, when)
      gain.gain.exponentialRampToValueAtTime(0.001, when + decay)
      osc.connect(gain)
      gain.connect(out)
      osc.start(when)
      osc.stop(when + decay + 0.02)
    }
    const noise = (type, freq, q, peak, decay, when = time) => {
      const src = voice.own(ctx.createBufferSource())
      src.buffer = this.noise
      src.loop = true
      const filter = ctx.createBiquadFilter()
      filter.type = type
      filter.frequency.value = freq
      filter.Q.value = q
      const gain = this._gain(voice, 0)
      gain.gain.setValueAtTime(peak, when)
      gain.gain.exponentialRampToValueAtTime(0.001, when + decay)
      voice.nodes.push(filter)
      src.connect(filter)
      filter.connect(gain)
      gain.connect(out)
      src.start(when, Math.random() * 1.5)
      src.stop(when + decay + 0.02)
    }

    switch (midi) {
      case 35:
      case 36: // kick: a sine that drops in pitch, plus a click
        tone('sine', midi === 35 ? 140 : 165, 45, 0.11, 1, 0.42)
        noise('highpass', 1200, 0.5, 0.18, 0.015)
        break
      case 37: // rim
        tone('square', 830, 800, 0.01, 0.3, 0.035)
        noise('bandpass', 2400, 2, 0.35, 0.03)
        break
      case 38:
      case 40: // snare: drum head tone + the rattling wires (noise)
        tone('triangle', midi === 38 ? 220 : 250, 150, 0.06, 0.5, 0.14)
        noise('highpass', 1400, 0.6, 0.6, 0.2)
        break
      case 39: // clap: three quick bursts then a tail
        for (let i = 0; i < 3; i++) noise('bandpass', 1300, 1.2, 0.6, 0.02, time + i * 0.012)
        noise('bandpass', 1300, 1.2, 0.55, 0.22, time + 0.036)
        break
      case 42:
      case 44:
        noise('highpass', 7500, 0.8, 0.35, 0.05)
        break
      case 46:
        noise('highpass', 7000, 0.8, 0.33, 0.32)
        break
      case 49:
        noise('highpass', 4500, 0.5, 0.42, 1.3)
        break
      case 51:
        noise('bandpass', 9000, 2, 0.3, 0.45)
        break
      case 56:
        tone('square', 540, 539, 0.01, 0.22, 0.28)
        tone('square', 800, 799, 0.01, 0.22, 0.28)
        break
      default: {
        // toms across 41–50, and a pitched blip for anything else
        const f = midi >= 41 && midi <= 50 ? 80 * 2 ** (((midi - 41) / 9) * 1.4) : midiToFreq(midi)
        tone('sine', f * 1.7, f, 0.08, 0.9, 0.3)
      }
    }
  }

  _strudelVoice(voice, patch, midi, velocity, time, hold) {
    if (!this.strudel) throw new Error('sampled instruments are not available here')
    const gain = this._gain(voice, velocityGain(velocity) * (patch.gain ?? 1) * this.strudel.gainFor(patch.sound))
    gain.connect(voice.rel)
    voice.pending++ // keep the voice alive while the sample loads
    this.strudel
      .trigger(patch.sound, midi, time, hold)
      .then((handle) => {
        voice.pending--
        if (!handle?.node || voice.dead) return this._dispose(voice)
        handle.node.connect(gain)
        voice.nodes.push(handle.node)
        const sources = handle.nodes?.source ?? []
        if (sources.length) {
          for (const source of sources) voice.own(source)
        } else {
          // A sound that does not expose its source cannot be stopped early;
          // the release gain silences it and the voice is dropped on a timer.
          const ctx = this.ctx
          voice.stopAt = (t) => setTimeout(() => this._dispose(voice), Math.max(0, t - ctx.currentTime) * 1000 + 50)
          if (voice.stopTime === null) voice.stopTime = time + hold + voice.releaseTime
        }
        if (voice.stopTime !== null) voice.stopAt(voice.stopTime)
      })
      .catch((err) => {
        console.warn(`[studio] ${patch.sound}: ${err.message}`)
        this._dispose(voice)
      })
  }
}
