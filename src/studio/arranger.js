// The arranger: turns "a pop song in G, 16 bars" into tracks and clips.
//
// It is rule-based and deterministic — the same options and seed always give
// the same music — and it only writes ordinary note clips, so everything it
// makes can be dragged, trimmed, re-voiced or redrawn afterwards.
//
// How a song is put together here:
//   1. a chord progression, one chord per bar, as scale degrees (0 = the key's home chord)
//   2. each part reads the current bar's chord and plays its own rhythm:
//        chords  the chord, voiced near middle C
//        bass    the chord's root, low
//        drums   a fixed groove, with a fill every fourth bar
//        arp     the chord's notes one at a time
//        melody  a rhythm motif whose strong notes land on chord notes and
//                whose weak notes step along the scale between them
//   3. parts enter one after another, and the song ends on the home chord

import { SCALES, chordTones, isMinorKey, parentScale, scaleRange, voiceChord } from './music.js'

export const PARTS = ['chords', 'bass', 'drums', 'arp', 'melody']

// Progressions by family. `label` uses the 1–7 numbering non-musicians meet first.
export const PROGRESSIONS = {
  major: [
    { id: '1564', label: '1 – 5 – 6 – 4  (the pop classic)', degrees: [0, 4, 5, 3] },
    { id: '6415', label: '6 – 4 – 1 – 5  (emotional)', degrees: [5, 3, 0, 4] },
    { id: '1645', label: '1 – 6 – 4 – 5  (50s)', degrees: [0, 5, 3, 4] },
    { id: '4536', label: '4 – 5 – 3 – 6  (J-pop / C-pop)', degrees: [3, 4, 2, 5] },
    { id: '1454', label: '1 – 4 – 5 – 4  (rock)', degrees: [0, 3, 4, 3] },
    { id: 'canon', label: '1 – 5 – 6 – 3 – 4 – 1 – 4 – 5  (canon)', degrees: [0, 4, 5, 2, 3, 0, 3, 4] }
  ],
  minor: [
    { id: '1637', label: '1 – 6 – 3 – 7  (epic)', degrees: [0, 5, 2, 6] },
    { id: '1764', label: '1 – 7 – 6 – 4  (driving)', degrees: [0, 6, 5, 3] },
    { id: '1451', label: '1 – 4 – 5 – 1  (classic minor)', degrees: [0, 3, 4, 0] },
    { id: '1465', label: '1 – 4 – 6 – 5  (dark pop)', degrees: [0, 3, 5, 4] },
    { id: '6711', label: '6 – 7 – 1 – 1  (rising)', degrees: [5, 6, 0, 0] }
  ]
}

const K = 36 // kick
const SN = 38
const RIM = 37
const CLAP = 39
const HH = 42
const OH = 46
const TOM = 45
const CRASH = 49

// rhythm entries are [beat in bar, length]; drum entries are [beat, drum, velocity]
export const STYLES = {
  pop: {
    name: 'Pop',
    bpm: 108,
    scale: 'major',
    instruments: { chords: 'piano', bass: 'bass', drums: 'drums', arp: 'guitar', melody: 'lead' },
    chords: [[0, 1.5], [1.5, 1], [2.5, 1.5]],
    bass: [[0, 1], [1.5, 0.5], [2, 1], [3.5, 0.5]],
    drums: [[0, K, 0.95], [2, K, 0.9], [2.5, K, 0.7], [1, SN, 0.85], [3, SN, 0.85], ...eighths(HH, 0.45)],
    arp: { step: 0.5, order: [0, 2, 1, 2, 0, 2, 1, 2] },
    density: 0.6
  },
  lofi: {
    name: 'Lo-fi',
    bpm: 78,
    scale: 'minor',
    swing: 0.09,
    seventh: true,
    instruments: { chords: 'epiano', bass: 'bass', drums: 'drums', arp: 'bells', melody: 'flute' },
    chords: [[0, 2], [2.5, 1.5]],
    bass: [[0, 1.5], [2.5, 1]],
    drums: [[0, K, 0.85], [2.5, K, 0.7], [1, RIM, 0.7], [3, RIM, 0.7], ...eighths(HH, 0.32)],
    arp: { step: 1, order: [2, 1, 3, 1] },
    density: 0.35
  },
  ballad: {
    name: 'Ballad',
    bpm: 68,
    scale: 'major',
    instruments: { chords: 'piano', bass: 'cello', drums: 'drums', arp: 'harp', melody: 'violin' },
    chords: 'broken', // the chord's notes rolled one after another instead of struck together
    bass: [[0, 4]],
    drums: [[0, K, 0.6], [2, RIM, 0.45], [0, HH, 0.25], [1, HH, 0.2], [2, HH, 0.25], [3, HH, 0.2]],
    arp: { step: 1, order: [3, 2, 4, 2] },
    density: 0.4
  },
  dance: {
    name: 'Dance',
    bpm: 124,
    scale: 'minor',
    instruments: { chords: 'pad', bass: 'bass', drums: 'drums', arp: 'guitar', melody: 'lead' },
    chords: [[0, 4]],
    bass: [[0.5, 0.4], [1.5, 0.4], [2.5, 0.4], [3.5, 0.4]],
    drums: [
      [0, K, 1], [1, K, 1], [2, K, 1], [3, K, 1],
      [1, CLAP, 0.8], [3, CLAP, 0.8],
      [0.5, OH, 0.4], [1.5, OH, 0.4], [2.5, OH, 0.4], [3.5, OH, 0.4]
    ],
    arp: { step: 0.25, order: [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1, 0, 1, 2, 1] },
    density: 0.55
  },
  cinematic: {
    name: 'Cinematic',
    bpm: 90,
    scale: 'minor',
    instruments: { chords: 'strings', bass: 'cello', drums: 'drums', arp: 'piano', melody: 'trumpet' },
    chords: [[0, 4]],
    bass: [[0, 4]],
    drums: [[0, TOM, 0.9], [1.5, TOM, 0.6], [3, TOM, 0.75], [3.5, 41, 0.6]],
    arp: { step: 0.5, order: [0, 1, 2, 1, 3, 2, 1, 2] },
    density: 0.35
  },
  guofeng: {
    name: 'Guofeng 国风',
    bpm: 84,
    scale: 'pentatonic',
    instruments: { chords: 'strings', bass: 'cello', drums: 'drums', arp: 'harp', melody: 'flute' },
    chords: [[0, 4]],
    bass: [[0, 2], [2, 2]],
    drums: [[0, K, 0.6], [2.5, K, 0.45], [1, RIM, 0.4], [3, RIM, 0.4]],
    arp: { step: 0.5, order: [0, 1, 2, 3, 4, 3, 2, 1], scaleRun: true },
    density: 0.5
  }
}

function eighths(drum, velocity) {
  return Array.from({ length: 8 }, (_, i) => [i * 0.5, drum, i % 2 ? velocity * 0.75 : velocity])
}

// Rhythm motifs for one bar of melody, sparse to busy.
const MOTIFS = [
  [[0, 2], [2, 2]],
  [[0, 1.5], [1.5, 0.5], [2, 2]],
  [[0, 1], [1, 1], [2, 2]],
  [[0, 2], [2, 1], [3, 1]],
  [[0, 1], [1, 0.5], [1.5, 0.5], [2, 2]],
  [[0, 1.5], [1.5, 1.5], [3, 1]],
  [[0.5, 0.5], [1, 1], [2, 1], [3, 1]],
  [[0, 0.5], [0.5, 0.5], [1, 1], [2, 1], [3, 0.5], [3.5, 0.5]],
  [[0, 1], [1, 0.5], [1.5, 0.5], [2, 0.5], [2.5, 0.5], [3, 1]]
]

// Small seeded random generator (mulberry32): same seed, same song.
export function makeRng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = (rng, list) => list[Math.floor(rng() * list.length)]

export function progressionsFor(key) {
  return PROGRESSIONS[isMinorKey(key) ? 'minor' : 'major']
}

/**
 * @param {object} options
 *   style        key of STYLES
 *   key          { root, scale }
 *   bars         length of the song body (a multiple of 4)
 *   progression  id from PROGRESSIONS, or undefined to pick one
 *   parts        which of PARTS to write
 *   seed         integer; change it for a different take on the same options
 * @returns {{ bpm, key, bars, progression, tracks: Array<{ part, name, instrument, volume, pan, reverb, clips }> }}
 */
export function arrange({ style = 'pop', key, bars = 16, progression, parts = PARTS, seed = 1 } = {}) {
  const def = STYLES[style] ?? STYLES.pop
  const rng = makeRng(seed)
  key = { root: key?.root ?? 0, scale: SCALES[key?.scale] ? key.scale : def.scale }
  bars = Math.max(4, Math.round(bars / 4) * 4)
  const options = progressionsFor(key)
  // Always draw, even when the progression is named: the same seed must give
  // the same notes whether the progression was chosen by name or by chance.
  const drawn = pick(rng, options)
  const chosen = options.find((p) => p.id === progression) ?? drawn
  const chordAt = (bar) => chosen.degrees[bar % chosen.degrees.length]
  const size = def.seventh ? 4 : 3
  const swing = (t) => (def.swing && Math.abs((t % 1) - 0.5) < 1e-6 ? t + def.swing : t)
  const vel = (base) => Math.min(1, Math.max(0.15, base + (rng() - 0.5) * 0.1))
  // The song opens with chords and bass alone; the rest join after the intro.
  const intro = bars >= 16 ? 4 : bars >= 8 ? 2 : 0

  const writers = {
    chords(bar) {
      const notes = []
      const voicing = voiceChord(key, chordAt(bar), 60, size)
      if (def.chords === 'broken') {
        const roll = [voicing[0] - 12, voicing[0], voicing[1], voicing[2], voicing[1], voicing[2], voicing[1], voicing[0]]
        roll.forEach((n, i) => notes.push({ t: i * 0.5, d: 1, n, v: vel(i === 0 ? 0.75 : 0.55) }))
      } else {
        for (const [t, d] of def.chords) for (const n of voicing) notes.push({ t: swing(t), d: d * 0.95, n, v: vel(0.62) })
      }
      return notes
    },
    bass(bar) {
      const root = voiceChord(key, chordAt(bar), 40, 1)[0]
      const fifth = root + chordTones(key, chordAt(bar))[2] - chordTones(key, chordAt(bar))[0]
      return def.bass.map(([t, d], i) => ({ t: swing(t), d: d * 0.9, n: i === def.bass.length - 1 && def.bass.length > 2 ? fifth : root, v: vel(0.8) }))
    },
    drums(bar) {
      if (bar < intro) return []
      const notes = def.drums.filter(([t]) => !(bar % 4 === 3 && t >= 3)).map(([t, n, v]) => ({ t: swing(t), d: 0.2, n, v: vel(v) }))
      if (bar % 4 === 3) {
        // fill: four quick hits growing louder into the next section
        for (let i = 0; i < 4; i++) notes.push({ t: 3 + i * 0.25, d: 0.2, n: style === 'cinematic' ? TOM : SN, v: 0.5 + i * 0.12 })
      }
      if (bar % 4 === 0 && bar >= intro && bar > 0) notes.push({ t: 0, d: 0.5, n: CRASH, v: 0.6 })
      return notes
    },
    arp(bar) {
      if (bar < bars / 2 && bars >= 8) return [] // enters for the second half
      const { step, order, scaleRun } = def.arp
      const tones = scaleRun
        ? scaleRange(key, voiceChord(key, chordAt(bar), 62, 1)[0], 96).slice(0, 6)
        : [...voiceChord(key, chordAt(bar), 67, 3), ...voiceChord(key, chordAt(bar), 79, 3)]
      return order.map((idx, i) => ({ t: swing(i * step), d: step * 0.9, n: tones[idx % tones.length], v: vel(i % 2 ? 0.45 : 0.58) }))
    }
  }

  const tracks = []
  const mix = {
    chords: { volume: 0.7, pan: -0.1, reverb: 0.3 },
    bass: { volume: 0.75, pan: 0, reverb: 0.05 },
    drums: { volume: 0.7, pan: 0, reverb: 0.1 },
    arp: { volume: 0.5, pan: 0.3, reverb: 0.35 },
    melody: { volume: 0.72, pan: 0.1, reverb: 0.35 }
  }

  // One clip per four bars, so sections can be rearranged like blocks.
  function toClips(part, barNotes, ending) {
    const clips = []
    for (let start = 0; start < bars; start += 4) {
      const notes = []
      for (let b = start; b < Math.min(start + 4, bars); b++) {
        for (const note of barNotes[b] ?? []) notes.push({ ...note, t: note.t + (b - start) * 4 })
      }
      if (notes.length) clips.push({ name: `${part} ${String.fromCharCode(65 + ((start / 4) % 26))}`, start: start * 4, length: 16, notes })
    }
    if (ending?.length) clips.push({ name: `${part} end`, start: bars * 4, length: 4, notes: ending })
    return clips
  }

  const home = voiceChord(key, 0, 60, 3)
  const endings = {
    chords: home.map((n) => ({ t: 0, d: 4, n, v: 0.6 })),
    bass: [{ t: 0, d: 4, n: voiceChord(key, 0, 40, 1)[0], v: 0.75 }],
    drums: intro < bars ? [{ t: 0, d: 0.5, n: CRASH, v: 0.6 }, { t: 0, d: 0.3, n: K, v: 0.9 }] : [],
    arp: []
  }

  for (const part of PARTS) {
    if (!parts.includes(part)) continue
    let clips
    if (part === 'melody') {
      clips = toClips(part, melody({ rng, key, chordAt, bars, intro, density: def.density }), [
        { t: 0, d: 4, n: voiceChord(key, 0, 74, 1)[0], v: 0.7 }
      ])
    } else {
      clips = toClips(part, Array.from({ length: bars }, (_, bar) => writers[part](bar)), endings[part])
    }
    if (clips.length) {
      tracks.push({ part, name: part[0].toUpperCase() + part.slice(1), instrument: def.instruments[part], ...mix[part], clips })
    }
  }

  return { style, bpm: def.bpm, key, bars, progression: chosen, seed, tracks }
}

// A tune over the chords: four-bar phrases shaped A B A C, where the A bars
// share a rhythm and a contour (that repetition is what makes it a tune) and
// the last bar of each phrase comes to rest on a long chord note.
function melody({ rng, key, chordAt, bars, intro, density }) {
  const scale = scaleRange(key, 62, 88)
  const lowest = 2
  const highest = scale.length - 3
  const pool = MOTIFS.filter((m) => m.length <= 2 + Math.round(density * 6))
  const motifA = pick(rng, pool)
  const motifB = pick(rng, pool)
  const rest = [[0, 1], [1, 1], [2, 2]]
  const out = []
  let index = Math.floor(scale.length / 2)
  let direction = rng() < 0.5 ? 1 : -1
  let contourA = null

  const chordPcs = (bar) => new Set(chordTones(key, chordAt(bar)).map((s) => (((key.root + s) % 12) + 12) % 12))
  // The closest scale note that belongs to the bar's chord.
  const nearestChordNote = (from, pcs) => {
    for (let d = 0; d < scale.length; d++) {
      for (const i of direction > 0 ? [from + d, from - d] : [from - d, from + d]) {
        if (i >= lowest && i <= highest && pcs.has(scale[i] % 12)) return i
      }
    }
    return from
  }

  for (let bar = 0; bar < bars; bar++) {
    if (bar < intro) continue
    const inPhrase = (bar - intro) % 4
    const motif = inPhrase === 3 ? rest : inPhrase === 1 ? motifB : motifA
    const pcs = chordPcs(bar)
    const anchor = nearestChordNote(index, pcs)
    const replay = inPhrase === 2 && contourA && contourA.length === motif.length
    const contour = []
    const notes = []
    motif.forEach(([t, d], i) => {
      const last = i === motif.length - 1
      const strong = t % 2 === 0 || d >= 1.5
      if (replay) {
        index = Math.min(highest, Math.max(lowest, anchor + contourA[i]))
        if (strong) index = nearestChordNote(index, pcs)
      } else if (strong || (inPhrase === 3 && last)) {
        if (rng() < 0.3) direction = -direction
        index = nearestChordNote(Math.min(highest, Math.max(lowest, index + direction * Math.floor(rng() * 3))), pcs)
      } else {
        if (rng() < 0.25) direction = -direction
        index += direction
      }
      if (index >= highest) direction = -1
      if (index <= lowest) direction = 1
      index = Math.min(highest, Math.max(lowest, index))
      contour.push(index - anchor)
      notes.push({ t, d: d * (last ? 0.98 : 0.92), n: scale[index], v: Math.min(1, 0.68 + (strong ? 0.1 : 0) + (rng() - 0.5) * 0.08) })
    })
    if (inPhrase === 0) contourA = contour
    out[bar] = notes
  }
  return out
}
