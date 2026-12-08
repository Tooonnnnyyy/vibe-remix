// The song library: a place to collect the songs you hear — from a screenshot
// of a player or of a video's BGM tag, or by typing — with what the studio
// needs to make something in the same spirit: a tempo and, if known, a key.
//
// Streaming services do not let other apps touch their audio, so nothing here
// imports a recording. A saved song is a reference: its name, where to listen,
// a 30-second preview when Apple provides one, and the tempo you tapped.

import { KEY_NAMES } from '../studio/music.js'
import { esc } from '../studio/dom.js'
import { OCR_LANGS, readScreenshot } from './ocr.js'
import { STORES, searchSongs } from './search.js'
import { formatDuration, guessQuery, listenLinks, normalizeSongs, sameSong, songQueries, tapTempo, usefulLines } from './text.js'

const STORAGE_KEY = 'vibe-remix:songs:v1'
const PREFS_KEY = 'vibe-remix:songs:prefs'
const BATCH_LIMIT = 12
const BATCH_GAP_MS = 3200 // stays under the search API's requests-per-minute limit

export function initLibrary(root, { onArrange, onAddToTrack, isActive }) {
  root.innerHTML = `
    <section class="lib__col lib__find" aria-label="find songs">
      <h2>Find a song</h2>
      <label class="lib__drop" tabindex="0">
        <input class="lib__file" type="file" accept="image/*" multiple hidden>
        <b>Drop, paste (Ctrl/⌘ V) or choose screenshots</b>
        <span>A player's “now playing” screen, a playlist, or a video's BGM tag. The picture is read on this device and is not uploaded.</span>
      </label>
      <div class="lib__opts">
        <label class="field">text in the picture <select class="lib__lang">${OCR_LANGS.map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('')}</select></label>
        <label class="field">search in <select class="lib__store">${STORES.map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('')}</select></label>
      </div>
      <p class="lib__status" role="status" aria-live="polite"></p>
      <div class="lib__shots"></div>
      <form class="lib__search">
        <input class="lib__q" type="search" placeholder="song title and artist" aria-label="song title and artist" autocomplete="off" enterkeyhint="search">
        <button class="btn-s btn-s--play" type="submit">search</button>
      </form>
      <div class="lib__results" aria-live="polite"></div>
    </section>
    <section class="lib__col lib__mine" aria-label="my songs">
      <div class="lib__head">
        <h2>My songs <span class="lib__count"></span></h2>
        <span class="bar__group">
          <button class="btn-s" data-act="export" type="button" title="save the list as a file">export</button>
          <button class="btn-s" data-act="import" type="button" title="add songs from an exported file">import</button>
          <input class="lib__import" type="file" accept=".json,application/json" hidden>
        </span>
      </div>
      <div class="lib__songs"></div>
      <audio class="lib__audio" preload="none"></audio>
    </section>`

  const $ = (sel) => root.querySelector(sel)
  const el = {
    drop: $('.lib__drop'),
    file: $('.lib__file'),
    lang: $('.lib__lang'),
    store: $('.lib__store'),
    status: $('.lib__status'),
    shots: $('.lib__shots'),
    form: $('.lib__search'),
    q: $('.lib__q'),
    results: $('.lib__results'),
    songs: $('.lib__songs'),
    count: $('.lib__count'),
    importFile: $('.lib__import'),
    audio: $('.lib__audio')
  }

  // ---- state ---------------------------------------------------------------

  let songs = load()
  let shots = [] // { id, url, name, lines, state }
  let groups = [] // search results: [{ label, songs, notes }]
  let playing = null // preview URL currently sounding
  let batch = 0 // token; changing it cancels a running "search every line"
  const taps = new Map() // song id → tap times

  function load() {
    try {
      return normalizeSongs(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]'))
    } catch {
      return []
    }
  }
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(songs))
    } catch {
      /* storage blocked: the list still works for this visit */
    }
  }
  try {
    const prefs = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
    if (OCR_LANGS.some(([id]) => id === prefs.lang)) el.lang.value = prefs.lang
    if (STORES.some(([id]) => id === prefs.store)) el.store.value = prefs.store
  } catch {
    /* defaults */
  }
  const savePrefs = () => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ lang: el.lang.value, store: el.store.value }))
    } catch {
      /* ignore */
    }
  }
  el.lang.addEventListener('change', savePrefs)
  el.store.addEventListener('change', savePrefs)

  const status = (text, isError = false) => {
    el.status.textContent = text
    el.status.classList.toggle('is-error', isError)
  }
  const inLibrary = (song) => songs.some((s) => sameSong(s, song))

  // ---- screenshots → text --------------------------------------------------

  async function importImages(files) {
    const images = [...files].filter((f) => f.type.startsWith('image/'))
    if (!images.length) return status('That is not a picture — choose a screenshot (PNG or JPG).', true)
    for (const file of images) {
      const shot = { id: `shot_${Math.random().toString(36).slice(2, 8)}`, url: URL.createObjectURL(file), name: file.name || 'screenshot', lines: [], queries: [], state: 'reading' }
      shots.unshift(shot)
      renderShots()
      try {
        const raw = await readScreenshot(file, {
          lang: el.lang.value,
          progress: (what, p) => status(what === 'recognizing text' ? `Reading the text… ${Math.round(p * 100)}%` : 'Getting the text reader ready (a few MB, first time only)…')
        })
        shot.lines = usefulLines(raw)
        shot.queries = songQueries(raw)
        shot.state = shot.lines.length ? 'done' : 'empty'
        const guess = guessQuery(raw)
        if (shot.queries.length >= 4) {
          // Several songs in one picture: let the user start the slow lookup.
          status(`That looks like a list — ${shot.queries.length} possible songs. Press “look up all” under the picture, or tap a single line.`)
        } else if (guess) {
          status(`Read ${shot.lines.length} line${shot.lines.length === 1 ? '' : 's'}. Searching for the most likely title — tap another line if that is the wrong one.`)
          el.q.value = guess
          renderShots()
          await runSearch(guess)
        } else {
          status('No readable song text in that picture. Try a sharper screenshot, another language above, or type the name.', true)
        }
      } catch (err) {
        shot.state = 'failed'
        status(`Could not read the picture: ${err?.message ?? err}. The text reader needs a network connection the first time.`, true)
      }
      renderShots()
    }
  }

  function renderShots() {
    el.shots.innerHTML = shots
      .map((shot) => {
        const body =
          shot.state === 'reading'
            ? `<p class="lib__muted">reading…</p>`
            : shot.state === 'failed'
              ? `<p class="lib__muted">could not be read</p>`
              : shot.state === 'empty'
                ? `<p class="lib__muted">no song text found</p>`
                : `<div class="lib__lines">${shot.lines.map((l, i) => `<button class="lib__line" type="button" data-shot="${shot.id}" data-line="${i}" title="search for this line">${esc(l.text)}</button>`).join('')}</div>
                   ${shot.queries.length > 1 ? `<button class="btn-s" type="button" data-act="batch" data-shot="${shot.id}" title="for a playlist: look up each song in turn (a title with its artist line counts as one)">look up all ${Math.min(shot.queries.length, BATCH_LIMIT)} songs</button>` : ''}`
        return `<article class="lib__shot">
          <img src="${shot.url}" alt="imported screenshot">
          <div class="lib__shotbody">${body}</div>
          <button class="th__btn" type="button" data-act="drop-shot" data-shot="${shot.id}" aria-label="remove this screenshot" title="remove">×</button>
        </article>`
      })
      .join('')
  }

  // ---- search --------------------------------------------------------------

  async function runSearch(term) {
    batch++
    term = term.trim()
    if (!term) return
    el.results.innerHTML = `<p class="lib__muted">searching for “${esc(term)}”…</p>`
    const { songs: found, notes } = await searchSongs(term, { store: el.store.value })
    groups = [{ label: term, songs: found, notes }]
    renderResults()
  }

  // A playlist screenshot: look every line up, slowly enough for the API.
  async function runBatch(queries) {
    const token = ++batch
    groups = []
    const todo = queries.slice(0, BATCH_LIMIT)
    for (let i = 0; i < todo.length; i++) {
      if (token !== batch) return
      status(`Looking up ${i + 1} of ${todo.length}… (paced so the search service does not block it)`)
      const { songs: found, notes } = await searchSongs(todo[i], { store: el.store.value })
      if (token !== batch) return
      groups.push({ label: todo[i], songs: found.slice(0, 3), notes })
      renderResults()
      if (i < todo.length - 1) await new Promise((r) => setTimeout(r, BATCH_GAP_MS))
    }
    status(`Looked up ${todo.length} songs. Add the ones that are right.`)
  }

  function songRow(song, attrs, actions) {
    const meta = [song.artist, song.album, formatDuration(song.duration)].filter(Boolean).map(esc).join(' · ')
    const art = song.artwork ? `<img class="lib__art" src="${esc(song.artwork)}" alt="" loading="lazy">` : `<span class="lib__art lib__art--none" aria-hidden="true">♪</span>`
    return `<article class="lib__song" ${attrs}>
      ${art}
      <div class="lib__info"><b>${esc(song.title)}</b><span>${meta || '&nbsp;'}</span></div>
      <div class="lib__acts">${actions}</div>
    </article>`
  }

  const previewButton = (song) =>
    song.previewUrl
      ? `<button class="btn-s lib__play${playing === song.previewUrl ? ' is-on' : ''}" type="button" data-act="preview" data-url="${esc(song.previewUrl)}" title="30-second preview from Apple Music">${playing === song.previewUrl ? '❚❚' : '▶'} preview</button>`
      : ''

  function renderResults() {
    el.results.innerHTML = groups
      .map((group, g) => {
        const head = groups.length > 1 ? `<h3>${esc(group.label)}</h3>` : ''
        const notes = group.notes.map((n) => `<p class="lib__muted">${esc(n)}</p>`).join('')
        const rows = group.songs
          .map((song, i) =>
            songRow(
              song,
              '',
              `${previewButton(song)}${inLibrary(song) ? `<span class="lib__muted">saved ✓</span>` : `<button class="btn-s btn-s--play" type="button" data-act="add" data-g="${g}" data-i="${i}">+ add</button>`}`
            )
          )
          .join('')
        const none = group.songs.length
          ? ''
          : `<p class="lib__muted">Nothing found for “${esc(group.label)}”. Check the spelling, try just the title, or keep it as typed:</p>`
        const manual = inLibrary({ title: group.label, artist: '' })
          ? ''
          : `<button class="btn-s" type="button" data-act="add-typed" data-g="${g}" title="save the text itself, without a match">+ add “${esc(group.label.slice(0, 40))}” as typed</button>`
        // Repeating the same notice under every song of a list is noise.
        const showNotes = g === 0 ? notes : ''
        return `<div class="lib__group">${head}${showNotes}${rows}${none}${group.songs.length && groups.length > 1 ? '' : manual}</div>`
      })
      .join('')
  }

  // ---- my songs ------------------------------------------------------------

  function addSong(song) {
    if (inLibrary(song)) return
    songs.unshift(normalizeSongs([{ ...song, addedAt: Date.now() }])[0])
    save()
    renderSongs()
    renderResults()
  }

  function renderSongs() {
    el.count.textContent = songs.length ? `(${songs.length})` : ''
    if (!songs.length) {
      el.songs.innerHTML = `<p class="lib__empty">Nothing saved yet.<br>Import a screenshot or search on the left, then press <b>+ add</b>.<br><br>
        Each saved song can carry a tempo — play its preview and tap along — and then <b>✨ arrange</b> writes new music at that speed.</p>`
      return
    }
    el.songs.innerHTML = songs
      .map((song) => {
        const keyValue = song.key ? `${song.key.root}:${song.key.scale}` : ''
        const keyOptions =
          `<option value="">key ?</option>` +
          ['major', 'minor']
            .map((scale) => KEY_NAMES.map((name, root) => `<option value="${root}:${scale}"${keyValue === `${root}:${scale}` ? ' selected' : ''}>${name.split(' / ')[0]} ${scale}</option>`).join(''))
            .join('')
        const links = listenLinks(song)
          .map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.name)}</a>`)
          .join(' · ')
        return songRow(
          song,
          `data-id="${esc(song.id)}"`,
          `${previewButton(song)}
           <button class="btn-s lib__tap" type="button" data-act="tap" title="tap in time with the song (4 or more taps) to measure its tempo">tap tempo</button>
           <label class="field"><input class="lib__bpm" type="number" min="30" max="300" step="1" value="${song.bpm ?? ''}" placeholder="bpm" aria-label="tempo in beats per minute"></label>
           <select class="lib__key" aria-label="key" title="the song's key, if you know it">${keyOptions}</select>
           ${song.previewUrl ? `<button class="btn-s btn-s--play" type="button" data-act="to-track" title="put this song's 30-second preview on a studio track to play and remix over; its tempo and key are measured">→ track</button>` : ''}
           <button class="btn-s btn-s--magic" type="button" data-act="arrange" title="write new music at this song's tempo${song.key ? ' and key' : ''} — the tune itself is not copied">✨ arrange</button>
           <button class="th__btn" type="button" data-act="remove" aria-label="remove from my songs" title="remove">×</button>
           <span class="lib__links">listen: ${links}</span>`
        )
      })
      .join('')
  }

  const songOf = (target) => songs.find((s) => s.id === target.closest('.lib__song')?.dataset.id)

  // ---- events --------------------------------------------------------------

  el.file.addEventListener('change', () => {
    importImages(el.file.files)
    el.file.value = ''
  })
  el.drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      el.file.click()
    }
  })
  for (const type of ['dragenter', 'dragover']) {
    el.drop.addEventListener(type, (e) => {
      e.preventDefault()
      el.drop.classList.add('is-over')
    })
  }
  for (const type of ['dragleave', 'drop']) el.drop.addEventListener(type, () => el.drop.classList.remove('is-over'))
  el.drop.addEventListener('drop', (e) => {
    e.preventDefault()
    importImages(e.dataTransfer.files)
  })
  document.addEventListener('paste', (e) => {
    if (!isActive()) return
    const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
    if (!images.length) return
    e.preventDefault()
    importImages(images)
  })

  el.form.addEventListener('submit', (e) => {
    e.preventDefault()
    status('')
    runSearch(el.q.value)
  })

  root.addEventListener('click', (e) => {
    const line = e.target.closest('.lib__line')
    if (line) {
      const shot = shots.find((s) => s.id === line.dataset.shot)
      const text = shot?.lines[Number(line.dataset.line)]?.text
      if (!text) return
      // Shift-click adds the line to what is already typed (title + artist).
      el.q.value = e.shiftKey && el.q.value ? `${el.q.value} ${text}` : text
      status('')
      return runSearch(el.q.value)
    }
    const button = e.target.closest('[data-act]')
    if (!button) return
    const act = button.dataset.act
    if (act === 'batch') runBatch(shots.find((s) => s.id === button.dataset.shot)?.queries ?? [])
    else if (act === 'drop-shot') {
      const shot = shots.find((s) => s.id === button.dataset.shot)
      if (shot) URL.revokeObjectURL(shot.url)
      shots = shots.filter((s) => s !== shot)
      renderShots()
    } else if (act === 'add') addSong(groups[Number(button.dataset.g)].songs[Number(button.dataset.i)])
    else if (act === 'add-typed') addSong({ title: groups[Number(button.dataset.g)].label, artist: '', source: 'manual' })
    else if (act === 'preview') togglePreview(button.dataset.url)
    else if (act === 'export') exportSongs()
    else if (act === 'import') el.importFile.click()
    else {
      const song = songOf(button)
      if (!song) return
      if (act === 'remove') {
        songs = songs.filter((s) => s !== song)
        save()
        renderSongs()
        renderResults()
      } else if (act === 'tap') {
        const times = taps.get(song.id) ?? []
        times.push(performance.now())
        taps.set(song.id, times)
        const bpm = tapTempo(times)
        button.textContent = bpm ? `${bpm} bpm — keep tapping` : `tap… ${Math.min(times.length, 4)}/4`
        if (bpm) {
          song.bpm = bpm
          button.closest('.lib__song').querySelector('.lib__bpm').value = bpm
          save()
        }
      } else if (act === 'to-track') {
        el.audio.pause()
        // The studio measures the preview; keep what it heard with the song.
        onAddToTrack?.(song).then((heard) => {
          if (!heard) return
          if (!song.bpm && heard.bpm) song.bpm = Math.round(heard.bpm)
          if (!song.key && heard.key) song.key = heard.key
          save()
          renderSongs()
        })
      } else if (act === 'arrange') {
        el.audio.pause()
        onArrange({ bpm: song.bpm, key: song.key, title: song.title })
      }
    }
  })

  root.addEventListener('change', (e) => {
    const song = songOf(e.target)
    if (!song) return
    if (e.target.classList.contains('lib__bpm')) {
      const bpm = Math.round(Number(e.target.value))
      song.bpm = bpm >= 30 && bpm <= 300 ? bpm : null
      e.target.value = song.bpm ?? ''
      save()
    } else if (e.target.classList.contains('lib__key')) {
      const [rootNote, scale] = e.target.value.split(':')
      song.key = e.target.value ? { root: Number(rootNote), scale } : null
      save()
    }
  })

  // One preview at a time.
  function togglePreview(url) {
    if (playing === url && !el.audio.paused) {
      el.audio.pause()
    } else {
      el.audio.src = url
      el.audio.play().catch(() => status('The preview could not be played.', true))
      playing = url
    }
    markPreview()
  }
  function markPreview() {
    const active = el.audio.paused ? null : playing
    for (const button of root.querySelectorAll('.lib__play')) {
      const on = button.dataset.url === active
      button.classList.toggle('is-on', on)
      button.textContent = `${on ? '❚❚' : '▶'} preview`
    }
  }
  for (const type of ['pause', 'ended', 'playing']) el.audio.addEventListener(type, markPreview)

  function exportSongs() {
    if (!songs.length) return status('There is nothing to export yet.')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, songs }, null, 2)], { type: 'application/json' }))
    a.download = 'my-songs.vibe-songs.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  el.importFile.addEventListener('change', async () => {
    const file = el.importFile.files[0]
    el.importFile.value = ''
    if (!file) return
    try {
      const incoming = normalizeSongs(JSON.parse(await file.text())).filter((s) => !inLibrary(s))
      songs = [...incoming, ...songs]
      save()
      renderSongs()
      status(`Added ${incoming.length} song${incoming.length === 1 ? '' : 's'} from the file.`)
    } catch {
      status('That file is not a song list exported from here.', true)
    }
  })

  renderSongs()

  return {
    stop: () => el.audio.pause(),
    // for the console and automated checks
    get songs() {
      return songs
    },
    get groups() {
      return groups
    },
    importImages,
    runSearch
  }
}
