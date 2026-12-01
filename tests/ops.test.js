import { describe, expect, it } from 'vitest'
import { applyOps, describeProject, findTrackByName, formatScript, isPlainPattern, tidyOps, unvettedCode } from '../src/studio/ops.js'
import { PRESETS, readScript, scriptFile } from '../src/studio/presets.js'
import { compile, createProject, normalizeProject, projectLength } from '../src/studio/model.js'

const seq = () => {
  let n = 100
  return () => n++
}
const run = (project, ops) => applyOps(project, ops, { seed: seq() })
const song = (ops) => {
  const project = createProject()
  const log = run(project, ops)
  return { project, log }
}
const base = [
  { op: 'song_new', name: 'test', bpm: 100, key_root: 9, key_scale: 'minor' },
  { op: 'arrange', style: 'pop', bars: 8, seed: 5 }
]
const notesOf = (project, name) => project.clips.filter((c) => c.trackId === findTrackByName(project, name).id).flatMap((c) => c.notes.map((n) => n.n))

describe('operations', () => {
  it('builds a song: tempo, key, one track per part, clips marked as generated', () => {
    const { project, log } = song(base)
    expect(log.every((l) => l.ok)).toBe(true)
    expect(project).toMatchObject({ name: 'test', bpm: 100, key: { root: 9, scale: 'minor' } })
    expect(project.tracks.map((t) => t.gen.part).sort()).toEqual(['arp', 'bass', 'chords', 'drums', 'melody'])
    expect(project.clips.every((c) => c.gen)).toBe(true)
    expect(projectLength(project)).toBe(36) // 8 bars and a closing bar
  })

  it('is reproducible: the same script gives the same notes', () => {
    const a = song(base).project
    const b = song(base).project
    expect(compile(a).map((e) => [e.time, e.n])).toEqual(compile(b).map((e) => [e.time, e.n]))
  })

  it('writes the seed it used back into the operation, so a recorded script replays', () => {
    const ops = [{ op: 'song_new' }, { op: 'arrange', style: 'lofi', bars: 4 }]
    const first = song(ops).project
    expect(ops[1].seed).toBe(100)
    expect(ops[1].progression).toBeTruthy()
    const again = createProject()
    applyOps(again, ops) // no seed source needed now
    expect(compile(again).map((e) => e.n)).toEqual(compile(first).map((e) => e.n))
  })

  it('finds tracks by name, part or instrument, and says which exist when it cannot', () => {
    const { project } = song(base)
    expect(findTrackByName(project, 'MELODY').gen.part).toBe('melody')
    expect(findTrackByName(project, 'drum').gen.part).toBe('drums')
    expect(findTrackByName(project, 'nope')).toBeNull()
    const [bad] = run(project, [{ op: 'track_set', track: 'nope', mute: true }])
    expect(bad.ok).toBe(false)
    expect(bad.text).toMatch(/no track called “nope”.*Drums/)
  })

  it('skips an operation that makes no sense and carries on with the rest', () => {
    const { project } = song(base)
    const log = run(project, [{ op: 'explode' }, { op: 'song_set', bpm: 'fast' }, { op: 'arrange', style: 'polka' }, null, { op: 'song_set', bpm: 90 }])
    expect(log.map((l) => l.ok)).toEqual([false, false, false, false, true])
    expect(project.bpm).toBe(90)
  })

  it('sets instruments, levels and effects on a track', () => {
    const { project } = song(base)
    const log = run(project, [
      { op: 'track_set', track: 'melody', instrument: 'Flute', volume: 3, mute: true },
      { op: 'track_fx', track: 'melody', filter_type: 'lowpass', filter_freq: 900, drive: 0.2, delay_mix: 0.3, reverb: 0.5 },
      { op: 'track_fx', track: 'melody', filter_type: 'off' },
      { op: 'track_fx', track: 'melody' }
    ])
    expect(log.map((l) => l.ok)).toEqual([true, true, true, false])
    const melody = findTrackByName(project, 'melody')
    expect(melody).toMatchObject({ instrument: 'flute', volume: 1.2, mute: true, reverb: 0.5 })
    expect(melody.fx).toEqual({ drive: 0.2, delay: { mix: 0.3, time: 0.75, feedback: 0.35 } })
  })

  it('keeps effects and the script through save and load', () => {
    const { project } = song([...base, { op: 'track_fx', track: 'bass', drive: 0.4, filter_type: 'highpass', filter_freq: 200 }])
    project.script = tidyOps(base)
    const loaded = normalizeProject(JSON.parse(JSON.stringify(project)))
    expect(findTrackByName(loaded, 'bass').fx).toEqual({ drive: 0.4, filter: { type: 'highpass', freq: 200 } })
    expect(findTrackByName(loaded, 'bass').gen.part).toBe('bass')
    expect(loaded.script).toEqual(base)
  })

  it('rewrites one generated part in place and leaves hand-made clips alone', () => {
    const { project } = song(base)
    const drums = findTrackByName(project, 'drums')
    run(project, [{ op: 'clip_notes', track: 'drums', at_bar: 9, bars: 1, notes: [{ beat: 0, length: 1, note: 36, velocity: 1 }] }])
    const before = notesOf(project, 'drums')
    const bassBefore = notesOf(project, 'bass')
    const [log] = run(project, [{ op: 'part_regenerate', track: 'drums', style: 'dance' }])
    expect(log.ok).toBe(true)
    expect(notesOf(project, 'drums')).not.toEqual(before)
    expect(notesOf(project, 'bass')).toEqual(bassBefore)
    expect(project.clips.some((c) => c.trackId === drums.id && !c.gen && c.start === 32)).toBe(true)
    expect(run(project, [{ op: 'track_add', name: 'Mine' }, { op: 'part_regenerate', track: 'Mine' }])[1].ok).toBe(false)
  })

  it('writes explicit notes, dropping the ones outside the clip', () => {
    const { project } = song([{ op: 'song_new' }, { op: 'track_add', name: 'Lead', instrument: 'piano' }])
    const [log] = run(project, [{ op: 'clip_notes', track: 'Lead', at_bar: 2, bars: 1, notes: [{ beat: 0, length: 1, note: 60, velocity: 0.8 }, { beat: 3.5, length: 4, note: 200, velocity: 9 }, { beat: 4, length: 1, note: 62 }, { beat: 'x' }] }])
    expect(log.text).toMatch(/2 notes at bar 2/)
    const clip = project.clips[0]
    expect(clip).toMatchObject({ start: 4, length: 4 })
    expect(clip.notes.map(({ t, d, n, v }) => [t, d, n, v])).toEqual([[0, 1, 60, 0.8], [3.5, 0.5, 127, 1]])
  })

  it('transposes pitched tracks and moves the key with them, but never the drums', () => {
    const { project } = song(base)
    const drums = notesOf(project, 'drums')
    const bass = notesOf(project, 'bass')
    run(project, [{ op: 'transpose', semitones: 3 }])
    expect(notesOf(project, 'drums')).toEqual(drums)
    expect(notesOf(project, 'bass')).toEqual(bass.map((n) => n + 3))
    expect(project.key.root).toBe(0)
    run(project, [{ op: 'transpose', semitones: -12, track: 'bass' }])
    expect(project.key.root).toBe(0) // one track: the song's key stays
  })

  it('repeats and removes whole sections across every track', () => {
    const { project } = song(base)
    const events = compile(project).length
    run(project, [{ op: 'section_repeat', at_bar: 1, to_bar: 4, times: 1 }])
    expect(projectLength(project)).toBe(52)
    expect(compile(project).length).toBeGreaterThan(events)
    run(project, [{ op: 'section_remove', at_bar: 1, to_bar: 4 }])
    expect(projectLength(project)).toBe(36)
    expect(compile(project).length).toBe(events)
    expect(run(project, [{ op: 'section_repeat', at_bar: 40, to_bar: 41 }])[0].ok).toBe(false)
  })

  it('sets and clears the loop, and clears clips by range', () => {
    const { project } = song(base)
    run(project, [{ op: 'loop', at_bar: 3, to_bar: 4, on: true }])
    expect(project.loop).toEqual({ on: true, start: 8, end: 16 })
    run(project, [{ op: 'loop', on: false }])
    expect(project.loop.on).toBe(false)
    run(project, [{ op: 'clips_clear', track: 'melody', at_bar: 1, to_bar: 4 }])
    const melody = findTrackByName(project, 'melody')
    expect(project.clips.filter((c) => c.trackId === melody.id).every((c) => c.start >= 16)).toBe(true)
  })

  it('describes the song compactly for the assistant', () => {
    const { project } = song([...base, { op: 'track_fx', track: 'chords', drive: 0.2 }])
    const state = describeProject(project, { selectedTrackId: findTrackByName(project, 'bass').id, playheadBeat: 9 })
    expect(state).toMatchObject({ name: 'test', bpm: 100, key: 'A minor', length_bars: 9, playhead_bar: 3, selected_track: 'Bass' })
    expect(state.tracks.find((t) => t.part === 'chords').effects).toEqual({ drive: 0.2 })
    expect(JSON.stringify(state).length).toBeLessThan(6000)
  })
})

describe('note-level context for the assistant', () => {
  it('lists the notes of the selected track only, as beat:note:length', () => {
    const { project } = song([{ op: 'song_new' }, { op: 'track_add', name: 'Lead' }, { op: 'track_add', name: 'Other' }, { op: 'clip_notes', track: 'Lead', bars: 1, notes: [{ beat: 2, length: 0.5, note: 64 }, { beat: 0, length: 1, note: 60 }] }, { op: 'clip_notes', track: 'Other', bars: 1, notes: [{ beat: 0, length: 1, note: 48 }] }])
    const lead = findTrackByName(project, 'Lead')
    const state = describeProject(project, { selectedTrackId: lead.id })
    expect(state.tracks[0].clips[0].note_list).toEqual(['0:60:1', '2:64:0.5'])
    expect(state.tracks[1].clips[0].note_list).toBeUndefined()
    expect(describeProject(project).tracks[0].clips[0].note_list).toBeUndefined()
  })

  it('caps how many notes are sent and says when a clip was cut short', () => {
    const notes = Array.from({ length: 150 }, (_, i) => ({ beat: i * 0.1, length: 0.1, note: 60 + (i % 12) }))
    const { project } = song([{ op: 'song_new' }, { op: 'track_add', name: 'Lead' }, { op: 'clip_notes', track: 'Lead', at_bar: 1, bars: 4, notes }, { op: 'clip_notes', track: 'Lead', at_bar: 5, bars: 4, notes }, { op: 'clip_notes', track: 'Lead', at_bar: 9, bars: 4, notes }])
    const clips = describeProject(project, { selectedTrackId: project.tracks[0].id }).tracks[0].clips
    expect(clips.map((c) => c.note_list?.length ?? 0)).toEqual([128, 128, 0])
    expect(clips[0].note_list_cut).toBe(true)
    expect(clips[0].notes).toBe(150) // the true count is still reported
  })
})

describe('code from outside', () => {
  it('accepts plain patterns', () => {
    for (const code of ['s("bd [~ bd] sd, hh*8")', 'note("<c2 eb2>*2").struct("x ~ x x")', "note('c4 e4').add(-12).fast(2)", 'stack(note("c3"), s("hh*4"))']) expect(isPlainPattern(code), code).toBe(true)
  })

  it('rejects anything that could do more than make notes', () => {
    for (const code of ['fetch("https://x")', 'note("c").constructor.constructor("alert(1)")()', 'note(`c${1}`)', 'x = 1', 'note("c4"); alert(1)', 'note("c4").fast(() => 2)', 'globalThis', 'note("a\\"b")', 'note("c")["constructor"]', '', null]) {
      expect(isPlainPattern(code), String(code)).toBe(false)
    }
  })

  it('picks out the code clips that need a yes', () => {
    const ops = [{ op: 'clip_pattern', code: 'note("c")' }, { op: 'clip_pattern', code: 'alert(1)' }, { op: 'song_set', bpm: 90 }]
    expect(unvettedCode(ops)).toEqual([ops[1]])
  })
})

describe('preset scripts', () => {
  it.each(PRESETS.map((p) => [p.id, p]))('%s runs cleanly and makes music', (_id, preset) => {
    const project = createProject()
    const log = applyOps(project, structuredClone(preset.ops))
    expect(log.filter((l) => !l.ok)).toEqual([])
    expect(project.tracks.length).toBeGreaterThan(0)
    expect(project.clips.length).toBeGreaterThan(0)
    expect(unvettedCode(preset.ops)).toEqual([])
  })

  it('every preset has fixed seeds, so it sounds the same each time', () => {
    for (const preset of PRESETS) for (const op of preset.ops) if (op.op === 'arrange') expect(op.seed, preset.id).toBeTypeOf('number')
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length)
  })

  it('round-trips through a script file', () => {
    const file = JSON.stringify(scriptFile('my song', PRESETS[0].ops))
    expect(readScript(file)).toEqual({ name: 'my song', ops: PRESETS[0].ops })
    expect(readScript(PRESETS[0].ops).ops).toEqual(PRESETS[0].ops)
    expect(readScript(formatScript(PRESETS[0].ops)).ops).toEqual(PRESETS[0].ops)
  })

  it('refuses things that are not scripts', () => {
    expect(() => readScript('{"tracks":[]}')).toThrow(/list of operations/)
    expect(() => readScript('[]')).toThrow(/no operations/)
    expect(() => readScript('not json')).toThrow()
    expect(() => readScript(Array.from({ length: 501 }, () => ({ op: 'loop' })))).toThrow(/too long/)
  })
})
