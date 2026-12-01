import { describe, expect, it } from 'vitest'
import { PARTS, PROGRESSIONS, STYLES, arrange } from '../src/studio/arranger.js'
import { SCALES, chordName, chordTones, degreeToMidi, inScale, parentScale, snapToScale, voiceChord } from '../src/studio/music.js'

const C = { root: 0, scale: 'major' }
const Am = { root: 9, scale: 'minor' }

describe('keys and chords', () => {
  it('knows which notes are in a key and snaps the others', () => {
    expect([60, 62, 64, 65, 67, 69, 71].every((m) => inScale(m, C))).toBe(true)
    expect(inScale(61, C)).toBe(false)
    expect(snapToScale(61, C)).toBe(60) // a tie goes down
    expect(snapToScale(66, C)).toBe(65)
    expect(snapToScale(64, C)).toBe(64)
    expect(snapToScale(63, { root: 0, scale: 'pentatonic' })).toBe(62)
  })

  it('walks up a scale by degree, across octaves', () => {
    expect([0, 1, 2, 7, 8].map((d) => degreeToMidi(C, d, 60))).toEqual([60, 62, 64, 72, 74])
    expect([0, 1, 5].map((d) => degreeToMidi({ root: 2, scale: 'pentatonic' }, d, 60))).toEqual([62, 64, 74])
  })

  it('builds and names the seven chords of a key', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((d) => chordName(C, d))).toEqual(['C', 'Dm', 'Em', 'F', 'G', 'Am', 'B°'])
    expect([0, 2, 3, 4].map((d) => chordName(Am, d))).toEqual(['Am', 'C', 'Dm', 'Em'])
    expect(chordTones(C, 4)).toEqual([7, 11, 14])
    expect(chordName({ root: 0, scale: 'pentatonic' }, 5)).toBe('Am') // borrows the full major scale
    // flat keys spell their black notes with flats, sharp keys with sharps
    expect([0, 5].map((d) => chordName({ root: 2, scale: 'minor' }, d))).toEqual(['Dm', 'Bb'])
    expect(chordName({ root: 5, scale: 'major' }, 3)).toBe('Bb')
    expect(chordName({ root: 9, scale: 'major' }, 2)).toBe('C#m')
  })

  it('voices chords close to a centre note', () => {
    expect(voiceChord(C, 0, 60)).toEqual([55, 60, 64])
    const g = voiceChord(C, 4, 60)
    expect(g.map((n) => n % 12).sort((a, b) => a - b)).toEqual([2, 7, 11])
    expect(g.every((n) => Math.abs(n - 60) <= 6)).toBe(true)
  })
})

const allNotes = (song, part) =>
  song.tracks
    .filter((t) => !part || t.part === part)
    .flatMap((t) => t.clips.flatMap((c) => c.notes.map((n) => ({ ...n, abs: c.start + n.t, clip: c, part: t.part }))))

describe.each(Object.keys(STYLES))('arranging in the %s style', (style) => {
  const key = { root: 7, scale: STYLES[style].scale }
  const song = arrange({ style, key, bars: 16, seed: 42 })

  it('writes every part, in clips that sit inside the song', () => {
    expect(song.tracks.map((t) => t.part)).toEqual(PARTS)
    for (const track of song.tracks) {
      expect(track.clips.length).toBeGreaterThan(0)
      let previousEnd = 0
      for (const clip of track.clips) {
        expect(clip.start).toBeGreaterThanOrEqual(previousEnd) // no overlaps on a track
        expect(clip.start % 4).toBe(0)
        previousEnd = clip.start + clip.length
        expect(clip.notes.length).toBeGreaterThan(0)
        for (const n of clip.notes) {
          expect(n.t).toBeGreaterThanOrEqual(0)
          expect(n.t).toBeLessThan(clip.length)
          expect(n.d).toBeGreaterThan(0)
          expect(n.v).toBeGreaterThan(0)
          expect(n.v).toBeLessThanOrEqual(1)
          expect(Number.isInteger(n.n)).toBe(true)
        }
      }
      expect(previousEnd).toBeLessThanOrEqual((16 + 1) * 4)
    }
  })

  it('keeps every pitched note in the key', () => {
    const full = { root: key.root, scale: parentScale(key.scale) }
    for (const n of allNotes(song).filter((n) => n.part !== 'drums')) {
      expect(inScale(n.n, full), `${n.part} note ${n.n}`).toBe(true)
      expect(n.n).toBeGreaterThanOrEqual(24)
      expect(n.n).toBeLessThanOrEqual(100)
    }
    for (const n of allNotes(song, 'melody')) expect(inScale(n.n, key)).toBe(true)
  })

  it('lands the bass on the root of each bar’s chord', () => {
    for (const n of allNotes(song, 'bass').filter((n) => n.abs % 4 === 0 && n.abs < 64)) {
      const degree = song.progression.degrees[(n.abs / 4) % song.progression.degrees.length]
      const full = { root: key.root, scale: parentScale(key.scale) }
      expect(n.n % 12).toBe((key.root + chordTones(full, degree)[0]) % 12)
    }
  })

  it('ends on the home chord', () => {
    const last = song.tracks.find((t) => t.part === 'chords').clips.at(-1)
    expect(last.start).toBe(64)
    expect(last.notes.map((n) => n.n % 12).sort((a, b) => a - b)).toEqual(
      chordTones({ root: key.root, scale: parentScale(key.scale) }, 0).map((s) => (key.root + s) % 12).sort((a, b) => a - b)
    )
  })
})

describe('arrange options', () => {
  it('is repeatable for a seed and different for another', () => {
    const a = arrange({ style: 'pop', key: C, seed: 7 })
    expect(arrange({ style: 'pop', key: C, seed: 7 })).toEqual(a)
    expect(JSON.stringify(allNotes(arrange({ style: 'pop', key: C, seed: 8, progression: a.progression.id }), 'melody'))).not.toBe(
      JSON.stringify(allNotes(a, 'melody'))
    )
  })

  it('uses the progression asked for, or picks one that fits the key', () => {
    expect(arrange({ key: C, progression: 'canon' }).progression.id).toBe('canon')
    expect(PROGRESSIONS.minor).toContain(arrange({ key: Am, seed: 3 }).progression)
    expect(PROGRESSIONS.major).toContain(arrange({ key: C, progression: 'nope', seed: 3 }).progression)
  })

  it('writes only the parts asked for, and rounds the length to whole phrases', () => {
    const song = arrange({ key: C, parts: ['bass', 'melody'], bars: 6 })
    expect(song.tracks.map((t) => t.part)).toEqual(['bass', 'melody'])
    expect(song.bars).toBe(8)
  })

  it('brings the melody in after the intro and gives each bar a tune', () => {
    const song = arrange({ style: 'pop', key: C, bars: 16, seed: 5 })
    const melody = allNotes(song, 'melody')
    expect(Math.min(...melody.map((n) => n.abs))).toBeGreaterThanOrEqual(16)
    const bars = new Set(melody.filter((n) => n.abs < 64).map((n) => Math.floor(n.abs / 4)))
    expect(bars.size).toBe(12)
    // no leaps wider than an octave between neighbouring notes
    const line = melody.sort((a, b) => a.abs - b.abs).map((n) => n.n)
    for (let i = 1; i < line.length; i++) expect(Math.abs(line[i] - line[i - 1])).toBeLessThanOrEqual(12)
  })

  it('has a scale for every style it names', () => {
    for (const def of Object.values(STYLES)) expect(SCALES[def.scale]).toBeDefined()
  })
})
