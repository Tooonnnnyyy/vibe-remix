import { describe, expect, it } from 'vitest'
import {
  addClip,
  addTrack,
  audioBeats,
  setBpm,
  compile,
  createProject,
  duplicateClip,
  firstEventAt,
  normalizeProject,
  projectLength,
  quantizeNotes,
  removeTrack,
  splitClip,
  visibleNotes
} from '../src/studio/model.js'
import { buildDemo } from '../src/studio/demo.js'
import { createStore } from '../src/studio/store.js'

function song() {
  const project = createProject()
  const piano = addTrack(project, { instrument: 'piano' })
  const bass = addTrack(project, { instrument: 'bass' })
  const clip = addClip(project, {
    trackId: piano.id,
    start: 4,
    length: 4,
    notes: [
      { t: 0, d: 1, n: 60 },
      { t: 1, d: 1, n: 64 },
      { t: 2, d: 1, n: 67 },
      { t: 3, d: 2, n: 72 } // runs past the end of the clip
    ]
  })
  addClip(project, { trackId: bass.id, start: 0, length: 8, notes: [{ t: 0, d: 8, n: 36 }] })
  return { project, piano, bass, clip }
}

const brief = (events) => events.map((e) => [e.time, e.dur, e.n])

describe('clips are windows onto their notes', () => {
  it('places notes on the timeline and cuts the one that overruns', () => {
    const { clip } = song()
    expect(brief(visibleNotes(clip))).toEqual([
      [4, 1, 60],
      [5, 1, 64],
      [6, 1, 67],
      [7, 1, 72]
    ])
  })

  it('hides notes outside a trimmed window without deleting them', () => {
    const { clip } = song()
    // drag the left edge one beat in, the right edge one beat in
    clip.start = 5
    clip.offset = 1
    clip.length = 2
    expect(brief(visibleNotes(clip))).toEqual([
      [5, 1, 64],
      [6, 1, 67]
    ])
    expect(clip.notes).toHaveLength(4)
  })

  it('split gives two clips that together play exactly what one did', () => {
    const { project, clip } = song()
    const before = brief(compile(project))
    const [left, right] = splitClip(project, clip.id, 6)
    expect([left.start, left.length, left.offset]).toEqual([4, 2, 0])
    expect([right.start, right.length, right.offset]).toEqual([6, 2, 2])
    expect(brief(compile(project))).toEqual(before)
    expect(new Set([...left.notes, ...right.notes].map((n) => n.id)).size).toBe(8)
  })

  it('refuses to split outside the clip', () => {
    const { project, clip } = song()
    expect(splitClip(project, clip.id, 4)).toBeNull()
    expect(splitClip(project, clip.id, 8)).toBeNull()
    expect(project.clips).toHaveLength(2)
  })

  it('duplicate lands right after the original with its own note ids', () => {
    const { project, clip } = song()
    const copy = duplicateClip(project, clip.id)
    expect(copy.start).toBe(8)
    expect(copy.id).not.toBe(clip.id)
    expect(copy.notes[0].id).not.toBe(clip.notes[0].id)
    copy.notes[0].n = 99
    expect(clip.notes[0].n).toBe(60)
  })
})

describe('compile', () => {
  it('returns every audible note sorted by time', () => {
    const { project } = song()
    const events = compile(project)
    expect(events.map((e) => e.time)).toEqual([0, 4, 5, 6, 7])
    expect(events[0].instrument).toBe('bass')
    expect(projectLength(project)).toBe(8)
  })

  it('leaves out muted tracks, and solo beats mute', () => {
    const { project, piano, bass } = song()
    bass.mute = true
    expect(compile(project).every((e) => e.trackId === piano.id)).toBe(true)
    bass.mute = false
    bass.solo = true
    expect(compile(project).every((e) => e.trackId === bass.id)).toBe(true)
  })

  it('takes the notes of pattern clips from the supplied source', () => {
    const { project, piano } = song()
    const pattern = addClip(project, { trackId: piano.id, start: 16, length: 2, kind: 'pattern' })
    const generated = [
      { t: 0, d: 1, n: 50 },
      { t: 1, d: 1, n: 52 },
      { t: 2, d: 1, n: 54 } // outside the 2-beat window
    ]
    const events = compile(project, { notesFor: (c) => (c === pattern ? generated : c.notes) })
    expect(brief(events.filter((e) => e.time >= 16))).toEqual([
      [16, 1, 50],
      [17, 1, 52]
    ])
  })

  it('finds the first event at or after a beat', () => {
    const events = compile(song().project)
    expect(firstEventAt(events, 0)).toBe(0)
    expect(firstEventAt(events, 4)).toBe(1)
    expect(firstEventAt(events, 4.5)).toBe(2)
    expect(firstEventAt(events, 99)).toBe(events.length)
  })
})

describe('audio clips', () => {
  function withAudio() {
    const project = createProject({ bpm: 120 })
    project.audio.a1 = { name: 'loop', duration: 20, bpm: 120, firstBeat: 0.25, key: { root: 9, scale: 'minor' }, peaks: [0.1, 0.5] }
    const track = addTrack(project, { instrument: 'audio' })
    const clip = addClip(project, { trackId: track.id, kind: 'audio', audioId: 'a1', start: 8, length: 40, gain: 0.7 })
    return { project, track, clip }
  }

  it('compile to one event carrying where in the recording to start', () => {
    const { project, clip } = withAudio()
    expect(audioBeats(project, project.audio.a1)).toBe(40)
    clip.offset = 4
    clip.length = 12
    expect(compile(project)).toEqual([expect.objectContaining({ time: 8, dur: 12, audio: 'a1', offset: 4, v: 0.7 })])
  })

  it('sort alongside notes and respect mute', () => {
    const { project, track } = withAudio()
    const piano = addTrack(project, { instrument: 'piano' })
    addClip(project, { trackId: piano.id, start: 0, length: 16, notes: [{ t: 8, d: 1, n: 60 }, { t: 2, d: 1, n: 62 }] })
    expect(compile(project).map((e) => e.audio ?? e.n)).toEqual([62, 'a1', 60])
    track.mute = true
    expect(compile(project).some((e) => e.audio)).toBe(false)
  })

  it('split into two windows that together cover the same sound', () => {
    const { project, clip } = withAudio()
    const [left, right] = splitClip(project, clip.id, 20)
    expect([left.start, left.length, left.offset]).toEqual([8, 12, 0])
    expect([right.start, right.length, right.offset, right.audioId, right.gain]).toEqual([20, 28, 12, 'a1', 0.7])
  })

  it('keep the same seconds of sound when the tempo changes', () => {
    const { project, clip } = withAudio()
    clip.offset = 4 // 2 s in
    clip.length = 12 // 6 s long
    setBpm(project, 60)
    expect(project.bpm).toBe(60)
    expect([clip.start, clip.offset, clip.length]).toEqual([8, 2, 6])
    expect((clip.offset * 60) / project.bpm).toBe(2)
    expect((clip.length * 60) / project.bpm).toBe(6)
  })

  it('survive a save and reopen, and are dropped when their recording is unknown', () => {
    const { project } = withAudio()
    const reopened = normalizeProject(JSON.parse(JSON.stringify(project)))
    expect(reopened.audio.a1).toMatchObject({ name: 'loop', duration: 20, bpm: 120, key: { root: 9, scale: 'minor' } })
    expect(reopened.clips[0]).toMatchObject({ kind: 'audio', audioId: 'a1', gain: 0.7, start: 8, length: 40 })
    const broken = JSON.parse(JSON.stringify(project))
    delete broken.audio.a1
    expect(normalizeProject(broken).clips).toHaveLength(0)
  })
})

describe('editing helpers', () => {
  it('quantizes note starts to the grid', () => {
    const notes = [
      { t: 0.07, d: 0.4, n: 60 },
      { t: 0.9, d: 0.4, n: 62 }
    ]
    quantizeNotes(notes, 0.25)
    expect(notes.map((n) => n.t)).toEqual([0, 1])
    expect(notes[0].d).toBe(0.4)
  })

  it('removing a track removes its clips', () => {
    const { project, piano } = song()
    removeTrack(project, piano.id)
    expect(project.tracks).toHaveLength(1)
    expect(project.clips).toHaveLength(1)
  })
})

describe('opening files', () => {
  it('round-trips a project through JSON', () => {
    const demo = buildDemo()
    const reopened = normalizeProject(JSON.parse(JSON.stringify(demo)))
    const withoutPattern = { notesFor: (c) => (c.kind === 'pattern' ? [] : c.notes) }
    expect(brief(compile(reopened, withoutPattern))).toEqual(brief(compile(demo, withoutPattern)))
    expect(reopened.bpm).toBe(demo.bpm)
    expect(reopened.clips.find((c) => c.kind === 'pattern').code).toContain('scale')
  })

  it('repairs or drops broken parts instead of crashing later', () => {
    const project = normalizeProject({
      bpm: 9999,
      tracks: [{ id: 'a', instrument: 'violin', volume: 'loud' }, null, 'x'],
      clips: [
        { trackId: 'a', start: -3, length: 0, notes: [{ t: 1, n: 300 }, { t: 'x', n: 60 }, null] },
        { trackId: 'missing', start: 0, length: 4 }
      ],
      patches: { ok: { model: 'synth' }, bad: 'nope' }
    })
    expect(project.bpm).toBe(300)
    expect(project.tracks).toHaveLength(1)
    expect(project.tracks[0].volume).toBe(0.8)
    expect(project.clips).toHaveLength(1)
    expect(project.clips[0].start).toBe(0)
    expect(project.clips[0].length).toBeGreaterThan(0)
    expect(project.clips[0].notes).toEqual([expect.objectContaining({ t: 1, n: 127 })])
    expect(Object.keys(project.patches)).toEqual(['ok'])
    expect(normalizeProject({ tracks: [{ color: 'red;background:url(x)' }] }).tracks[0].color).toMatch(/^#[0-9a-f]{6}$/)
    expect(() => normalizeProject('nope')).toThrow()
  })
})

describe('the demo song', () => {
  it('compiles to playable notes on every hand-written track', () => {
    const demo = buildDemo()
    const events = compile(demo, { notesFor: (c) => (c.kind === 'pattern' ? [] : c.notes) })
    expect(events.length).toBeGreaterThan(100)
    expect(events.every((e) => Number.isInteger(e.n) && e.n >= 21 && e.n <= 108 && e.dur > 0)).toBe(true)
    const used = new Set(events.map((e) => e.instrument))
    expect([...used].sort()).toEqual(['cello', 'drums', 'piano', 'violin'])
  })
})

describe('undo history', () => {
  it('undoes and redoes one edit at a time', () => {
    const { project, clip } = song()
    const store = createStore(project)
    store.change((p) => (p.bpm = 90))
    store.begin() // a drag: many small mutations, one undo step
    clip.start = 5
    clip.start = 6
    store.end()
    expect(store.undoStack).toHaveLength(2)

    store.undo()
    expect(store.project.clips[0].start).toBe(4)
    expect(store.project.bpm).toBe(90)
    store.undo()
    expect(store.project.bpm).toBe(110)
    expect(store.undo()).toBe(false)
    store.redo()
    store.redo()
    expect(store.project.clips[0].start).toBe(6)
  })

  it('does not record an edit that changed nothing', () => {
    const store = createStore(song().project)
    store.begin()
    store.end()
    expect(store.undoStack).toHaveLength(0)
  })

  it('drops a selection that no longer exists after undo', () => {
    const store = createStore(song().project)
    const added = store.change((p) => addTrack(p, { instrument: 'flute' }))
    store.view.selectedTrackId = added.id
    store.undo()
    expect(store.project.tracks.some((t) => t.id === store.view.selectedTrackId)).toBe(true)
  })
})
