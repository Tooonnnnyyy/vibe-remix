// Operations: the one vocabulary for changing a song by description instead of
// by hand. A preset script is a list of operations; the assistant answers a
// request with a list of operations; "export script" writes that list out.
// Because all three speak the same small language, anything the assistant can
// do a person can read, edit, save and run again.
//
// Every operation is a flat object: { op: 'name', ...fields }. Bars are
// counted from 1, as musicians (and the ruler) count them. An operation that
// does not make sense is skipped and reported; it never leaves the song broken.

import { PARTS, PROGRESSIONS, STYLES, arrange } from './arranger.js'
import { NOTE_NAMES, SCALES, clamp } from './music.js'
import { addClip, addTrack, clipEnd, removeTrack, setBpm, splitClip } from './model.js'
import { BUILTIN_PATCHES, resolvePatch } from './instruments.js'

export const OPS = {
  song_new: 'Start an empty song. Fields: name, bpm, key_root (0=C … 11=B), key_scale.',
  song_set: 'Change the song: name, bpm, key_root, key_scale (any subset).',
  arrange: 'Write parts in a style: style, bars (multiple of 4), parts (subset of chords, bass, drums, arp, melody), progression, seed, at_bar. Adds one track per part. Does not change the tempo.',
  track_add: 'Add an empty track: name, instrument.',
  track_set: 'Change a track: track, plus any of name, instrument, volume (0–1.2), pan (−1…1), reverb (0–1), mute, solo.',
  track_fx: 'Effects on a track: track, plus any of filter_type (lowpass | highpass | off), filter_freq (Hz), drive (0–1 distortion), delay_mix (0–1), delay_time (beats), delay_feedback (0–0.85), reverb (0–1).',
  track_remove: 'Delete a track and its clips: track.',
  part_regenerate: 'Rewrite a generated part with new notes: track, optionally style and seed.',
  clip_notes: 'Write a clip of explicit notes: track, at_bar, bars, name, notes [{ beat (from the clip start, 0-based), length (beats), note (MIDI number, 60 = middle C), velocity (0–1) }].',
  clip_pattern: 'Add a clip whose notes come from Strudel code: track, at_bar, bars, code.',
  transpose: 'Shift pitches by semitones: semitones, and track (omit for every pitched track, which also moves the song key).',
  section_repeat: 'Repeat bars at_bar…to_bar (inclusive) `times` more times, pushing later music back.',
  section_remove: 'Cut bars at_bar…to_bar (inclusive) out and close the gap.',
  clips_clear: 'Remove the clips of a track: track, optionally only between at_bar and to_bar.',
  loop: 'Loop bars at_bar…to_bar: on (true/false).'
}

const has = (v) => v !== null && v !== undefined
const num = (v, lo, hi, what) => {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`${what} must be a number`)
  return clamp(n, lo, hi)
}
const keyName = (key) => `${NOTE_NAMES[key.root]} ${key.scale}`

// "melody", "Melody", "mel", a part name or an instrument name → the track.
export function findTrackByName(project, ref) {
  if (!has(ref)) return null
  const want = String(ref).trim().toLowerCase()
  if (!want) return null
  const tracks = project.tracks
  const name = (t) => t.name.toLowerCase()
  return (
    tracks.find((t) => t.id === ref) ??
    tracks.find((t) => name(t) === want) ??
    tracks.find((t) => t.gen?.part === want) ??
    tracks.find((t) => name(t).startsWith(want)) ??
    tracks.find((t) => name(t).includes(want)) ??
    tracks.find((t) => t.instrument.toLowerCase() === want || (resolvePatch(project, t.instrument).name ?? '').toLowerCase() === want) ??
    null
  )
}

function needTrack(project, ref) {
  const track = findTrackByName(project, ref)
  if (!track) {
    const names = project.tracks.map((t) => `“${t.name}”`).join(', ') || 'none yet'
    throw new Error(`there is no track called “${ref ?? ''}” (tracks: ${names})`)
  }
  return track
}

function needInstrument(project, id) {
  if (project.patches?.[id] || BUILTIN_PATCHES[id]) return id
  // Accept a display name too ("Electric Piano").
  const byName = Object.entries({ ...BUILTIN_PATCHES, ...project.patches }).find(([, p]) => (p.name ?? '').toLowerCase() === String(id).toLowerCase())
  if (byName) return byName[0]
  throw new Error(`“${id}” is not an instrument (try: ${Object.keys(BUILTIN_PATCHES).filter((k) => !k.includes('-')).join(', ')})`)
}

const isPitched = (project, track) => !['drums', 'audio'].includes(resolvePatch(project, track.instrument).model)

function readKey(op, fallback) {
  const key = { ...fallback }
  if (has(op.key_root)) key.root = ((Math.round(num(op.key_root, -120, 120, 'key_root')) % 12) + 12) % 12
  if (has(op.key_scale)) {
    if (!SCALES[op.key_scale]) throw new Error(`“${op.key_scale}” is not a scale (${Object.keys(SCALES).join(', ')})`)
    key.scale = op.key_scale
  }
  return key
}

// Bars a…b (1-based, inclusive) → beats [from, to).
function barRange(project, op) {
  const bar = project.beatsPerBar
  const a = Math.round(num(op.at_bar, 1, 9999, 'at_bar'))
  const b = Math.round(num(op.to_bar ?? op.at_bar, 1, 9999, 'to_bar'))
  if (b < a) throw new Error('to_bar is before at_bar')
  return { from: (a - 1) * bar, to: b * bar, a, b }
}

// Cut every clip at a beat, so a section boundary never runs through one.
function cutAt(project, beat) {
  for (const clip of [...project.clips]) if (clip.start < beat && clipEnd(clip) > beat) splitClip(project, clip.id, beat)
}

function writeParts(project, song, atBeat) {
  return song.tracks.map((t) => {
    const track = addTrack(project, { instrument: t.instrument, name: t.name, volume: t.volume, pan: t.pan, reverb: t.reverb })
    // Remembered so the part can be rewritten later ("make the drums busier").
    track.gen = { part: t.part, style: song.style, progression: song.progression.id, bars: song.bars, seed: song.seed, at: atBeat }
    for (const c of t.clips) addClip(project, { trackId: track.id, start: c.start + atBeat, length: c.length, name: c.name, notes: c.notes, gen: true })
    return track
  })
}

const HANDLERS = {
  song_new(project, op) {
    project.tracks = []
    project.clips = []
    project.loop = { on: false, start: 0, end: project.beatsPerBar * 4 }
    project.name = has(op.name) ? String(op.name).slice(0, 80) : 'untitled'
    project.bpm = has(op.bpm) ? Math.round(num(op.bpm, 20, 300, 'bpm')) : 100
    project.key = readKey(op, { root: 0, scale: 'major' })
    return `new song “${project.name}”, ${project.bpm} bpm, ${keyName(project.key)}`
  },

  song_set(project, op) {
    const said = []
    if (has(op.name)) said.push(`name “${(project.name = String(op.name).slice(0, 80))}”`)
    if (has(op.bpm)) {
      setBpm(project, Math.round(num(op.bpm, 20, 300, 'bpm')))
      said.push(`${project.bpm} bpm`)
    }
    if (has(op.key_root) || has(op.key_scale)) said.push(`key ${keyName((project.key = readKey(op, project.key)))}`)
    if (!said.length) throw new Error('nothing to change (give name, bpm, key_root or key_scale)')
    return `song: ${said.join(', ')}`
  },

  arrange(project, op, ctx) {
    if (!STYLES[op.style]) throw new Error(`“${op.style}” is not a style (${Object.keys(STYLES).join(', ')})`)
    const parts = has(op.parts) ? op.parts.filter((p) => PARTS.includes(p)) : PARTS
    if (!parts.length) throw new Error(`parts must be some of: ${PARTS.join(', ')}`)
    if (has(op.key_root) || has(op.key_scale)) project.key = readKey(op, project.key)
    // The seed is written back into the operation, so a saved script replays the same notes.
    op.seed = has(op.seed) ? Math.round(num(op.seed, 0, 2 ** 31, 'seed')) : ctx.seed()
    const song = arrange({
      style: op.style,
      key: project.key,
      bars: has(op.bars) ? num(op.bars, 4, 64, 'bars') : 16,
      progression: has(op.progression) ? op.progression : undefined,
      parts,
      seed: op.seed
    })
    op.progression = song.progression.id
    const at = has(op.at_bar) ? (Math.round(num(op.at_bar, 1, 9999, 'at_bar')) - 1) * project.beatsPerBar : 0
    const made = writeParts(project, song, at)
    return `${STYLES[op.style].name}: wrote ${made.map((t) => t.name.toLowerCase()).join(', ')} — ${song.bars} bars, chords ${song.progression.id}`
  },

  track_add(project, op) {
    const instrument = needInstrument(project, op.instrument ?? 'piano')
    const track = addTrack(project, { instrument, name: has(op.name) ? String(op.name).slice(0, 40) : resolvePatch(project, instrument).name })
    return `added track “${track.name}” (${resolvePatch(project, instrument).name})`
  },

  track_set(project, op) {
    const track = needTrack(project, op.track)
    const said = []
    if (has(op.instrument)) {
      track.instrument = needInstrument(project, op.instrument)
      said.push(`instrument ${resolvePatch(project, track.instrument).name}`)
    }
    if (has(op.name)) said.push(`renamed “${(track.name = String(op.name).slice(0, 40))}”`)
    if (has(op.volume)) said.push(`volume ${(track.volume = num(op.volume, 0, 1.2, 'volume'))}`)
    if (has(op.pan)) said.push(`pan ${(track.pan = num(op.pan, -1, 1, 'pan'))}`)
    if (has(op.reverb)) said.push(`reverb ${(track.reverb = num(op.reverb, 0, 1, 'reverb'))}`)
    if (has(op.mute)) said.push((track.mute = !!op.mute) ? 'muted' : 'unmuted')
    if (has(op.solo)) said.push((track.solo = !!op.solo) ? 'solo' : 'solo off')
    if (!said.length) throw new Error('nothing to change on the track')
    return `${track.name}: ${said.join(', ')}`
  },

  track_fx(project, op) {
    const track = needTrack(project, op.track)
    const fx = (track.fx = { ...track.fx })
    const said = []
    if (has(op.filter_type)) {
      if (op.filter_type === 'off') {
        delete fx.filter
        said.push('filter off')
      } else {
        if (!['lowpass', 'highpass'].includes(op.filter_type)) throw new Error('filter_type must be lowpass, highpass or off')
        fx.filter = { type: op.filter_type, freq: num(op.filter_freq ?? fx.filter?.freq ?? 1200, 40, 18000, 'filter_freq') }
        said.push(`${fx.filter.type} filter at ${Math.round(fx.filter.freq)} Hz`)
      }
    } else if (has(op.filter_freq) && fx.filter) {
      fx.filter = { ...fx.filter, freq: num(op.filter_freq, 40, 18000, 'filter_freq') }
      said.push(`filter at ${Math.round(fx.filter.freq)} Hz`)
    }
    if (has(op.drive)) said.push(`drive ${(fx.drive = num(op.drive, 0, 1, 'drive'))}`)
    if (has(op.delay_mix) || has(op.delay_time) || has(op.delay_feedback)) {
      fx.delay = {
        mix: num(op.delay_mix ?? fx.delay?.mix ?? 0.3, 0, 1, 'delay_mix'),
        time: num(op.delay_time ?? fx.delay?.time ?? 0.75, 0.05, 4, 'delay_time'),
        feedback: num(op.delay_feedback ?? fx.delay?.feedback ?? 0.35, 0, 0.85, 'delay_feedback')
      }
      said.push(fx.delay.mix > 0 ? `delay ${fx.delay.time} beats, mix ${fx.delay.mix}` : 'delay off')
    }
    if (has(op.reverb)) said.push(`reverb ${(track.reverb = num(op.reverb, 0, 1, 'reverb'))}`)
    if (!said.length) throw new Error('no effect given')
    return `${track.name}: ${said.join(', ')}`
  },

  track_remove(project, op) {
    const track = needTrack(project, op.track)
    removeTrack(project, track.id)
    return `removed track “${track.name}”`
  },

  part_regenerate(project, op, ctx) {
    const track = needTrack(project, op.track)
    if (!track.gen) throw new Error(`“${track.name}” was not written by the arranger, so there is nothing to rewrite — use arrange or clip_notes`)
    const style = has(op.style) ? op.style : track.gen.style
    if (!STYLES[style]) throw new Error(`“${style}” is not a style`)
    op.seed = has(op.seed) ? Math.round(num(op.seed, 0, 2 ** 31, 'seed')) : ctx.seed()
    const song = arrange({ style, key: project.key, bars: track.gen.bars, progression: track.gen.progression, parts: [track.gen.part], seed: op.seed })
    const part = song.tracks[0]
    if (!part) throw new Error(`the ${style} style writes no ${track.gen.part} here`)
    project.clips = project.clips.filter((c) => !(c.trackId === track.id && c.gen))
    for (const c of part.clips) addClip(project, { trackId: track.id, start: c.start + track.gen.at, length: c.length, name: c.name, notes: c.notes, gen: true })
    track.gen = { ...track.gen, style, seed: op.seed }
    return `${track.name}: rewritten (${STYLES[style].name})`
  },

  clip_notes(project, op) {
    const track = needTrack(project, op.track)
    if (resolvePatch(project, track.instrument).model === 'audio') throw new Error(`“${track.name}” holds a recording; notes need an instrument track`)
    const bar = project.beatsPerBar
    const bars = Math.round(num(op.bars ?? 4, 1, 64, 'bars'))
    if (!Array.isArray(op.notes) || !op.notes.length) throw new Error('notes must be a list')
    const notes = []
    for (const n of op.notes) {
      const t = Number(n.beat)
      const midi = Math.round(Number(n.note))
      if (!Number.isFinite(t) || !Number.isFinite(midi) || t < 0 || t >= bars * bar) continue
      notes.push({ t, d: clamp(Number(n.length) || 1, 0.05, bars * bar - t), n: clamp(midi, 0, 127), v: clamp(Number(n.velocity) || 0.8, 0.05, 1) })
    }
    if (!notes.length) throw new Error('none of the notes fall inside the clip')
    const at = Math.round(num(op.at_bar ?? 1, 1, 9999, 'at_bar'))
    addClip(project, { trackId: track.id, start: (at - 1) * bar, length: bars * bar, name: has(op.name) ? String(op.name).slice(0, 40) : 'written', notes })
    return `${track.name}: wrote ${notes.length} notes at bar ${at}`
  },

  clip_pattern(project, op) {
    const track = needTrack(project, op.track)
    if (!has(op.code) || !String(op.code).trim()) throw new Error('code is empty')
    const bar = project.beatsPerBar
    const at = Math.round(num(op.at_bar ?? 1, 1, 9999, 'at_bar'))
    const bars = Math.round(num(op.bars ?? 4, 1, 64, 'bars'))
    addClip(project, { trackId: track.id, start: (at - 1) * bar, length: bars * bar, kind: 'pattern', code: String(op.code).slice(0, 4000), name: has(op.name) ? String(op.name).slice(0, 40) : 'pattern' })
    return `${track.name}: code clip at bar ${at}, ${bars} bars`
  },

  transpose(project, op) {
    const semis = Math.round(num(op.semitones, -36, 36, 'semitones'))
    if (!semis) throw new Error('semitones is 0')
    const only = has(op.track) ? needTrack(project, op.track) : null
    const tracks = (only ? [only] : project.tracks).filter((t) => isPitched(project, t))
    if (!tracks.length) throw new Error('there is no pitched track to transpose')
    const ids = new Set(tracks.map((t) => t.id))
    let count = 0
    for (const clip of project.clips) {
      if (!ids.has(clip.trackId) || clip.kind !== 'notes') continue
      for (const n of clip.notes) n.n = clamp(n.n + semis, 0, 127)
      count += clip.notes.length
    }
    if (!only) project.key = { ...project.key, root: (((project.key.root + semis) % 12) + 12) % 12 }
    return `${only ? only.name : 'every pitched track'}: ${semis > 0 ? 'up' : 'down'} ${Math.abs(semis)} semitone${Math.abs(semis) === 1 ? '' : 's'} (${count} notes)${only ? '' : `; key is now ${keyName(project.key)}`}`
  },

  section_repeat(project, op) {
    const { from, to, a, b } = barRange(project, op)
    const times = Math.round(num(op.times ?? 1, 1, 16, 'times'))
    const span = to - from
    cutAt(project, from)
    cutAt(project, to)
    const section = project.clips.filter((c) => c.start >= from && clipEnd(c) <= to)
    if (!section.length) throw new Error(`there is nothing in bars ${a}–${b} to repeat`)
    for (const clip of project.clips) if (clip.start >= to) clip.start += span * times
    for (let i = 1; i <= times; i++) {
      for (const c of section) {
        const { id, notes, ...rest } = c
        addClip(project, { ...rest, notes: notes.map(({ id: _drop, ...n }) => n), start: c.start + span * i })
      }
    }
    return `repeated bars ${a}–${b} ${times} more time${times === 1 ? '' : 's'}`
  },

  section_remove(project, op) {
    const { from, to, a, b } = barRange(project, op)
    cutAt(project, from)
    cutAt(project, to)
    const before = project.clips.length
    project.clips = project.clips.filter((c) => !(c.start >= from && clipEnd(c) <= to))
    for (const clip of project.clips) if (clip.start >= to) clip.start -= to - from
    return `cut bars ${a}–${b} (${before - project.clips.length} clips) and closed the gap`
  },

  clips_clear(project, op) {
    const track = needTrack(project, op.track)
    const before = project.clips.length
    if (has(op.at_bar)) {
      const { from, to } = barRange(project, op)
      cutAt(project, from)
      cutAt(project, to)
      project.clips = project.clips.filter((c) => !(c.trackId === track.id && c.start >= from && clipEnd(c) <= to))
    } else {
      project.clips = project.clips.filter((c) => c.trackId !== track.id)
    }
    return `${track.name}: removed ${before - project.clips.length} clip${before - project.clips.length === 1 ? '' : 's'}`
  },

  loop(project, op) {
    if (op.on === false) {
      project.loop.on = false
      return 'loop off'
    }
    const { from, to, a, b } = barRange(project, op)
    project.loop = { on: true, start: from, end: to }
    return `looping bars ${a}–${b}`
  }
}

/**
 * Apply operations in order. Returns one line per operation: what it did, or
 * why it was skipped. `seed()` supplies random seeds (injectable for tests).
 */
export function applyOps(project, ops, { seed = () => Math.floor(Math.random() * 2 ** 31) } = {}) {
  const log = []
  for (const op of Array.isArray(ops) ? ops : []) {
    const handler = op && typeof op === 'object' ? HANDLERS[op.op] : null
    if (!handler) {
      log.push({ ok: false, op: op?.op ?? '?', text: `“${op?.op ?? '?'}” is not an operation` })
      continue
    }
    try {
      log.push({ ok: true, op: op.op, text: handler(project, op, { seed }) })
    } catch (err) {
      log.push({ ok: false, op: op.op, text: `${op.op}: ${err.message}` })
    }
  }
  return log
}

// Drop empty fields, so a stored script reads like something a person wrote.
export function tidyOps(ops) {
  return ops.map((op) => Object.fromEntries(Object.entries(op).filter(([, v]) => has(v) && !(Array.isArray(v) && !v.length))))
}

/**
 * The song as the assistant sees it: small enough to send with every request,
 * detailed enough to act on "the chorus", "the drums", "bar 9".
 */
const NOTES_PER_CLIP = 128
const NOTES_IN_ALL = 256

export function describeProject(project, { selectedTrackId, playheadBeat = 0 } = {}) {
  const bar = project.beatsPerBar
  // Notes are sent for the selected track only, and only so many: enough to
  // reshape a part, small enough to send with every request.
  let budget = NOTES_IN_ALL
  const noteList = (clip) => {
    if (clip.trackId !== selectedTrackId || clip.kind !== 'notes' || !clip.notes.length || budget <= 0) return {}
    const notes = [...clip.notes].sort((a, b) => a.t - b.t || a.n - b.n).slice(0, Math.min(NOTES_PER_CLIP, budget))
    budget -= notes.length
    return { note_list: notes.map((n) => `${+n.t.toFixed(3)}:${n.n}:${+n.d.toFixed(3)}`), ...(notes.length < clip.notes.length && { note_list_cut: true }) }
  }
  const end = project.clips.reduce((max, c) => Math.max(max, clipEnd(c)), 0)
  return {
    name: project.name,
    bpm: project.bpm,
    key: keyName(project.key),
    beats_per_bar: bar,
    length_bars: Math.ceil(end / bar),
    playhead_bar: Math.floor(playheadBeat / bar) + 1,
    selected_track: project.tracks.find((t) => t.id === selectedTrackId)?.name ?? null,
    loop: project.loop.on ? { from_bar: project.loop.start / bar + 1, to_bar: project.loop.end / bar } : null,
    tracks: project.tracks.map((t) => ({
      name: t.name,
      instrument: t.instrument,
      part: t.gen?.part ?? null,
      style: t.gen?.style ?? null,
      volume: t.volume,
      muted: t.mute || undefined,
      effects: t.fx && Object.keys(t.fx).length ? t.fx : undefined,
      clips: project.clips
        .filter((c) => c.trackId === t.id)
        .sort((a, b) => a.start - b.start)
        .map((c) => ({ name: c.name, from_bar: +(c.start / bar + 1).toFixed(2), bars: +(c.length / bar).toFixed(2), kind: c.kind, notes: c.kind === 'notes' ? c.notes.length : undefined, ...noteList(c) }))
    }))
  }
}

export const VOCABULARY = {
  styles: Object.fromEntries(Object.entries(STYLES).map(([id, s]) => [id, `${s.name}, ${s.bpm} bpm, usually ${s.scale}`])),
  parts: PARTS,
  progressions: Object.fromEntries(Object.entries(PROGRESSIONS).map(([family, list]) => [family, list.map((p) => p.id)])),
  scales: Object.keys(SCALES),
  instruments: Object.fromEntries(Object.entries(BUILTIN_PATCHES).map(([id, p]) => [id, p.family === 'sampled' ? `${p.name} (sampled)` : p.name]))
}

// ---- code clips from outside -----------------------------------------------
//
// A code clip is a program: Strudel code is JavaScript, and running it means
// running whatever it says. Code a person typed is theirs to run. Code that
// arrives from elsewhere — the assistant's answer, an imported script — is only
// run without asking when it stays inside this small, harmless subset: calls
// to known pattern functions with text and numbers as arguments.

const PATTERN_WORDS = new Set(
  `note n s sound stack cat seq sequence slowcat fastcat silence struct mask euclid euclidRot euclidLegato
   fast slow rev palindrome iter iterBack ply add sub mul div scale transpose scaleTranspose velocity gain
   legato clip early late degradeBy segment range arp voicing voicings chord mode anchor rolled press
   swingBy linger chop striate room size delay delaytime delayfeedback lpf hpf cutoff pan attack decay
   sustain release dec`.split(/\s+/)
)
const TOKEN = /\s+|"[^"\\\n]*"|'[^'\\\n]*'|-?\d+(?:\.\d+)?|[A-Za-z_][\w]*|[().,]/y

export function isPlainPattern(code) {
  if (typeof code !== 'string' || !code.trim() || code.length > 4000) return false
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < code.length) {
    const match = TOKEN.exec(code)
    if (!match) return false // a character outside the subset: =, [, {, `, ;, => …
    if (/^[A-Za-z_]/.test(match[0]) && !PATTERN_WORDS.has(match[0])) return false
  }
  return true
}

// The code clips in a list of operations that go beyond the plain subset.
export const unvettedCode = (ops) => ops.filter((op) => op?.op === 'clip_pattern' && !isPlainPattern(op.code))

// One operation per line: easy to read, edit, and compare.
export const formatScript = (ops) => (ops.length ? `[\n${ops.map((op) => `  ${JSON.stringify(op)}`).join(',\n')}\n]` : '[]')
