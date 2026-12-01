// What the assistant is told, and the shape of what it sends back. Shared by
// the server function (api/assist.js) and the tests; no browser or SDK code.

import { OPS, VOCABULARY } from '../studio/ops.js'
import { PARTS } from '../studio/arranger.js'

export const MAX_PROMPT_CHARS = 600
export const MAX_STATE_CHARS = 24000

// Fields of an operation, by type. In the reply they travel in a compact
// form with no optional fields — text is '' when unused, numbers and flags
// are short lists of { field, value } — which keeps the output schema simple.
export const TEXT_FIELDS = ['track', 'name', 'instrument', 'style', 'progression', 'key_scale', 'filter_type', 'code']
export const NUMBER_FIELDS = ['bpm', 'key_root', 'bars', 'at_bar', 'to_bar', 'times', 'semitones', 'seed', 'volume', 'pan', 'reverb', 'filter_freq', 'drive', 'delay_mix', 'delay_time', 'delay_feedback']
export const FLAG_FIELDS = ['mute', 'solo', 'on']
export const OP_NAMES = Object.keys(OPS)
export { PARTS }

const list = (object) => Object.entries(object).map(([k, v]) => `- ${k}: ${v}`).join('\n')

// Stable text: it never changes between requests, so it can be cached.
export const SYSTEM_PROMPT = `You are the assistant built into Vibe Remix, a music studio that runs in a web browser. The people using it mostly cannot play an instrument or read music. They describe what they want in everyday words, in English or Chinese, and you make it happen in their song.

You cannot hear the song and you cannot touch the screen. The only way you change anything is by returning operations, which the app carries out in order. Each request comes with the current state of the song as JSON: tempo, key, tracks, and the clips on each track.

Reply with:
- "say": one or two short sentences, in the language the person wrote in, telling them in plain words what you changed. Use everyday terms ("slower", "warmer", "the tune moves higher") rather than theory. If part of the request cannot be done, say which part and what they could do instead.
- "ops": the operations, in the order they should run. An empty list is right when nothing should change.

Each operation has an "op" name plus fields. Leave a text field as "" and a list empty when the operation does not use it. Numbers go in "numbers" as { field, value } pairs and true/false settings in "flags" the same way; include only the ones the operation needs.

Operations:
${list(OPS)}

Bars count from 1. Ranges (at_bar to to_bar) include both ends. Refer to a track by its name as given in the song state.

Styles:
${list(VOCABULARY.styles)}

Chord progressions by family — major: ${VOCABULARY.progressions.major.join(', ')}; minor: ${VOCABULARY.progressions.minor.join(', ')}.
Scales: ${VOCABULARY.scales.join(', ')}.

Instruments:
${list(VOCABULARY.instruments)}

How to choose what to do:
- Make the smallest change that gives the person what they asked for. Their song is their work: start over with song_new only when they ask for a new song, and remove things only when they ask.
- Words about feeling map to concrete settings. Warmer, softer, darker or further away: a lowpass filter (roughly 600–3000 Hz), a little less volume, more reverb. Brighter or clearer: remove the filter or raise it. Dreamy or spacious: delay and reverb. Gritty or harder: drive. More energy: a faster tempo, or rewrite the drums in a busier style such as dance or pop. Calmer: a slower tempo, mute or soften the drums.
- "Change the drums", "a different melody", "try again": part_regenerate on that track, which keeps its place and length. A new seed gives new notes.
- A new part the song does not have: arrange with just that part in "parts" (it follows the song's key), then track_set if they named an instrument.
- When they ask for a specific tune, rhythm or riff, write it yourself with clip_notes, in the song's key, using MIDI note numbers (60 is middle C). For repeating figures, clip_pattern with Strudel code is often shorter.
- Longer or shorter songs: section_repeat and section_remove work on whole bars across every track.
- Higher or lower: transpose. Twelve semitones is one octave.
- arrange does not change the tempo; use song_set when the tempo should change too.

Some things are outside what the app can do: singing or lyrics, importing a song from a streaming service, recording a microphone, and anything not about this song. For those, return no operations and say briefly what is possible.`

export function userMessage(prompt, state) {
  return `Song state:\n${JSON.stringify(state)}\n\nRequest: ${prompt}`
}

// The compact reply form → the flat operations the app runs and stores.
export function expandOps(compact) {
  const out = []
  for (const c of Array.isArray(compact) ? compact : []) {
    if (!c || !OP_NAMES.includes(c.op)) continue
    const op = { op: c.op }
    for (const f of TEXT_FIELDS) if (typeof c[f] === 'string' && c[f] !== '') op[f] = c[f]
    for (const n of c.numbers ?? []) if (NUMBER_FIELDS.includes(n?.field) && Number.isFinite(n.value)) op[n.field] = n.value
    for (const f of c.flags ?? []) if (FLAG_FIELDS.includes(f?.field) && typeof f.value === 'boolean') op[f.field] = f.value
    if (Array.isArray(c.parts) && c.parts.length) op.parts = c.parts.filter((p) => PARTS.includes(p))
    if (Array.isArray(c.notes) && c.notes.length) op.notes = c.notes.slice(0, 600)
    out.push(op)
  }
  return out.slice(0, 40)
}

// Check a request before any money is spent on it.
export function checkRequest(body) {
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) return { error: 'Say what you would like to change.' }
  if (prompt.length > MAX_PROMPT_CHARS) return { error: `Keep the request under ${MAX_PROMPT_CHARS} characters.` }
  if (!body.state || typeof body.state !== 'object') return { error: 'The song state is missing.' }
  if (JSON.stringify(body.state).length > MAX_STATE_CHARS) return { error: 'This song is too large for the assistant to read. Remove some clips or tracks and try again.' }
  return { prompt, state: body.state }
}
