import { describe, expect, it } from 'vitest'
import { formatPosition, freqToMidi, isBlackKey, midiToFreq, midiToName, nameToMidi, snap, snapCeil, snapFloor } from '../src/studio/music.js'

describe('music helpers', () => {
  it('converts between MIDI numbers and frequencies', () => {
    expect(midiToFreq(69)).toBe(440)
    expect(midiToFreq(60)).toBeCloseTo(261.626, 2)
    expect(freqToMidi(880)).toBeCloseTo(81, 6)
  })

  it('names notes with middle C as C4', () => {
    expect(midiToName(60)).toBe('C4')
    expect(midiToName(61)).toBe('C#4')
    expect(midiToName(21)).toBe('A0')
    expect(isBlackKey(61)).toBe(true)
    expect(isBlackKey(60)).toBe(false)
  })

  it('parses note names, including flats and missing octaves', () => {
    expect(nameToMidi('c4')).toBe(60)
    expect(nameToMidi('C#4')).toBe(61)
    expect(nameToMidi('eb3')).toBe(51)
    expect(nameToMidi('a')).toBe(57) // octave defaults to 3, as in Strudel
    expect(nameToMidi('h2')).toBeNull()
  })

  it('snaps to a grid, and leaves values alone when the grid is off', () => {
    expect(snap(1.13, 0.25)).toBe(1.25)
    expect(snapFloor(1.24, 0.25)).toBe(1)
    expect(snapCeil(1.01, 0.25)).toBe(1.25)
    expect(snapCeil(4, 4)).toBe(4)
    expect(snap(1.13, 0)).toBe(1.13)
  })

  it('prints positions as bar.beat.sixteenth', () => {
    expect(formatPosition(0)).toBe('1.1.1')
    expect(formatPosition(4)).toBe('2.1.1')
    expect(formatPosition(5.75)).toBe('2.2.4')
    expect(formatPosition(-2)).toBe('1.1.1')
  })
})
