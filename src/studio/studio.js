// The studio controller: owns the engine, transport and store, and wires the
// views to them. Views never talk to each other — they call `actions` here
// and re-render when the store says something changed.

import { AudioEngine } from './engine.js'
import { Transport } from './transport.js'
import { createStore } from './store.js'
import { createTimeline } from './timeline.js'
import { createPianoRoll } from './pianoroll.js'
import { createKeyboard } from './keyboard.js'
import { createInstrumentPanel } from './instrument-panel.js'
import { createConsole } from './console.js'
import { applyOps, describeProject, tidyOps, unvettedCode } from './ops.js'
import { readScript, scriptFile } from './presets.js'
import { accessCode, askAssistant } from '../assist/client.js'
import { buildDemo } from './demo.js'
import { BUILTIN_PATCHES, resolvePatch } from './instruments.js'
import { createAudioStore } from './audio-store.js'
import {
  addClip,
  addTrack,
  audibleTrackIds,
  audioBeats,
  setBpm,
  clipEnd,
  compile,
  createProject,
  duplicateClip,
  findClip,
  findTrack,
  normalizeProject,
  projectLength,
  quantizeNotes,
  removeClip,
  removeTrack,
  splitClip,
  uid
} from './model.js'
import { KEY_NAMES, SCALE_LABELS, chordName, clamp, formatPosition, formatSeconds, snapCeil, snapFloor } from './music.js'
import { STYLES, arrange, progressionsFor } from './arranger.js'
import { encodeWav } from './dsp.js'
import { esc, isTyping } from './dom.js'

const STORAGE_KEY = 'vibe-remix:studio:v1'
const $ = (root, sel) => root.querySelector(sel)

export function initStudio(root, { getAudioContext, strudelBridge, patternToNotes, assistant = askAssistant }) {
  const ctx = getAudioContext()
  const engine = new AudioEngine(ctx, { strudel: strudelBridge })
  const store = createStore(loadSaved() ?? buildDemo())
  const isActive = () => !root.hidden
  const audio = createAudioStore(ctx)

  // ---- compiled events -----------------------------------------------------

  // Notes of pattern clips are generated asynchronously from their code and
  // cached per clip until the code or the clip's window changes.
  const patterns = new Map()
  function notesFor(clip) {
    if (clip.kind !== 'pattern') return clip.notes
    const key = [clip.code, clip.offset, clip.length, clip.cycleBeats].join('|')
    let entry = patterns.get(clip.id)
    if (!entry || entry.key !== key) {
      entry = { key, notes: entry?.notes ?? [], error: null }
      patterns.set(clip.id, entry)
      const mine = entry
      patternToNotes(clip.code, clip.offset, clip.offset + clip.length, clip.cycleBeats)
        .then((notes) => (mine.notes = notes))
        .catch((err) => {
          mine.notes = []
          mine.error = String(err?.message ?? err)
        })
        .finally(() => patterns.get(clip.id) === mine && store.emit('pattern'))
    }
    return entry.notes
  }
  const patternError = (clip) => (clip.kind === 'pattern' ? (patterns.get(clip.id)?.error ?? null) : null)

  let events = null
  const getEvents = () => (events ??= compile(store.project, { notesFor }))

  // ---- transport -----------------------------------------------------------

  let scheduled = [] // voices started by the timeline (as opposed to played live)
  const transport = new Transport({
    ctx,
    getState: () => ({
      bpm: store.project.bpm,
      beatsPerBar: store.project.beatsPerBar,
      loop: store.project.loop,
      events: getEvents(),
      end: projectLength(store.project)
    }),
    schedule(event, time, seconds) {
      if (event.audio) {
        const buffer = audio.get(event.audio)
        const spb = 60 / store.project.bpm
        if (buffer) scheduled.push(engine.playBuffer(buffer, time, (event.offset + (event.skip ?? 0)) * spb, seconds, event.trackId, event.v))
        return
      }
      const patch = resolvePatch(store.project, event.instrument)
      scheduled.push(engine.play(patch, event.n, event.v, time, seconds, event.trackId))
      if (scheduled.length > 256) scheduled = scheduled.filter((v) => !v.dead)
    },
    click: (time, accent) => engine.click(time, accent),
    onStop() {
      silenceTimeline()
      finishRecording()
      updateBar()
    }
  })
  transport.onJump = silenceTimeline

  function silenceTimeline() {
    for (const voice of scheduled) if (!voice.dead) voice.kill()
    scheduled = []
  }

  function togglePlay() {
    if (transport.playing) transport.stop()
    else transport.play()
    updateBar()
  }

  // ---- live playing and recording ------------------------------------------

  const held = new Map() // midi → { voice, beat, trackId, velocity, down }
  let rec = null // { trackId, start, origin, notes }

  const selectedTrack = () => findTrack(store.project, store.view.selectedTrackId)

  function noteOn(midi, velocity = store.view.velocity) {
    if (ctx.state === 'suspended') ctx.resume()
    const track = selectedTrack()
    if (!track) return toast('Add a track first — the keyboard plays the selected track.')
    if (resolvePatch(store.project, track.instrument).model === 'audio') {
      return toast('This track holds a recording. Select an instrument track to play the keyboard.')
    }
    if (held.has(midi)) finishNote(midi)
    const voice = engine.noteOn(resolvePatch(store.project, track.instrument), midi, velocity, ctx.currentTime, track.id)
    held.set(midi, { voice, beat: transport.currentBeat(), trackId: track.id, velocity, down: true })
    keyboard.setDown(midi, true)
  }

  function noteOff(midi) {
    const note = held.get(midi)
    if (!note) return
    keyboard.setDown(midi, false)
    note.down = false
    if (!store.view.sustain) finishNote(midi)
  }

  function finishNote(midi) {
    const note = held.get(midi)
    if (!note) return
    held.delete(midi)
    note.voice.release()
    keyboard.setDown(midi, false)
    if (rec && note.trackId === rec.trackId) {
      const end = transport.currentBeat()
      if (end > rec.start) {
        const begin = Math.max(note.beat, rec.start)
        rec.notes.push({ t: begin - rec.origin, d: Math.max(0.05, end - begin), n: midi, v: note.velocity })
      }
    }
  }

  function releaseAll() {
    for (const midi of [...held.keys()]) finishNote(midi)
  }

  function setSustain(on) {
    store.view.sustain = on
    if (!on) for (const [midi, note] of [...held]) if (!note.down) finishNote(midi)
  }

  function toggleRecord() {
    if (transport.recording) return transport.stop()
    const track = selectedTrack()
    if (!track) return toast('Select a track to record onto.')
    if (transport.playing) transport.stop()
    const start = transport.position
    rec = { trackId: track.id, start, origin: snapFloor(start, 1), notes: [] }
    transport.recording = true
    // One bar of clicks before the take, so there is time to get ready.
    transport.play(start - (store.view.countIn ? store.project.beatsPerBar : 0))
    updateBar()
    toast('Recording — play the keyboard. Press R or ■ to finish.')
  }

  function finishRecording() {
    if (!rec) return
    const take = rec
    releaseAll() // also writes still-held notes into the take
    rec = null
    timeline.setRecording(null)
    if (!take.notes.length) return
    const bar = store.project.beatsPerBar
    const clip = store.change((project) => {
      const end = take.notes.reduce((max, n) => Math.max(max, n.t + n.d), 0)
      const made = addClip(project, {
        trackId: take.trackId,
        start: take.origin,
        length: Math.max(bar, snapCeil(end, bar)),
        name: 'take',
        notes: take.notes
      })
      if (store.view.quantizeRec && store.view.snap) quantizeNotes(made.notes, store.view.snap)
      return made
    })
    transport.position = take.start
    select({ trackId: clip.trackId, clipId: clip.id })
    toast(`Recorded ${take.notes.length} note${take.notes.length > 1 ? 's' : ''}.`)
  }

  // ---- recordings -----------------------------------------------------------

  const keyText = (key) => `${chordName({ root: key.root, scale: 'major' }, 0)} ${key.scale}`

  // Bring recordings the project mentions back from browser storage.
  function loadAudio() {
    const ids = Object.keys(store.project.audio)
    Promise.all(ids.map((id) => audio.load(id))).then((found) => {
      if (ids.length) store.emit('pattern') // redraw: clips know now whether their sound is there
      const missing = found.filter((ok) => !ok).length
      if (missing) toast(`${missing} recording${missing > 1 ? 's are' : ' is'} not on this device. Import the same file again to reconnect it.`)
    })
  }

  // `take`: a recording just made here — it goes where recording started
  // ({ at: beat }) and never changes the song's tempo or name.
  async function importAudio(files, take = null, mark = null) {
    const list = [...files].filter((f) => f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|oga|flac|opus|webm)$/i.test(f.name))
    if (!list.length) return toast('That is not an audio file. Use MP3, WAV, M4A, OGG or FLAC.')
    if (ctx.state === 'suspended') ctx.resume()
    for (const file of list) {
      toast(`Reading “${file.name}” and listening for its tempo and key…`)
      try {
        // The same file as a recording that went missing? Reconnect it.
        const stem = file.name.replace(/\.[a-z0-9]{2,5}$/i, '')
        const lost = Object.entries(store.project.audio).find(([id, a]) => !audio.has(id) && a.name === stem)
        const id = lost?.[0] ?? uid('aud')
        const { asset, stored } = await audio.add(id, file)
        if (mark) Object.assign(asset, mark)
        if (lost) {
          store.emit('pattern')
          toast(`Reconnected “${asset.name}”.`)
          continue
        }
        const fresh = !take && store.project.clips.length === 0
        const bar = store.project.beatsPerBar
        const clip = store.change((p) => {
          p.audio[id] = asset
          // An empty song takes its tempo and key from the recording.
          const follow = fresh && asset.bpm
          if (follow) p.bpm = clamp(Math.round(asset.bpm), 20, 300)
          if (fresh && asset.key) p.key = asset.key
          if (fresh) p.name = asset.name.slice(0, 60)
          const track = addTrack(p, { instrument: 'audio', name: asset.name.slice(0, 40), reverb: 0, volume: 0.8 })
          const offset = follow ? (asset.firstBeat * p.bpm) / 60 : 0
          return addClip(p, {
            trackId: track.id,
            kind: 'audio',
            audioId: id,
            gain: 1,
            name: asset.name.slice(0, 40),
            start: take ? Math.max(0, take.at) : fresh ? 0 : snapFloor(Math.max(0, transport.currentBeat()), bar),
            offset,
            length: audioBeats(p, asset) - offset
          })
        })
        select({ trackId: clip.trackId, clipId: clip.id })
        const heard = [asset.bpm ? `about ${asset.bpm} bpm` : 'no steady beat found', asset.key ? `key ${keyText(asset.key)}` : null].filter(Boolean).join(', ')
        toast(`Imported “${asset.name}”: ${heard} (estimates).${fresh && asset.bpm ? ' The song now uses that tempo and key.' : ''}${stored ? '' : ' The browser would not store the file, so it will need importing again after a reload.'}`)
      } catch (err) {
        toast(`Could not import “${file.name}”: ${err.message}.`)
      }
    }
  }

  // ---- actions (what the views can ask for) --------------------------------

  function select({ trackId = store.view.selectedTrackId, clipId = store.view.selectedClipId }) {
    const { view } = store
    if (trackId === view.selectedTrackId && clipId === view.selectedClipId) return
    if (clipId !== view.selectedClipId) view.selectedNotes = new Set()
    if (trackId !== view.selectedTrackId) releaseAll()
    view.selectedTrackId = trackId
    view.selectedClipId = clipId
    if (clipId) setPanel('clip')
    store.emit('view')
    warmKeyboard()
  }

  function ownPatch(id) {
    // Editing a built-in copies it into the project first, so the change is
    // saved with the song and can be reset.
    return (store.project.patches[id] ??= structuredClone(resolvePatch(store.project, id)))
  }

  const selectedClip = () => findClip(store.project, store.view.selectedClipId)

  function editNotes(mutate) {
    const clip = selectedClip()
    if (!clip || clip.kind !== 'notes') return
    const sel = store.view.selectedNotes
    const notes = sel.size ? clip.notes.filter((n) => sel.has(n.id)) : clip.notes
    if (notes.length) store.change(() => mutate(notes, clip))
  }

  const actions = {
    notesFor,
    patternError,
    select,
    selectTrack: (trackId) => select({ trackId, clipId: null }),
    seek(beat) {
      transport.seek(beat)
      updateBar()
    },
    noteOn,
    noteOff,
    releaseAll,
    setSustain,
    toast,
    ownPatch,
    setKey(change) {
      releaseAll()
      store.change((p) => (p.key = { ...p.key, ...change }))
    },

    // ---- recordings ----
    importAudio,
    audioInfo(clip) {
      const asset = store.project.audio[clip.audioId]
      return asset ? { asset, ready: audio.has(clip.audioId) } : null
    },
    // The furthest a clip's right edge may be dragged: a recording has an end.
    maxLength(clip) {
      const asset = clip.kind === 'audio' && store.project.audio[clip.audioId]
      return asset ? Math.max(0.125, audioBeats(store.project, asset) - clip.offset) : Infinity
    },
    useAudioTempo(clipId) {
      const clip = findClip(store.project, clipId)
      const asset = clip && store.project.audio[clip.audioId]
      if (!asset?.bpm) return
      store.change((p) => {
        setBpm(p, clamp(Math.round(asset.bpm), 20, 300))
        // Line the recording's beats up with the grid: start the clip on its first beat.
        const first = (asset.firstBeat * p.bpm) / 60
        if (clip.offset < first) {
          clip.length -= first - clip.offset
          clip.offset = first
        }
      })
      toast(`Song tempo set to ${store.project.bpm} bpm and the recording lined up with the grid. Shift-drag the clip to nudge it if the beat is off.`)
    },
    useAudioKey(clipId) {
      const asset = store.project.audio[findClip(store.project, clipId)?.audioId]
      if (asset?.key) actions.setKey(asset.key)
    },
    setClipGain(clipId, gain, commit) {
      store.begin()
      findClip(store.project, clipId).gain = gain
      commit ? store.end('mix') : store.emit('mix')
    },
    arrangeOver(clipId) {
      const clip = findClip(store.project, clipId)
      const asset = clip && store.project.audio[clip.audioId]
      if (!asset) return
      transport.seek(clip.start)
      openArranger({ title: asset.name, key: asset.key ?? store.project.key, bpm: null, over: true })
    },

    preview(midi, velocity = 0.8) {
      if (ctx.state === 'suspended') ctx.resume()
      const track = findTrack(store.project, selectedClip()?.trackId) ?? selectedTrack()
      if (!track) return
      engine.play(resolvePatch(store.project, track.instrument), midi, velocity, ctx.currentTime, 0.3, track.id)
    },

    keyboardLabel() {
      const track = selectedTrack()
      if (!track) return 'no track selected'
      const patch = resolvePatch(store.project, track.instrument)
      return `<b style="color:${esc(track.color)}">${esc(patch.name ?? track.instrument)}</b><span>plays track “${esc(track.name)}”</span>`
    },

    addTrack(instrument) {
      const track = store.change((p) => addTrack(p, { instrument, name: resolvePatch(p, instrument).name ?? instrument }))
      select({ trackId: track.id, clipId: null })
    },
    removeTrack(trackId) {
      store.change((p) => removeTrack(p, trackId))
      engine.removeChannel(trackId)
      if (!findTrack(store.project, store.view.selectedTrackId)) select({ trackId: store.project.tracks[0]?.id ?? null, clipId: null })
    },
    updateTrack(trackId, mutate) {
      store.change((p) => mutate(findTrack(p, trackId)))
    },
    setInstrument(trackId, instrument) {
      store.change((p) => {
        const track = findTrack(p, trackId)
        const oldName = resolvePatch(p, track.instrument).name
        track.instrument = instrument
        // Keep the track name in step unless the user renamed it.
        if (track.name === oldName) track.name = resolvePatch(p, instrument).name ?? instrument
      })
      warmKeyboard()
    },

    createClip(trackId, start, kind = 'notes') {
      const clip = store.change((p) => addClip(p, { trackId, start, length: p.beatsPerBar, kind }))
      select({ trackId, clipId: clip.id })
    },

    deleteNotes(ids) {
      const clip = selectedClip()
      if (!clip) return
      const gone = new Set(ids)
      store.change(() => (clip.notes = clip.notes.filter((n) => !gone.has(n.id))))
      for (const id of gone) store.view.selectedNotes.delete(id)
    },
    quantize: () => editNotes((notes) => quantizeNotes(notes, store.view.snap || 0.25)),
    transpose: (semitones) => editNotes((notes) => notes.forEach((n) => (n.n = clamp(n.n + semitones, 0, 127)))),
    nudge(dBeat, dPitch) {
      if (!store.view.selectedNotes.size) return
      editNotes((notes) =>
        notes.forEach((n) => {
          n.t = Math.max(0, n.t + dBeat)
          n.n = clamp(n.n + dPitch, 0, 127)
        })
      )
    },

    setPatternCode(clipId, code, cycleBeats) {
      store.change((p) => {
        const clip = findClip(p, clipId)
        clip.code = code
        if (cycleBeats > 0) clip.cycleBeats = cycleBeats
      })
    },
    bakePattern(clipId) {
      const clip = findClip(store.project, clipId)
      if (!clip || patternError(clip)) return
      const notes = notesFor(clip)
      store.change(() => {
        clip.kind = 'notes'
        clip.notes = notes.map((n) => ({ ...n, id: uid('n') }))
        clip.name = clip.name === 'pattern' ? 'baked' : clip.name
      })
      patterns.delete(clip.id)
    },

    clonePatch(trackId) {
      store.change((p) => {
        const track = findTrack(p, trackId)
        const patch = structuredClone(resolvePatch(p, track.instrument))
        patch.name = `${patch.name ?? track.instrument} (custom)`
        const id = uid('custom')
        p.patches[id] = patch
        track.instrument = id
      })
    },
    resetPatch(id) {
      if (BUILTIN_PATCHES[id]) store.change((p) => delete p.patches[id])
    },
    replacePatch(id, patch) {
      store.change((p) => (p.patches[id] = patch))
    }
  }

  // ---- a song from the library ---------------------------------------------

  // Put a saved song's 30-second preview on a track to practise and remix
  // over. Returns what was heard in it ({ bpm, key }) so the library can keep it.
  async function addSongPreview(song) {
    if (!song?.previewUrl) {
      toast('This song has no preview to load. Import your own copy with + audio instead.')
      return null
    }
    toast(`Fetching the preview of “${song.title}”…`)
    let blob
    try {
      const response = await fetch(song.previewUrl)
      if (!response.ok) throw new Error(String(response.status))
      blob = await response.blob()
    } catch {
      toast('The preview could not be downloaded. Import your own copy with + audio instead.')
      return null
    }
    const name = `${song.title}${song.artist ? ` — ${song.artist}` : ''} (preview)`.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 80)
    const before = new Set(Object.keys(store.project.audio))
    await importAudio([new File([blob], `${name}.m4a`, { type: 'audio/mp4' })], null, { preview: true })
    const id = Object.keys(store.project.audio).find((k) => !before.has(k))
    const asset = id ? store.project.audio[id] : null
    if (asset) toast(`“${song.title}” is on a track: ${asset.bpm ? `about ${asset.bpm} bpm` : 'no steady beat found'}${asset.key ? `, key ${keyText(asset.key)}` : ''}. It is a 30-second preview — practise and remix over it; it is left out of WAV exports.`)
    return asset ? { bpm: asset.bpm, key: asset.key } : null
  }

  // ---- microphone ----------------------------------------------------------

  // Record the microphone onto a new audio track while the song plays, so a
  // voice or an instrument in the room can be laid over it.
  let mic = null // { recorder, stream, chunks, at }
  async function toggleMic() {
    if (mic) return mic.recorder.stop()
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder !== 'function') {
      return toast('This browser cannot record from a microphone.')
    }
    let stream
    try {
      // Music, not a phone call: leave the sound as the microphone hears it.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    } catch (err) {
      return toast(err?.name === 'NotAllowedError' ? 'The microphone is blocked for this site. Allow it in the address bar, then try again.' : 'No microphone could be opened.')
    }
    if (ctx.state === 'suspended') ctx.resume()
    const recorder = new MediaRecorder(stream)
    const take = (mic = { recorder, stream, chunks: [], at: Math.max(0, transport.currentBeat()) })
    recorder.ondataavailable = (e) => e.data.size && take.chunks.push(e.data)
    recorder.onstop = async () => {
      mic = null
      stream.getTracks().forEach((t) => t.stop())
      updateBar()
      if (transport.playing) transport.stop()
      const type = recorder.mimeType || take.chunks[0]?.type || 'audio/webm'
      const blob = new Blob(take.chunks, { type })
      if (blob.size < 2000) return toast('Nothing was recorded.')
      const stamp = new Date().toTimeString().slice(0, 5).replace(':', '.')
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'
      await importAudio([new File([blob], `mic take ${stamp}.${ext}`, { type: type.split(';')[0] })], { at: take.at })
    }
    recorder.start()
    if (!transport.playing) transport.play()
    updateBar()
    toast('Recording the microphone — press mic again to stop. Headphones keep the song out of the take.')
  }

  // ---- arranger ------------------------------------------------------------

  const arr = { dialog: $(root, '#st-arr'), form: $(root, '#st-arr-form') }
  const field = (name) => arr.form.elements[name]
  const FRIENDLY_ROOTS = [0, 7, 2, 9, 5, 4] // C G D A F E: easy keys when "any" is chosen

  field('style').innerHTML = Object.entries(STYLES).map(([id, def]) => `<option value="${id}">${esc(def.name)}</option>`).join('')
  field('scale').innerHTML = `<option value="auto">auto — what suits the style</option>` + Object.entries(SCALE_LABELS).map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('')
  field('root').innerHTML = `<option value="any">any</option>` + KEY_NAMES.map((name, i) => `<option value="${i}">${name}</option>`).join('')

  const arrangeScale = () => (field('scale').value === 'auto' ? STYLES[field('style').value].scale : field('scale').value)

  // The chord choices depend on the mood (major or minor family); show them
  // both as numbers and as the actual chords in the chosen key.
  function fillProgressions() {
    const select = field('progression')
    const previous = select.value
    const root = field('root').value === 'any' ? 0 : Number(field('root').value)
    const key = { root, scale: arrangeScale() }
    select.innerHTML =
      `<option value="">surprise me</option>` +
      progressionsFor(key)
        .map((p) => `<option value="${p.id}">${esc(p.label)} → ${p.degrees.map((d) => chordName(key, d)).join(' ')}</option>`)
        .join('')
    if ([...select.options].some((o) => o.value === previous)) select.value = previous
  }
  arr.form.addEventListener('change', (e) => {
    if (['style', 'scale', 'root'].includes(e.target.name)) fillProgressions()
  })

  // Set when the arranger is opened from a saved song: its tempo (and key,
  // if known) replace the style's own. Only the feel is borrowed — the notes
  // are still written from scratch.
  let like = null
  const fromEl = $(root, '#st-arr-from')

  function openArranger(preset = null) {
    like = preset
    if (like?.key) {
      field('root').value = String(like.key.root)
      field('scale').value = like.key.scale
    } else if (store.project.clips.length) {
      // Offer to stay in the song's key when adding to it.
      field('root').value = String(store.project.key.root)
    }
    fromEl.hidden = !like
    if (like?.over) {
      field('mode').value = 'add'
      fromEl.textContent = `Parts to play along with “${like.title}”, starting where its clip starts, in this song's tempo (${store.project.bpm} bpm). They only fit if that tempo matches the recording.`
    } else if (like) {
      fromEl.textContent = like.bpm
        ? `At the tempo of “${like.title}” — ${like.bpm} bpm${like.key ? ', in its key' : ''}. New notes; nothing is copied from the song.`
        : `For “${like.title}”. Its tempo is not set yet (tap it in the songs tab), so the style's own tempo is used.`
    }
    fillProgressions()
    arr.dialog.returnValue = 'cancel'
    arr.dialog.showModal()
  }

  arr.dialog.addEventListener('close', () => {
    if (arr.dialog.returnValue !== 'go') return
    const parts = [...arr.form.querySelectorAll('[name="part"]:checked')].map((el) => el.value)
    if (!parts.length) return toast('Tick at least one part to generate.')
    const style = field('style').value
    const root = field('root').value === 'any' ? FRIENDLY_ROOTS[Math.floor(Math.random() * FRIENDLY_ROOTS.length)] : Number(field('root').value)
    const song = arrange({
      style,
      key: { root, scale: arrangeScale() },
      bars: Number(field('bars').value),
      progression: field('progression').value || undefined,
      parts,
      seed: Math.floor(Math.random() * 2 ** 31)
    })
    const fresh = field('mode').value === 'new'
    const bar = store.project.beatsPerBar
    const offset = fresh ? 0 : snapFloor(Math.max(0, transport.currentBeat()), bar)
    transport.stop({ rewindTo: offset })
    const made = store.change((p) => {
      if (fresh) {
        p.tracks = []
        p.clips = []
        p.bpm = like?.bpm ? clamp(like.bpm, 40, 220) : song.bpm
        p.loop = { on: false, start: 0, end: bar * 4 }
        p.name = `${STYLES[style].name.split(' ')[0].toLowerCase()} in ${chordName(song.key, 0)}`
      }
      p.key = song.key
      return song.tracks.map((t) => {
        const track = addTrack(p, { instrument: t.instrument, name: t.name, volume: t.volume, pan: t.pan, reverb: t.reverb })
        for (const c of t.clips) addClip(p, { trackId: track.id, start: c.start + offset, length: c.length, name: c.name, notes: c.notes })
        return track
      })
    })
    select({ trackId: (made.find((t) => t.name === 'Melody') ?? made[0]).id, clipId: null })
    const chordsText = song.progression.degrees.map((d) => chordName(song.key, d)).join(' – ')
    toast(`${STYLES[style].name} in ${chordName(song.key, 0)} · ${chordsText}. Press Space to hear it; ✨ again for another take.`)
  })

  // ---- clip commands -------------------------------------------------------

  let clipboard = null

  const commands = {
    split() {
      const clip = selectedClip()
      if (!clip) return toast('Select a clip, put the playhead where you want the cut, then split.')
      const beat = transport.currentBeat()
      const parts = store.change((p) => splitClip(p, clip.id, beat))
      if (!parts) toast('The playhead is not inside the selected clip.')
    },
    duplicate() {
      const clip = selectedClip()
      if (!clip) return
      const copy = store.change((p) => duplicateClip(p, clip.id))
      select({ clipId: copy.id })
    },
    remove() {
      const { view } = store
      if (view.focus === 'roll' && view.selectedNotes.size) return actions.deleteNotes([...view.selectedNotes])
      const clip = selectedClip()
      if (!clip) return
      store.change((p) => removeClip(p, clip.id))
      patterns.delete(clip.id)
      select({ clipId: null })
    },
    copy() {
      const clip = selectedClip()
      if (clip) clipboard = JSON.stringify(clip)
    },
    paste() {
      const track = selectedTrack()
      if (!clipboard || !track) return
      const { id, notes, ...rest } = JSON.parse(clipboard)
      const clip = store.change((p) =>
        addClip(p, { ...rest, notes, trackId: track.id, start: snapFloor(transport.currentBeat(), store.view.snap || 0.25) })
      )
      select({ clipId: clip.id })
    },
    loopSelection() {
      const clip = selectedClip()
      store.change((p) => {
        if (clip) p.loop = { on: true, start: clip.start, end: clipEnd(clip) }
        else p.loop.on = !p.loop.on
      })
    },
    newClip(kind = 'notes') {
      const track = selectedTrack()
      if (!track) return toast('Select a track first.')
      actions.createClip(track.id, snapFloor(transport.currentBeat(), store.project.beatsPerBar), kind)
    },
    zoom(factor) {
      store.view.ppb = clamp(store.view.ppb * factor, 6, 160)
      timeline.render()
    },
    undo: () => store.undo() || toast('Nothing to undo.'),
    redo: () => store.redo() || toast('Nothing to redo.')
  }

  // ---- scripts: presets, the assistant, import and export -----------------

  // Run operations as one undoable step and record the ones that worked in
  // the song's script. A script that opens with song_new rebuilds the song,
  // so it replaces the recorded script; anything else is added to it.
  function runOps(ops) {
    const steps = structuredClone(ops) // running fills in seeds; leave the caller's copy alone
    const fresh = steps[0]?.op === 'song_new'
    if (fresh) {
      transport.stop({ rewindTo: 0 })
      patterns.clear()
    }
    const results = store.change((p) => {
      const log = applyOps(p, steps)
      const done = tidyOps(steps.filter((_, i) => log[i].ok))
      p.script = fresh ? done : [...(p.script ?? []), ...done]
      return log
    })
    if (fresh || !selectedTrack()) {
      // Prefer a track left empty for playing along, then the tune.
      const { tracks, clips } = store.project
      const pick = tracks.find((t) => !clips.some((c) => c.trackId === t.id)) ?? tracks.find((t) => t.gen?.part === 'melody') ?? tracks[0]
      select({ trackId: pick?.id ?? null, clipId: null })
    }
    return results
  }

  // Code clips are programs. Ours and plain patterns run as they are; anything
  // else that came from a file or a paste needs a deliberate yes first.
  function confirmCode(ops) {
    const risky = unvettedCode(ops)
    if (!risky.length) return true
    return confirm(`This script contains ${risky.length} code clip${risky.length > 1 ? 's' : ''} that ${risky.length > 1 ? 'are' : 'is'} more than a plain pattern. The code will run in this page.\n\nOnly continue if you wrote it or trust where it came from.`)
  }

  function runScript(ops, { ask: needsYes = false } = {}) {
    if (needsYes && !confirmCode(ops)) return null
    return runOps(ops)
  }

  function runPreset(preset) {
    const results = runOps(preset.ops)
    transport.play(0)
    updateBar()
    return results
  }

  // Ask the assistant for a change. It answers with operations; they run here.
  // `history` is the conversation so far; `signal` cancels the request.
  async function ask(prompt, { history = [], signal } = {}) {
    const state = describeProject(store.project, { selectedTrackId: store.view.selectedTrackId, playheadBeat: Math.max(0, transport.currentBeat()) })
    const answer = await assistant(prompt, state, { history, signal })
    if (answer.error) return answer
    // Never run code the assistant wrote unless it is a plain pattern.
    const blocked = unvettedCode(answer.ops)
    const ops = answer.ops.filter((op) => !blocked.includes(op))
    const log = ops.length ? runOps(ops) : []
    // A change can be taken back from its answer for as long as it is still
    // the latest edit; this marks the song's revision right after it.
    const changed = log.some((line) => line.ok)
    return { say: answer.say, log, blocked: blocked.length, options: answer.options ?? [], undoMark: changed ? store.rev : null }
  }

  function undoAnswer(mark) {
    if (mark === null || store.rev !== mark) return false
    return store.undo()
  }

  // Spoken or typed one-word commands that need no assistant.
  function command(name) {
    if (name === 'play') {
      if (!transport.playing) transport.play()
    } else if (name === 'stop') transport.stop()
    else if (name === 'undo') commands.undo()
    else if (name === 'redo') commands.redo()
    else return false
    updateBar()
    return true
  }

  function exportScript(ops) {
    download(new Blob([JSON.stringify(scriptFile(store.project.name, ops), null, 2)], { type: 'application/json' }), `${fileStem()}.vibescript.json`)
  }

  // ---- views ---------------------------------------------------------------

  const timeline = createTimeline($(root, '#st-timeline'), { store, actions })
  const roll = createPianoRoll($(root, '#st-roll'), { store, actions })
  const inst = createInstrumentPanel($(root, '#st-inst'), { store, actions })
  const keyboard = createKeyboard($(root, '#st-keys'), { store, actions, isActive })
  const con = createConsole($(root, '#st-console'), { store, accessCode, actions: { runPreset, runScript, ask, undoAnswer, command, readScript, exportScript, duck: (on) => engine.duck(on) } })

  function setPanel(panel) {
    store.view.panel = panel
    $(root, '#st-roll').hidden = panel !== 'clip'
    $(root, '#st-inst').hidden = panel !== 'instrument'
    $(root, '#st-console').hidden = panel !== 'console'
    for (const tab of root.querySelectorAll('[data-panel]')) {
      const on = tab.dataset.panel === panel
      tab.setAttribute('aria-selected', on)
      tab.classList.toggle('is-on', on)
    }
    renderPanel()
  }
  function renderPanel() {
    const { panel } = store.view
    if (panel === 'instrument') inst.render()
    else if (panel === 'console') con.render()
    else roll.render()
  }

  const el = {
    play: $(root, '#st-play'),
    rec: $(root, '#st-rec'),
    mic: $(root, '#st-mic'),
    pos: $(root, '#st-pos'),
    bpm: $(root, '#st-bpm'),
    metro: $(root, '#st-metro'),
    loop: $(root, '#st-loop'),
    snap: $(root, '#st-snap'),
    name: $(root, '#st-name'),
    meter: $(root, '#st-meter'),
    toast: $(root, '#st-toast'),
    file: $(root, '#st-file'),
    audioFile: $(root, '#st-audio'),
    quant: $(root, '#st-quant'),
    help: $(root, '#st-help')
  }

  function updateBar() {
    const { project, view } = store
    el.play.textContent = transport.playing ? '❚❚' : '▶'
    el.play.setAttribute('aria-label', transport.playing ? 'pause' : 'play')
    el.play.classList.toggle('is-on', transport.playing && !transport.recording)
    el.rec.classList.toggle('is-on', transport.recording)
    el.rec.setAttribute('aria-pressed', transport.recording)
    el.mic.classList.toggle('is-on', !!mic)
    el.mic.setAttribute('aria-pressed', !!mic)
    el.metro.classList.toggle('is-on', transport.metronome)
    el.metro.setAttribute('aria-pressed', transport.metronome)
    el.loop.classList.toggle('is-on', project.loop.on)
    el.loop.setAttribute('aria-pressed', project.loop.on)
    el.quant.classList.toggle('is-on', view.quantizeRec)
    el.quant.setAttribute('aria-pressed', view.quantizeRec)
    if (document.activeElement !== el.bpm) el.bpm.value = project.bpm
    if (document.activeElement !== el.name) el.name.value = project.name
    el.snap.value = String(view.snap)
  }

  let toastTimer
  function toast(message) {
    el.toast.textContent = message
    el.toast.classList.add('is-shown')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => el.toast.classList.remove('is-shown'), 3200)
  }

  // ---- reacting to changes -------------------------------------------------

  function syncMixer() {
    const audible = audibleTrackIds(store.project)
    for (const track of store.project.tracks) engine.setChannel(track.id, { ...track, mute: !audible.has(track.id), bpm: store.project.bpm })
    for (const id of [...engine.channels.keys()]) if (!findTrack(store.project, id)) engine.removeChannel(id)
  }

  // Get sounds ready before they are needed: render the modelled notes the
  // song uses, and download the sampled ones.
  const range = (from, to, step = 1) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step)
  function warm(instrument, midis) {
    const patch = resolvePatch(store.project, instrument)
    if (patch.model === 'strudel') strudelBridge.preload(patch.sound, midis)
    else engine.prewarm(patch, midis)
  }
  function warmKeyboard() {
    const track = selectedTrack()
    if (!track) return
    const low = store.view.octave * 12
    warm(track.instrument, range(low, low + 48))
  }
  let warmTimer
  function warmSong() {
    clearTimeout(warmTimer)
    warmTimer = setTimeout(() => {
      const used = new Map()
      for (const e of getEvents()) {
        if (e.audio) continue
        if (!used.has(e.instrument)) used.set(e.instrument, new Set())
        used.get(e.instrument).add(e.n)
      }
      for (const [instrument, midis] of used) warm(instrument, [...midis])
    }, 400)
  }

  let saveTimer
  function saveSoon() {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(store.project))
      } catch {
        /* storage full or blocked: the session still works */
      }
    }, 400)
  }

  let lastBpm = store.project.bpm
  store.subscribe((kind) => {
    if (kind !== 'view') {
      events = null
      syncMixer()
      saveSoon()
      warmSong()
      if (store.project.bpm !== lastBpm) {
        lastBpm = store.project.bpm
        transport.retime()
      }
    }
    if (kind === 'mix') return
    if (kind === 'view') timeline.updateSelection()
    else timeline.render()
    renderPanel()
    keyboard.refresh()
    updateBar()
  })

  // ---- transport bar -------------------------------------------------------

  const barActions = {
    play: togglePlay,
    stop: () => transport.stop({ rewindTo: 0 }),
    rewind: () => actions.seek(0),
    rec: toggleRecord,
    metro() {
      transport.metronome = !transport.metronome
      updateBar()
    },
    quant() {
      store.view.quantizeRec = !store.view.quantizeRec
      updateBar()
    },
    loop: () => store.change((p) => (p.loop.on = !p.loop.on)),
    'loop-sel': commands.loopSelection,
    'zoom-in': () => commands.zoom(1.3),
    'zoom-out': () => commands.zoom(1 / 1.3),
    undo: commands.undo,
    redo: commands.redo,
    split: commands.split,
    duplicate: commands.duplicate,
    remove: commands.remove,
    clip: () => commands.newClip('notes'),
    pattern: () => commands.newClip('pattern'),
    new: () => confirm('Start an empty project? The current one is replaced (save it first if you want to keep it).') && loadProject(blankProject()),
    demo: () => confirm('Load the demo song? The current project is replaced.') && loadProject(buildDemo()),
    save: saveFile,
    audio: () => el.audioFile.click(),
    mic: toggleMic,
    phone: () => root.dispatchEvent(new CustomEvent('open-phone')),
    open: () => el.file.click(),
    wav: exportWav,
    arrange: () => openArranger(),
    console: () => setPanel('console'),
    help: () => el.help.showModal()
  }

  root.addEventListener('click', (e) => {
    const button = e.target.closest('[data-bar]')
    if (button) barActions[button.dataset.bar]?.()
    const tab = e.target.closest('[data-panel]')
    if (tab) setPanel(tab.dataset.panel)
  })

  el.bpm.addEventListener('change', () => {
    const bpm = clamp(Math.round(Number(el.bpm.value)) || store.project.bpm, 20, 300)
    store.change((p) => setBpm(p, bpm))
  })
  el.name.addEventListener('change', () => store.change((p) => (p.name = el.name.value.trim() || 'untitled')))
  el.snap.addEventListener('change', () => {
    store.view.snap = Number(el.snap.value)
    store.emit('view')
  })
  el.audioFile.addEventListener('change', () => {
    importAudio(el.audioFile.files)
    el.audioFile.value = ''
  })
  // A recording can also be dropped anywhere on the studio.
  root.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault()
  })
  root.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files ?? [])]
    if (!files.length) return
    e.preventDefault()
    importAudio(files)
  })
  el.file.addEventListener('change', async () => {
    const file = el.file.files[0]
    el.file.value = ''
    if (!file) return
    try {
      const project = normalizeProject(JSON.parse(await file.text()))
      // Code clips are programs. Opening a project runs them (to work out
      // their notes), so a file from someone else needs a deliberate yes.
      const codeClips = project.clips.filter((c) => c.kind === 'pattern').length
      if (codeClips && !confirm(`This project contains ${codeClips} code clip${codeClips > 1 ? 's' : ''}. Their code will run in this page as soon as the project opens.\n\nOnly continue if you trust where the file came from.`)) return
      loadProject(project)
      toast(`Opened “${store.project.name}”.`)
    } catch (err) {
      toast(`Could not open that file: ${err.message}`)
    }
  })

  // ---- files ---------------------------------------------------------------

  function blankProject() {
    const project = createProject()
    addTrack(project, { instrument: 'piano', name: 'Piano' })
    return project
  }

  function loadProject(project) {
    transport.stop({ rewindTo: 0 })
    for (const id of [...engine.channels.keys()]) engine.removeChannel(id)
    patterns.clear()
    store.load(project)
    audio.prune(Object.keys(project.audio))
    loadAudio()
    warmKeyboard()
  }

  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      return raw ? normalizeProject(JSON.parse(raw)) : null
    } catch {
      return null
    }
  }

  function download(blob, filename) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  const fileStem = () => store.project.name.replace(/[^\w\- ]+/g, '').trim() || 'vibe-remix'

  function saveFile() {
    download(new Blob([JSON.stringify(store.project, null, 2)], { type: 'application/json' }), `${fileStem()}.vibe.json`)
  }

  // Render the whole song faster than real time into a WAV file. Only the
  // code-modelled instruments can be rendered this way; sampled ones live in
  // Strudel's real-time engine and are left out.
  async function renderSong(sampleRate = 44100) {
    const { project } = store
    const spb = 60 / project.bpm
    const seconds = projectLength(project) * spb + 3
    const offline = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate)
    const offlineEngine = new AudioEngine(offline)
    const audible = audibleTrackIds(project)
    for (const track of project.tracks) offlineEngine.setChannel(track.id, { ...track, mute: !audible.has(track.id), bpm: project.bpm }, true)
    let skipped = 0
    let previews = 0 // store previews are for practising over, not for publishing
    for (const e of getEvents()) {
      if (e.audio) {
        if (project.audio[e.audio]?.preview) {
          previews++
          continue
        }
        const buffer = audio.get(e.audio)
        if (buffer) offlineEngine.playBuffer(buffer, 0.05 + e.time * spb, e.offset * spb, e.dur * spb, e.trackId, e.v)
        continue
      }
      const patch = resolvePatch(project, e.instrument)
      if (patch.model === 'strudel') skipped++
      else offlineEngine.play(patch, e.n, e.v, 0.05 + e.time * spb, e.dur * spb, e.trackId)
    }
    const buffer = await offline.startRendering()
    return { buffer, skipped, previews, seconds }
  }

  async function exportWav() {
    if (!getEvents().length) return toast('Nothing to export yet.')
    toast('Rendering…')
    try {
      const { buffer, skipped, previews } = await renderSong()
      const wav = encodeWav([buffer.getChannelData(0), buffer.getChannelData(1)], buffer.sampleRate)
      download(new Blob([wav], { type: 'audio/wav' }), `${fileStem()}.wav`)
      const notes = [skipped ? `${skipped} notes on sampled instruments were left out (they cannot be rendered offline)` : '', previews ? 'song previews were left out (they are not yours to publish)' : ''].filter(Boolean)
      toast(notes.length ? `Exported. ${notes.join('; ')}.` : 'Exported WAV.')
    } catch (err) {
      toast(`Export failed: ${err.message}`)
    }
  }

  // ---- shortcuts -----------------------------------------------------------

  window.addEventListener('keydown', (e) => {
    if (!isActive() || isTyping(e.target) || el.help.open || arr.dialog.open) return
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    let handled = true
    if (mod && key === 'z') e.shiftKey ? commands.redo() : commands.undo()
    else if (mod && key === 'y') commands.redo()
    else if (mod && key === 'd') commands.duplicate()
    else if (mod && key === 'k') commands.split()
    else if (mod && key === 'c') commands.copy()
    else if (mod && key === 'v') commands.paste()
    else if (mod && key === 's') saveFile()
    else if (mod && key === 'a' && store.view.focus === 'roll') {
      const clip = selectedClip()
      if (clip) store.view.selectedNotes = new Set(clip.notes.map((n) => n.id))
      store.emit('view')
    } else if (mod || e.altKey) handled = false
    else if (e.code === 'Space') togglePlay() // always the transport, even with a button focused
    else if (e.code === 'KeyR') toggleRecord()
    else if (e.code === 'KeyM') barActions.metro()
    else if (e.key === 'Home') actions.seek(0)
    else if (e.key === 'Delete' || e.key === 'Backspace') commands.remove()
    else if (e.key.startsWith('Arrow') && store.view.focus === 'roll' && store.view.selectedNotes.size) {
      const step = store.view.snap || 0.25
      if (e.key === 'ArrowLeft') actions.nudge(-step, 0)
      else if (e.key === 'ArrowRight') actions.nudge(step, 0)
      else actions.nudge(0, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1))
    } else handled = false
    if (handled) e.preventDefault()
  })

  // Space is play / pause everywhere in the studio, so it must not also press
  // whichever button was clicked last (buttons still respond to Enter).
  window.addEventListener('keyup', (e) => {
    if (isActive() && e.code === 'Space' && e.target instanceof HTMLButtonElement && !el.help.open && !arr.dialog.open) e.preventDefault()
  })

  // A menu that keeps focus after a choice would swallow the letter keys as
  // type-ahead instead of letting them play notes.
  root.addEventListener('change', (e) => {
    if (e.target instanceof HTMLSelectElement) e.target.blur()
  })

  // ---- per-frame updates ---------------------------------------------------

  function frame() {
    requestAnimationFrame(frame)
    if (!isActive()) return
    const beat = transport.currentBeat()
    timeline.setPlayhead(beat, transport.playing)
    timeline.setRecording(transport.recording ? rec : null, beat)
    roll.setPlayhead(beat)
    el.pos.textContent = `${formatPosition(beat, store.project.beatsPerBar)}  ${formatSeconds((Math.max(0, beat) * 60) / store.project.bpm)}`
    el.meter.style.setProperty('--level', Math.min(1, engine.level()).toFixed(3))
    // Show what the selected track is playing on the keyboard.
    const active = new Set()
    if (transport.playing) {
      const id = store.view.selectedTrackId
      for (const e of getEvents()) {
        if (e.time > beat) break
        if (e.trackId === id && !e.audio && e.time + e.dur > beat) active.add(e.n)
      }
    }
    keyboard.setPlaying(active)
  }

  // ---- start ---------------------------------------------------------------

  timeline.render()
  keyboard.render()
  setPanel('clip')
  updateBar()
  syncMixer()
  warmSong()
  warmKeyboard()
  loadAudio()
  requestAnimationFrame(frame)

  // Handy in the console and for automated checks.
  return { store, engine, transport, actions, commands, renderSong, getEvents, audio, arrangeLike: (preset) => openArranger(preset), toggleMic, importAudio, addSongPreview, toast, currentBeat: () => Math.max(0, transport.currentBeat()), runScript, runPreset, ask }
}
