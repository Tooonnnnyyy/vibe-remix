# vibe.remix

Play, arrange and live-code music in the browser. Two views share one audio
engine:

- **studio** — instruments simulated in code (piano, violin, cello, flute,
  guitar, drums …), a playable keyboard, and a timeline where recorded or
  drawn clips are moved, trimmed and split like in a video editor.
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
npm test          # unit tests (model, transport scheduler, instrument DSP)
```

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

### How the studio is built

| file | holds |
| --- | --- |
| `src/studio/model.js` | the project as plain data and the pure edits on it (split, duplicate, compile to events) |
| `src/studio/transport.js` | playback clock and lookahead scheduler |
| `src/studio/engine.js` | Web Audio voices, mixer, reverb, limiter |
| `src/studio/dsp.js` | piano and plucked-string models, WAV encoder |
| `src/studio/instruments.js` | the built-in patches |
| `src/studio/arranger.js` | the song generator behind ✨ arrange |
| `src/studio/music.js` | notes, scales, chords |
| `src/studio/timeline.js`, `pianoroll.js`, `keyboard.js`, `instrument-panel.js` | the four views |
| `src/studio/studio.js` | wires views, store, engine and transport together |
| `src/strudel.js` | Strudel setup, plus the bridges the studio uses (sampled sounds, pattern → notes) |

### Songs from streaming services

There is no "paste a Spotify / Apple Music / YouTube Music / 汽水音乐 link and
remix it". Their audio is licensed for listening only: the services stream it
encrypted, give apps no access to the sound itself, and (Spotify says so
outright in its developer policy) forbid mixing or overlapping it with other
audio. The route that does work for remixing a recording is importing an audio
file you have the rights to — not built yet.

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
