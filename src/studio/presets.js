// Preset scripts: ready-made songs to start from, the way a photo or video app
// offers templates. A script is a short list of operations (see ops.js), so a
// preset is readable, editable, and exactly reproducible — the seeds are fixed.
// Run one, then reshape the result on the timeline, by hand or by asking.

export const SCRIPT_VERSION = 1

export const PRESETS = [
  {
    id: 'lofi-study',
    name: 'Late-night lo-fi',
    mood: 'slow · warm · for studying',
    ops: [
      { op: 'song_new', name: 'late-night lo-fi', bpm: 76, key_root: 2, key_scale: 'minor' },
      { op: 'arrange', style: 'lofi', bars: 16, progression: '1637', seed: 4201 },
      { op: 'track_fx', track: 'chords', filter_type: 'lowpass', filter_freq: 1800, delay_mix: 0.18, delay_time: 0.75, delay_feedback: 0.3 },
      { op: 'track_fx', track: 'drums', filter_type: 'lowpass', filter_freq: 5200, drive: 0.12 },
      { op: 'track_fx', track: 'melody', delay_mix: 0.28, delay_time: 1.5, delay_feedback: 0.4, reverb: 0.45 }
    ]
  },
  {
    id: 'sunrise-pop',
    name: 'Sunrise pop',
    mood: 'bright · catchy · four chords',
    ops: [
      { op: 'song_new', name: 'sunrise pop', bpm: 112, key_root: 7, key_scale: 'major' },
      { op: 'arrange', style: 'pop', bars: 16, progression: '1564', seed: 1108 },
      { op: 'track_set', track: 'melody', instrument: 'flute', volume: 0.75 },
      { op: 'track_fx', track: 'arp', delay_mix: 0.22, delay_time: 0.5, delay_feedback: 0.3 }
    ]
  },
  {
    id: 'night-drive',
    name: 'Night drive',
    mood: 'electronic · driving · minor',
    ops: [
      { op: 'song_new', name: 'night drive', bpm: 122, key_root: 9, key_scale: 'minor' },
      { op: 'arrange', style: 'dance', bars: 16, progression: '1764', seed: 3033 },
      { op: 'track_fx', track: 'bass', drive: 0.3, filter_type: 'lowpass', filter_freq: 900 },
      { op: 'track_fx', track: 'arp', delay_mix: 0.3, delay_time: 0.75, delay_feedback: 0.45 },
      { op: 'track_fx', track: 'melody', delay_mix: 0.25, delay_time: 0.5, delay_feedback: 0.35, reverb: 0.4 }
    ]
  },
  {
    id: 'rainy-ballad',
    name: 'Rainy-day ballad',
    mood: 'piano · strings · gentle',
    ops: [
      { op: 'song_new', name: 'rainy-day ballad', bpm: 66, key_root: 0, key_scale: 'major' },
      { op: 'arrange', style: 'ballad', bars: 16, progression: '6415', seed: 2207 },
      { op: 'track_set', track: 'drums', volume: 0.4 },
      { op: 'track_fx', track: 'melody', reverb: 0.5 },
      { op: 'track_fx', track: 'chords', reverb: 0.4 }
    ]
  },
  {
    id: 'trailer',
    name: 'Trailer',
    mood: 'cinematic · big · minor',
    ops: [
      { op: 'song_new', name: 'trailer', bpm: 92, key_root: 4, key_scale: 'minor' },
      { op: 'arrange', style: 'cinematic', bars: 16, progression: '1637', seed: 5150 },
      { op: 'track_fx', track: 'drums', reverb: 0.45, drive: 0.15 },
      { op: 'track_fx', track: 'melody', reverb: 0.5, delay_mix: 0.15, delay_time: 1, delay_feedback: 0.3 }
    ]
  },
  {
    id: 'jiangnan',
    name: 'Jiangnan 江南',
    mood: 'guofeng 国风 · pentatonic · flowing',
    ops: [
      { op: 'song_new', name: 'jiangnan', bpm: 84, key_root: 5, key_scale: 'pentatonic' },
      { op: 'arrange', style: 'guofeng', bars: 16, progression: '4536', seed: 8086 },
      { op: 'track_fx', track: 'arp', reverb: 0.5, delay_mix: 0.2, delay_time: 1, delay_feedback: 0.3 },
      { op: 'track_fx', track: 'melody', reverb: 0.5 }
    ]
  },
  {
    id: 'jam-loop',
    name: 'Jam loop',
    mood: 'a 4-bar backing loop — you play the tune',
    ops: [
      { op: 'song_new', name: 'jam loop', bpm: 96, key_root: 9, key_scale: 'minorPentatonic' },
      { op: 'arrange', style: 'pop', bars: 4, parts: ['chords', 'bass', 'drums'], progression: '1637', seed: 77 },
      { op: 'track_add', name: 'You', instrument: 'epiano' },
      { op: 'track_fx', track: 'You', delay_mix: 0.25, delay_time: 0.75, delay_feedback: 0.35, reverb: 0.35 },
      { op: 'loop', at_bar: 1, to_bar: 4, on: true }
    ]
  },
  {
    id: 'code-groove',
    name: 'Code groove',
    mood: 'drums and bass written as Strudel code',
    ops: [
      { op: 'song_new', name: 'code groove', bpm: 104, key_root: 0, key_scale: 'minor' },
      { op: 'track_add', name: 'Drums', instrument: 'drums' },
      { op: 'clip_pattern', track: 'Drums', at_bar: 1, bars: 8, code: 's("bd [~ bd] sd [~ bd], hh*8")' },
      { op: 'track_add', name: 'Bass', instrument: 'bass' },
      { op: 'clip_pattern', track: 'Bass', at_bar: 1, bars: 8, code: 'note("<c2 c2 eb2 f2>*2").struct("x ~ x x ~ x ~ x")' },
      { op: 'track_add', name: 'Keys', instrument: 'epiano' },
      { op: 'clip_pattern', track: 'Keys', at_bar: 1, bars: 8, code: 'note("<[c4,eb4,g4] [bb3,d4,f4] [ab3,c4,eb4] [g3,bb3,d4]>")' },
      { op: 'track_fx', track: 'Keys', delay_mix: 0.2, delay_time: 0.75, delay_feedback: 0.3 },
      { op: 'loop', at_bar: 1, to_bar: 8, on: true }
    ]
  }
]

// A script as a file: what "export" writes and "import" reads.
export function scriptFile(name, ops) {
  return { vibeScript: SCRIPT_VERSION, name, ops }
}

// Accept a script file, a bare list of operations, or text of either.
export function readScript(input) {
  const data = typeof input === 'string' ? JSON.parse(input) : input
  const ops = Array.isArray(data) ? data : data?.ops
  if (!Array.isArray(ops)) throw new Error('a script is a list of operations, or { "ops": [ … ] }')
  const clean = ops.filter((op) => op && typeof op === 'object' && typeof op.op === 'string')
  if (!clean.length) throw new Error('the script has no operations')
  if (clean.length > 500) throw new Error('the script is too long (500 operations at most)')
  return { name: typeof data?.name === 'string' ? data.name.slice(0, 80) : null, ops: clean }
}
