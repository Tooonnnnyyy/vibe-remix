# vibe.remix

**Live: [vibe-remix.vercel.app](https://vibe-remix.vercel.app)**

Play, arrange and live-code music in the browser. Two views share one audio
engine:

- **studio** — instruments simulated in code (piano, violin, cello, flute,
  guitar, drums …), a playable keyboard, and a timeline where recorded or
  drawn clips are moved, trimmed and split like in a video editor.
- **songs** — a library of the songs you hear: drop in a screenshot of a
  player or of a video's BGM tag, the app reads the title, looks the song up
  and saves it, with a tempo you tap, so the studio can write new music at
  that speed.
- **live code** — a [Strudel](https://strudel.cc) editor: the
  [TidalCycles](https://tidalcycles.org) pattern language in JavaScript.

## Run it

```bash
npm install
npm run dev
```

Open the printed localhost URL. The studio opens with a short demo song: press
`Space` to play it, or play the keyboard with `A W S E D F …`. Switch to
**live code** for the Strudel editor: click a preset (or write your own
pattern) and press ▶ play; `ctrl/cmd + enter` also plays.

```bash
npm test          # unit tests (model, transport, instruments, arranger, operations and presets, assistant, audio analysis, song library)
```

Every push to `main` goes live at [vibe-remix.vercel.app](https://vibe-remix.vercel.app)
by itself (the repository is linked to a Vercel project). Tests and a build
also run on every pull request and push (`.github/workflows/deploy-pages.yml`);
that workflow can publish to GitHub Pages as well, if Pages is ever switched on.

To make a production build:

```bash
npm run build
npm run preview
```

## Studio

### No theory needed

The studio is built for people who have never played an instrument.

- **✨ arrange** writes a whole song from a style (pop, lo-fi, ballad, dance,
  cinematic, guofeng 国风): chords, bass, drums, arpeggio and a melody, as
  ordinary clips in 4-bar blocks you can move, cut, re-voice or redraw. Press it
  again for a different take; undo brings the previous song back.
- **scale lock** (on by default) makes every key a note that fits the song's
  key: `A S D F G H J K` walk up the scale, and a press on a key outside the
  scale slides to the nearest note inside it. Notes drawn in the piano roll
  snap the same way, and the rows that fit are tinted.
- **`1`–`7`** (or the pads above the keyboard) play the key's seven chords with
  one finger.

The arranger is rule-based, not a language model: a chord progression, one
rhythm per part that reads the bar's chord, and a melody whose strong notes
land on chord notes (see the comment at the top of `src/studio/arranger.js`).
The same options and seed always give the same song.

### The basics

Each **track** is one instrument. **Clips** are blocks of notes on a track's
lane. The keyboard at the bottom plays the selected track.

| do this | how |
| --- | --- |
| play notes | mouse / touch on the keys, or the computer keys (scale lock off: `A S D F G H J K` white, `W E T Y U` black); `Z` / `X` octave, `C` / `V` velocity; **midi in** for a MIDI keyboard |
| record a take | `R` — one bar of count-in, then play; `R` again to stop. The take becomes a clip on the selected track |
| transport | `Space` play / pause, `M` metronome, `Home` to start, click the ruler to move the playhead |
| new clip | double-click a lane, or **+ clip** |
| move / trim | drag a clip (to other tracks too); drag an edge to trim; `Alt`+drag copies; `Shift`+drag ignores the grid |
| split / duplicate / delete | `Ctrl/⌘ K` at the playhead, `Ctrl/⌘ D`, `Delete`; `Ctrl/⌘ C` / `V` copy and paste at the playhead |
| edit notes | select a clip → piano roll: click adds, drag moves, right edge sets length, double-click deletes, arrows nudge |
| loop | `Shift`+drag in the ruler, or **loop clip** |
| undo / redo | `Ctrl/⌘ Z`, `Ctrl/⌘ Shift Z` |
| save | autosaved in the browser; **save** / **open** a `.vibe.json` file; **export wav** renders the song |

### Instruments are data

An instrument is a *patch*: a plain object the engine turns into sound. The
**instrument** tab has sliders for the common parameters and the full patch as
editable JSON; **save as new** makes a custom instrument stored in the project.

| model | how the sound is made | instruments |
| --- | --- | --- |
| `synth` | oscillators → filter → fixed body resonances (formants) → ADSR envelope, with optional vibrato, FM and noise | violin, cello, strings, flute, clarinet, trumpet, electric piano, organ, bells, bass, lead, pad |
| `piano` | additive struck string: stiff-string (slightly sharp) partials, each with its own two-stage decay, plus hammer noise | piano |
| `pluck` | Karplus–Strong: a noise burst circulating in a tuned delay line | guitar, harp |
| `drums` | one synthesized drum per MIDI note (36 kick, 38 snare, 42 hat …) | drum kit |
| `strudel` | recorded samples from the Strudel library, downloaded on first use | sampled piano, violin, cello, strings, flute, trumpet, guitar, choir |

The models are tuned from the physics, not from recordings; for the most
lifelike piano or violin pick the *Sampled* versions (they need a network
connection, and are left out of WAV export, which renders offline).

### Recordings

**+ audio** (or dropping a file on the studio) adds a recording you have the
right to use — MP3, WAV, M4A, OGG or FLAC — as a clip on its own track. Like
every clip it can be moved, trimmed, split and duplicated without losing
anything, and it is included in **export wav**.

On import the app listens to it and estimates:

- **tempo**, in two steps: autocorrelation of the "onset strength" finds a
  pulse; that pulse and its simple relatives (×2, ÷2, ×3/2 …) are then each
  tried as a click track against the onsets, and the best-fitting one wins.
- **where the beats fall**, so the clip can be lined up with the grid.
- **key**, by comparing how much of each of the 12 note names the recording
  contains with the typical profile of every major and minor key.

An empty song takes the recording's tempo and key straight away; otherwise the
clip editor offers **use its tempo** / **use its key**. With those set, scale
lock, the chord keys and **✨ arrange over it** all fit the recording.

Limits worth knowing: a recording always plays at its own speed (it is never
stretched). The estimates are estimates — outside roughly 70–140 bpm a tempo
may come out an octave away (68 as 136, 174 as 87), and a key may come out as
its relative (C major for A minor, which uses the same notes). The sound is
stored by the browser, not in the project file: opening a project on another
device asks for the same file again and reconnects it.

### Microphone and songs from the library

**🎤 mic** records your voice or an instrument through the microphone onto a new
track while the song plays; press it again to stop. The take lands where
recording started. Use headphones, or the song is recorded too.

In the **songs** tab, **→ track** puts a saved song's 30-second preview on a
studio track and measures its tempo and key, so you can play, arrange and remix
over it. A preview belongs to its rights holder: it is for practising, and is
left out of WAV exports. For a full-length version, import your own copy with
**+ audio**.

### Recording on a phone

**📱 phone** shows a QR code and a link. Open it on a phone, press record, press
stop: the take is uploaded and lands on a new studio track on the computer a
few seconds later. There are no accounts — each computer has one long random
room code, kept in its browser, and the link carries it, so the same link keeps
working. The phone page is only a record button.

This needs a Vercel Blob store connected to the project (Vercel → Storage →
Create → Blob → connect to this project, then redeploy). Without one the
endpoint answers 503 and the app says phone sync is off. Takes are capped at
60 MB, accepted only as audio, deleted from the store as soon as the computer
has them, and expire after a day if never collected. Anyone who has the link
can add a take to that room, so treat it like a private link.

### Code clips

**+ code clip** adds a clip whose notes come from Strudel code instead of
being drawn — the pattern decides *what and when*, the track's instrument makes
the sound:

```js
n("0 [2 4] 7 [4 9]").scale("<A3:minor F3:major C4:major G3:major>")
```

One pattern cycle lasts as many beats as the clip says (4 by default). Trim,
move and split it like any clip, or **bake to notes** to edit the result by
hand. On a drum track, `s("bd [~ bd] sd hh*2")` maps the drum names to the kit.

Code clips are programs: opening a project file runs them, so the app asks
first when a file contains any. Only open project files you trust.

### Presets, the assistant, and the script

**✨ presets & assistant** opens the console in the bottom panel. It has three
parts, and all three write the same thing — a list of **operations**:

- **Presets** are ready-made scripts, like templates in a photo or video app.
  Pick one and it writes the song and plays it. Then cut, move and rearrange
  the clips on the timeline, or play along on the keyboard.
- **The assistant** changes the song from a sentence, in English or Chinese:
  "make it slower and warmer", "give the melody to a flute", "repeat bars 1–8",
  "把鼓换成更轻的". It answers with operations; the app runs them as one undo
  step and shows what each one did.
- **The script** is the list of steps that built the song. Edit it and press
  **▶ run** (`ctrl/cmd + enter`), **export** it as a `.vibescript.json` file to
  share or reuse, and **import** someone else's.

```json
[
  {"op":"song_new","name":"late-night lo-fi","bpm":76,"key_root":2,"key_scale":"minor"},
  {"op":"arrange","style":"lofi","bars":16,"progression":"1637","seed":4201},
  {"op":"track_fx","track":"melody","delay_mix":0.28,"delay_time":1.5,"delay_feedback":0.4,"reverb":0.45}
]
```

A script that starts with `song_new` rebuilds the song from nothing; any other
script is applied on top of the current song. Seeds are written into the
script, so running it again gives the same notes. Edits made by hand on the
timeline are saved in the project (**save**), not in the script.

The operations are `song_new`, `song_set`, `arrange`, `track_add`, `track_set`,
`track_fx`, `track_remove`, `part_regenerate`, `clip_notes`, `clip_pattern`,
`transpose`, `section_repeat`, `section_remove`, `clips_clear` and `loop`;
`src/studio/ops.js` describes each one's fields.

**A conversation, typed or spoken.** The assistant keeps the last eight turns
in mind, so "more", "not that much" and "the other one" work. When a request
could mean very different things it asks first and offers answers to tap;
otherwise it makes the change and suggests next steps. **↶ undo that change**
takes an answer back while it is still the latest edit. For the selected
track it also sees the notes themselves (up to 128 per clip, 256 in all), so
"end the tune higher" can be done precisely.

- **🎙 talk** listens for one spoken request. **☎ call** is hands-free: it
  keeps listening, reads each answer aloud, turns the music down while either
  side is speaking, and ends when you say "hang up", after a long silence, or
  after 40 requests.
- "play", "stop", "undo", "redo" (播放, 暂停, 撤销, 重做) are carried out on the
  spot and never reach the assistant. Noise and half-words are not sent.
- Voice uses the browser's own speech recognition (Chrome, Edge, Safari;
  not Firefox). Most browsers send the audio to their speech service to turn
  it into text; the app only ever sends the text. Typing works everywhere.

This follows what assistants built into other music tools do — Suno's Studio
Chat (sees the selection, asks before guessing, edits are undoable), MAGDA
(requests become commands in the app's own language; notes are sent with caps)
and DAWZY (state is read fresh before each change; every change is reversible).

**Effects.** Each track has a filter (low-pass or high-pass), drive, an echo
timed in beats, and reverb, in the **instrument & effects** tab. The
`track_fx` operation sets the same things.

**Code from outside.** A code clip is a program. Code the assistant writes, or
that arrives in an imported script, runs without asking only when it is a
plain pattern — known pattern functions with text and numbers, nothing else.
The assistant's other code is dropped; an imported script's other code asks
first.

#### Switching the assistant on

The assistant calls the Claude API from a server function (`api/assist.js`), so
the key never reaches the browser. Without a key the rest of the app works and
the assistant says it is not switched on. Set these in the host's environment
(on Vercel: Project → Settings → Environment Variables), then redeploy:

| variable | |
| --- | --- |
| `ANTHROPIC_API_KEY` | required. Each request is billed to this key. |
| `ASSIST_ACCESS_CODE` | visitors must enter the same code (console → access code) before a request is sent to the API. The assistant stays off until this is set, so a key alone cannot be spent by strangers. |
| `ASSIST_OPEN` | set to `1` to let anyone use the assistant without a code — every request is then paid for by the key's owner. |
| `ASSIST_MODEL` | optional. Defaults to `claude-opus-5-5`. |
| `ASSIST_EFFORT` | optional. `low` (default), `medium` or `high`. |

A request sends the sentence, the recent conversation and a compact
description of the song (tempo, key, track and clip names, the selected track's
notes — never audio). In a call every spoken request is one billed request. Requests are capped at 600 characters and
the reply at 8,000 tokens. If a safety classifier declines a request, the API is
allowed to retry it on its default fallback model. To try the screen locally
without a key, run `ASSIST_FAKE=1 npm run dev`: a stand-in that knows the words
"slower", "more", "echo", "new song", "notes", "code" and "ghost".

### How the studio is built

| file | holds |
| --- | --- |
| `src/studio/model.js` | the project as plain data and the pure edits on it (split, duplicate, compile to events) |
| `src/studio/transport.js` | playback clock and lookahead scheduler |
| `src/studio/engine.js` | Web Audio voices, mixer, track effects, reverb, limiter |
| `src/studio/dsp.js` | piano and plucked-string models, WAV encoder |
| `src/studio/analysis.js` | tempo, beat position and key of a recording |
| `src/studio/audio-store.js` | imported recordings: decoding and browser storage |
| `src/studio/instruments.js` | the built-in patches |
| `src/studio/arranger.js` | the song generator behind ✨ arrange |
| `src/studio/ops.js` | operations: the one vocabulary shared by presets, the assistant and scripts |
| `src/studio/presets.js` | the preset scripts, and reading and writing script files |
| `src/studio/console.js` | the console view: presets, assistant, script |
| `src/phone/`, `api/takes.js`, `rec.html` | phone recording: pairing codes, the phone's recorder page, the computer's receiver, the upload endpoint |
| `src/assist/`, `api/assist.js` | the assistant: what it is told (`protocol.js`), the browser side (`client.js`), talking and listening (`voice.js`), the server function |
| `src/studio/music.js` | notes, scales, chords |
| `src/studio/timeline.js`, `pianoroll.js`, `keyboard.js`, `instrument-panel.js` | the four views |
| `src/studio/studio.js` | wires views, store, engine and transport together |
| `src/strudel.js` | Strudel setup, plus the bridges the studio uses (sampled sounds, pattern → notes) |
| `src/library/` | the songs tab: `ocr.js` (screenshot → lines), `text.js` (lines → searches, tap tempo), `search.js` (song lookup), `library.js` (the view) |

## DJ mode

The **dj** tab is two decks and a mixer for the recordings already in the
project: imported files, microphone takes, and song previews. It is built for
people who have never DJed.

- **sync** matches a deck's tempo to the other one (also at half or double
  time, within the tempo fader's ±8%) and lines the beats up.
- **✨ mix to the other deck** performs a whole transition by itself: it starts
  and syncs the other deck, then runs a *fade*, *bass swap*, *filter fade*,
  *echo out* or *cut* over 4, 8 or 16 bars, moving the crossfader, EQ, filter
  and echo for you.
- By hand: play, cue (CDJ style), tempo, nudge, beat loops (½–16 beats), four
  hot cues, three-band EQ with bass kill, a one-knob filter (left darker,
  right thinner), echo timed in beats, level, and an equal-power crossfader.
- Keys shown as Camelot codes, with a line saying whether the two tracks' keys
  and tempos suit each other.
- Keyboard, as in Mixxx: `D`/`L` play, `F`/`;` cue, `1`/`6` sync, `Q`/`U`
  loop, `W E`/`I O` halve and double, `A S`/`J K` nudge, `Z X C V`/`M , . /`
  hot cues (shift clears), `B`/`N` bass kill, `G`/`H` crossfader, `T` mix.

The numbers follow Mixxx where it documents them (EQ split at 246 Hz and
2.5 kHz, a filter that is neutral in the middle); the transitions follow the
ones djay and DJ.Studio automate. `src/dj/mix.js` holds the arithmetic,
`deck.js` the audio, `dj.js` the screen.

## Look

The interface uses the **Neutral** theme of [Astryx](https://github.com/facebook/astryx),
Meta's open-source design system (MIT): an achromatic grey ramp with a
near-white accent and the Figtree typeface, so the only colour on screen is
the music. Its token values and its button, input and focus rules are applied
in plain CSS in `src/theme.css`; Astryx's React components are not used. Dark
mode only.

## Measuring visits (Google Analytics 4)

Off by default. Set `VITE_GA_ID` to a GA4 measurement id (`G-XXXXXXX`) in the
host's environment and rebuild; `src/analytics.js` then loads the Google tag.
Browsers that send "do not track" or Global Privacy Control are not counted.

| event | when | parameters |
| --- | --- | --- |
| `page_view` | a tab is opened (studio, songs, live code) | `page_title`, `page_location` ending in `#tab` |
| `preset_run` | a preset is started | `preset_id` |
| `assistant_request` | the assistant answered or failed | `input` (typed / voice), `outcome`, `changes` |
| `assistant_option` | a suggested next step was tapped | — |
| `toolbar_action` | play, record, arrange, save, export wav … | `action` |
| `console_action`, `songs_action` | talk, call, run / import / export script, song lookups … | `action` |
| `panel_open` | a bottom panel tab is opened | `panel` |

What people type or say, their songs and their files are never sent.

**Campaign links.** Add UTM tags to any link you share and GA4 attributes the
visit to them: `https://vibe-remix.vercel.app/?utm_source=xiaohongshu&utm_medium=social&utm_campaign=launch`.
Keep the values lower-case and reuse them exactly (`utm_source` = where the
link is posted, `utm_medium` = `social` / `email` / `referral` / `qr`,
`utm_campaign` = what you are promoting, `utm_content` = which post or
button). The first source a visitor ever arrived from is also kept as the user
properties `first_source`, `first_medium` and `first_campaign`; to report on
those, register them as user-scoped custom dimensions in GA4 (Admin → Custom
definitions).

## Songs

Streaming services (Spotify, Apple Music, YouTube Music, 汽水音乐, 网易云 …)
license their audio for listening only: it is streamed encrypted, apps get no
access to the sound, and Spotify's developer policy forbids mixing or
overlapping it with other audio outright. So there is no "paste a link and
remix it". To work with an actual recording, import a file you have the right
to use (see *Recordings* above). To collect songs as references, the **songs**
tab does this:

1. **Import a screenshot** — drop, paste (`Ctrl/⌘ V`) or choose one: a
   "now playing" screen, a playlist, or the BGM tag on a short video. The text
   is read in the browser ([Tesseract](https://github.com/naptha/tesseract.js)
   compiled to WebAssembly); the picture is not uploaded. Each line that could
   be a name becomes a button, and the most likely title is searched at once.
   For a playlist, **look up all** searches each song in turn.
2. **Search** — or just type a title and artist. Two public sources are asked:
   Apple's iTunes Search API (artwork, a 30-second preview, the Apple Music
   page) and [LRCLIB](https://lrclib.net) (names and length; wide coverage of
   Chinese songs). Only the search text is sent.
3. **+ add** saves the song to *My songs* (kept in the browser; **export** /
   **import** a file to move it).
4. On a saved song: play the preview, **tap tempo** along with it to measure
   its speed, set the key if you know it, follow the *listen* links to the
   services — and **✨ arrange** opens the studio's arranger at that tempo and
   key. Only the feel is borrowed; the notes are written from scratch.

Reading text off a picture is not exact. Large, sharp text is read well; small
or stylised text can come out wrong, so every result is editable before you
search, and a song can always be added as typed. Apple's search allows about
20 requests a minute; past that the previews pause for a minute and the other
source still answers.

## How live code works

- [`@strudel/web`](https://www.npmjs.com/package/@strudel/web) bundles the
  Strudel engine for the browser. `initStrudel()` wires up the Web Audio
  context and exposes the pattern language (`note`, `s`, `stack`, `jux`, …).
- Presets are plain Strudel code strings — the exact same syntax you'd paste
  into the [strudel.cc REPL](https://strudel.cc).
- `evaluate()` runs the editor content; `hush()` stops everything.

## Presets

| name        | feel                                    |
| ----------- | --------------------------------------- |
| seed        | classic Strudel demo — G minor melody   |
| lofi        | dusty beats + warm saw chords           |
| acid        | squelchy saw bass + four-on-the-floor   |
| ambient     | slow sine pads drifting in F major      |
| 99 nights   | full 88-cycle composition (C# minor, 106 BPM) — see below |

## "99 Nights"

`src/patterns/99-nights.js` holds a full-length vibe remix — 88 cycles across
8 song sections (intro → verse → pre-chorus → drop → verse 2 → bridge →
climax → outro), built from layered Strudel patterns: chord voicings, lead
melodies, arpeggios, basslines, TR-808/909 drums, and atmospheric FX.

It uses the same default sound libraries as the strudel.cc REPL (piano, VCSL
instruments, tidal-drum-machines, and GM soundfonts), which the app loads in
its `prebake`. The only change from a copy-paste of the REPL version is the
removal of two REPL-only visualizer calls (`._pianoroll()` and `._scope()`),
which don't exist in a bare `@strudel/web` build.

## License

Strudel is [AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html). This project
uses it as a dependency and is released under the same license — see
[LICENSE](./LICENSE).
