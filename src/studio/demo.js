// A short original piece that shows every part of the studio at once:
// modelled piano, violin and cello, a synthesized drum kit, and one clip whose
// notes come from Strudel code instead of being drawn.

import { nameToMidi } from './music.js'
import { addClip, addTrack, createProject } from './model.js'

// "c4:1 e4:.5" → notes laid end to end; "~:1" is a rest; "[c4 e4 g4]:2" a chord.
function line(text, velocity = 0.8) {
  const notes = []
  let t = 0
  for (const token of text.match(/\[[^\]]+\]:[\d.]+|\S+/g) ?? []) {
    const [what, length] = token.split(':')
    const d = Number(length)
    if (what !== '~') {
      const names = what.startsWith('[') ? what.slice(1, -1).trim().split(/\s+/) : [what]
      for (const name of names) notes.push({ t, d: d * 0.96, n: nameToMidi(name), v: velocity })
    }
    t += d
  }
  return notes
}

const repeat = (notes, times, period) =>
  Array.from({ length: times }, (_, i) => notes.map((n) => ({ ...n, t: n.t + i * period }))).flat()

export function buildDemo() {
  const project = createProject({ name: 'first light', bpm: 96, key: { root: 9, scale: 'minor' } })

  const piano = addTrack(project, { instrument: 'piano', name: 'Piano', volume: 0.85, reverb: 0.25 })
  const violin = addTrack(project, { instrument: 'violin', name: 'Violin', volume: 0.7, reverb: 0.35, pan: 0.15 })
  const cello = addTrack(project, { instrument: 'cello', name: 'Cello', volume: 0.7, reverb: 0.3, pan: -0.15 })
  const harp = addTrack(project, { instrument: 'harp', name: 'Harp (code)', volume: 0.6, reverb: 0.4, pan: 0.3 })
  const drums = addTrack(project, { instrument: 'drums', name: 'Drums', volume: 0.7, reverb: 0.1 })

  // Am – F – C – G, broken into eighth notes.
  const arpeggio = line(
    'a2:.5 e3:.5 a3:.5 c4:.5 e4:.5 c4:.5 a3:.5 e3:.5 ' +
      'f2:.5 c3:.5 f3:.5 a3:.5 c4:.5 a3:.5 f3:.5 c3:.5 ' +
      'c3:.5 g3:.5 c4:.5 e4:.5 g4:.5 e4:.5 c4:.5 g3:.5 ' +
      'g2:.5 d3:.5 g3:.5 b3:.5 d4:.5 b3:.5 g3:.5 d3:.5',
    0.7
  )
  addClip(project, { trackId: piano.id, start: 0, length: 16, name: 'arpeggio', notes: arpeggio })
  addClip(project, { trackId: piano.id, start: 16, length: 16, name: 'arpeggio', notes: arpeggio })
  addClip(project, {
    trackId: piano.id,
    start: 32,
    length: 4,
    name: 'ending',
    notes: line('[a2 e3 a3 c4 e4]:4', 0.75)
  })

  addClip(project, {
    trackId: violin.id,
    start: 0,
    length: 16,
    name: 'theme',
    notes: line('e5:2 d5:1 c5:1 a4:2 c5:2 e5:1.5 g5:.5 e5:2 d5:3 b4:1', 0.8)
  })
  addClip(project, {
    trackId: violin.id,
    start: 16,
    length: 16,
    name: 'theme, higher',
    notes: line('c5:1 e5:1 a5:2 a5:1 g5:1 f5:2 e5:2 g5:1 c6:1 b5:3 ~:1', 0.88)
  })
  addClip(project, { trackId: violin.id, start: 32, length: 4, name: 'ending', notes: line('a5:4', 0.75) })

  const roots = line('a2:4 f2:4 c3:4 g2:4', 0.75)
  addClip(project, { trackId: cello.id, start: 0, length: 32, name: 'roots', notes: repeat(roots, 2, 16) })
  addClip(project, { trackId: cello.id, start: 32, length: 4, name: 'ending', notes: line('a2:4', 0.7) })

  // A pattern clip: Strudel code decides the notes, the harp model plays them.
  addClip(project, {
    trackId: harp.id,
    start: 16,
    length: 16,
    kind: 'pattern',
    name: 'pattern',
    cycleBeats: 4,
    code: 'n("0 [2 4] 7 [4 9]")\n  .scale("<A3:minor F3:major C4:major G3:major>")\n  .velocity("<.7 .6>*4")'
  })

  // 36 kick · 38 snare · 42 closed hat · 46 open hat
  const beat = [
    ...line('c2:1 ~:1 c2:.5 c2:.5 ~:1', 0.9),
    ...line('~:1 d2:1 ~:1 d2:1', 0.8),
    ...line('f#2:.5 f#2:.5 f#2:.5 f#2:.5 f#2:.5 f#2:.5 f#2:.5 a#2:.5', 0.45)
  ]
  addClip(project, { trackId: drums.id, start: 8, length: 8, name: 'beat', notes: repeat(beat, 2, 4) })
  addClip(project, { trackId: drums.id, start: 16, length: 16, name: 'beat', notes: repeat(beat, 4, 4) })

  return project
}
