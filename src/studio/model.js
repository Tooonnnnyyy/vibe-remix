// The arrangement as plain data, plus the pure operations on it. Nothing here
// touches the DOM or Web Audio, so all of it is unit-tested in Node.
//
// Time is measured in beats everywhere. A project holds tracks (one instrument
// each) and clips (a block on a track's lane). A clip is a *window* onto its
// content: `start` is where it sits on the timeline, `offset` is how far into
// the content the window begins, `length` is how wide the window is. Trimming
// or splitting a clip only moves the window, so nothing is lost and the edit
// can be dragged back — the same non-destructive model video editors use.

import { SCALES, clamp, snap } from './music.js'

export const PROJECT_VERSION = 1

export const TRACK_COLORS = ['#c792ff', '#7ad4ff', '#7ee0a3', '#ffc66d', '#ff8f8f', '#f7a8d8', '#9db4ff', '#c3e88d']

const EPS = 1e-6

export function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

export function createProject(overrides = {}) {
  return {
    version: PROJECT_VERSION,
    name: 'untitled',
    bpm: 110,
    beatsPerBar: 4,
    loop: { on: false, start: 0, end: 16 },
    key: { root: 0, scale: 'major' }, // what "in key" means for scale lock, chords and the arranger
    tracks: [],
    clips: [],
    patches: {},
    ...overrides
  }
}

export const findTrack = (project, id) => project.tracks.find((t) => t.id === id)
export const findClip = (project, id) => project.clips.find((c) => c.id === id)
export const clipEnd = (clip) => clip.start + clip.length
export const clipsOnTrack = (project, trackId) => project.clips.filter((c) => c.trackId === trackId)

export function addTrack(project, { instrument = 'piano', name, ...rest } = {}) {
  const track = {
    id: uid('trk'),
    name: name ?? instrument,
    instrument,
    volume: 0.8,
    pan: 0,
    reverb: 0.2,
    mute: false,
    solo: false,
    color: TRACK_COLORS[project.tracks.length % TRACK_COLORS.length],
    ...rest
  }
  project.tracks.push(track)
  return track
}

export function removeTrack(project, trackId) {
  project.tracks = project.tracks.filter((t) => t.id !== trackId)
  project.clips = project.clips.filter((c) => c.trackId !== trackId)
}

export function addClip(project, { trackId, start = 0, length = 4, kind = 'notes', notes = [], ...rest }) {
  const clip = {
    id: uid('clip'),
    trackId,
    start,
    length,
    offset: 0,
    kind, // 'notes' (drawn or recorded) | 'pattern' (generated from Strudel code)
    name: kind === 'pattern' ? 'pattern' : 'clip',
    notes: [],
    code: kind === 'pattern' ? 'note("c4 e4 g4 e4")' : '',
    cycleBeats: 4,
    ...rest
  }
  for (const note of notes) addNote(clip, note)
  project.clips.push(clip)
  return clip
}

export function removeClip(project, clipId) {
  project.clips = project.clips.filter((c) => c.id !== clipId)
}

export function addNote(clip, { t, d = 1, n, v = 0.8 }) {
  const note = { id: uid('n'), t, d, n, v }
  clip.notes.push(note)
  return note
}

const cloneClip = (clip) => ({
  ...clip,
  id: uid('clip'),
  notes: clip.notes.map((note) => ({ ...note, id: uid('n') }))
})

// Copy a clip; by default the copy lands right after the original.
export function duplicateClip(project, clipId, { start, trackId } = {}) {
  const clip = findClip(project, clipId)
  if (!clip) return null
  const copy = cloneClip(clip)
  copy.start = start ?? clipEnd(clip)
  copy.trackId = trackId ?? clip.trackId
  project.clips.push(copy)
  return copy
}

// Razor: cut one clip into two windows onto the same content.
export function splitClip(project, clipId, beat) {
  const clip = findClip(project, clipId)
  if (!clip || beat <= clip.start + EPS || beat >= clipEnd(clip) - EPS) return null
  const right = cloneClip(clip)
  right.start = beat
  right.offset = clip.offset + (beat - clip.start)
  right.length = clipEnd(clip) - beat
  clip.length = beat - clip.start
  project.clips.push(right)
  return [clip, right]
}

// Notes of a clip that fall inside its window, in absolute timeline beats.
// A note that starts inside the window but runs past its end is cut short;
// a note that starts before the window is not played at all.
export function visibleNotes(clip, source = clip.notes) {
  const from = clip.offset
  const to = clip.offset + clip.length
  const out = []
  for (const note of source) {
    if (note.t < from - EPS || note.t >= to - EPS) continue
    out.push({
      time: clip.start + (note.t - from),
      dur: Math.max(0.01, Math.min(note.d, to - note.t)),
      n: note.n,
      v: note.v ?? 0.8
    })
  }
  return out
}

// Solo wins over mute: if any track is soloed, only soloed tracks sound.
export function audibleTrackIds(project) {
  const anySolo = project.tracks.some((t) => t.solo)
  return new Set(project.tracks.filter((t) => (anySolo ? t.solo : !t.mute)).map((t) => t.id))
}

/**
 * Flatten the arrangement into one time-sorted list of note events — the
 * "compile" step. The transport only ever reads this list.
 * `notesFor(clip)` supplies the content of pattern clips (generated elsewhere).
 */
export function compile(project, { notesFor = (clip) => clip.notes } = {}) {
  const audible = audibleTrackIds(project)
  const events = []
  for (const clip of project.clips) {
    if (!audible.has(clip.trackId)) continue
    const track = findTrack(project, clip.trackId)
    if (!track) continue
    for (const note of visibleNotes(clip, notesFor(clip) ?? [])) {
      events.push({ ...note, trackId: track.id, instrument: track.instrument })
    }
  }
  events.sort((a, b) => a.time - b.time || a.n - b.n)
  return events
}

export function projectLength(project) {
  return project.clips.reduce((max, clip) => Math.max(max, clipEnd(clip)), 0)
}

export function quantizeNotes(notes, grid, { lengths = false } = {}) {
  for (const note of notes) {
    note.t = Math.max(0, snap(note.t, grid))
    if (lengths) note.d = Math.max(grid, snap(note.d, grid))
  }
  return notes
}

// First index whose event starts at or after `beat` (events sorted by time).
export function firstEventAt(events, beat) {
  let lo = 0
  let hi = events.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (events[mid].time < beat - EPS) lo = mid + 1
    else hi = mid
  }
  return lo
}

const num = (value, fallback, lo = -Infinity, hi = Infinity) =>
  Number.isFinite(Number(value)) ? clamp(Number(value), lo, hi) : fallback

// Accept anything JSON-shaped (an imported file, old localStorage) and return
// a project every other module can rely on. Unknown or broken parts are dropped.
export function normalizeProject(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('not a project file')
  const project = createProject({
    name: typeof raw.name === 'string' ? raw.name.slice(0, 80) : 'untitled',
    bpm: num(raw.bpm, 110, 20, 300),
    beatsPerBar: Math.round(num(raw.beatsPerBar, 4, 1, 12))
  })
  const loop = raw.loop ?? {}
  project.loop = { on: !!loop.on, start: num(loop.start, 0, 0), end: num(loop.end, 16, 0) }
  if (project.loop.end <= project.loop.start) project.loop.end = project.loop.start + project.beatsPerBar
  project.key = {
    root: ((Math.round(num(raw.key?.root, 0)) % 12) + 12) % 12,
    scale: SCALES[raw.key?.scale] ? raw.key.scale : 'major'
  }
  if (raw.patches && typeof raw.patches === 'object') {
    for (const [id, patch] of Object.entries(raw.patches)) {
      if (patch && typeof patch === 'object' && typeof patch.model === 'string') project.patches[id] = patch
    }
  }
  const ids = new Set()
  for (const t of Array.isArray(raw.tracks) ? raw.tracks : []) {
    if (!t || typeof t !== 'object') continue
    const id = typeof t.id === 'string' && !ids.has(t.id) ? t.id : uid('trk')
    ids.add(id)
    project.tracks.push({
      id,
      name: typeof t.name === 'string' ? t.name.slice(0, 40) : 'track',
      instrument: typeof t.instrument === 'string' ? t.instrument : 'piano',
      volume: num(t.volume, 0.8, 0, 1.5),
      pan: num(t.pan, 0, -1, 1),
      reverb: num(t.reverb, 0.2, 0, 1),
      mute: !!t.mute,
      solo: !!t.solo,
      color: /^#[0-9a-f]{3,8}$/i.test(t.color) ? t.color : TRACK_COLORS[project.tracks.length % TRACK_COLORS.length]
    })
  }
  for (const c of Array.isArray(raw.clips) ? raw.clips : []) {
    if (!c || typeof c !== 'object' || !ids.has(c.trackId)) continue
    const kind = c.kind === 'pattern' ? 'pattern' : 'notes'
    const clip = {
      id: uid('clip'),
      trackId: c.trackId,
      start: num(c.start, 0, 0),
      length: num(c.length, 4, 0.0625),
      offset: num(c.offset, 0, 0),
      kind,
      name: typeof c.name === 'string' ? c.name.slice(0, 40) : 'clip',
      notes: [],
      code: typeof c.code === 'string' ? c.code : '',
      cycleBeats: num(c.cycleBeats, 4, 0.25, 64)
    }
    for (const n of Array.isArray(c.notes) ? c.notes : []) {
      if (!n || !Number.isFinite(n.t) || !Number.isFinite(n.n)) continue
      clip.notes.push({
        id: uid('n'),
        t: Math.max(0, n.t),
        d: num(n.d, 1, 0.01),
        n: Math.round(clamp(n.n, 0, 127)),
        v: num(n.v, 0.8, 0.01, 1)
      })
    }
    project.clips.push(clip)
  }
  return project
}
