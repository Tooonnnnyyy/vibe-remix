// Song lookup. Two public sources, both usable straight from the browser:
//
//   iTunes Search API — title, artist, album, artwork, a 30-second preview and
//     the Apple Music page. Asked per storefront; the Taiwan store answers
//     Chinese titles best, so it is tried first. Limited to roughly 20
//     requests a minute, after which it answers 403 for a while.
//   LRCLIB — an open lyrics database with wide coverage of Chinese songs in
//     simplified characters. Names and length only; no artwork or audio.
//
// Only the search text is sent. Screenshots never leave the browser.

import { normalize } from './text.js'

export const STORES = [
  ['tw', 'Taiwan · best for Chinese songs'],
  ['us', 'United States'],
  ['ca', 'Canada'],
  ['hk', 'Hong Kong'],
  ['jp', 'Japan'],
  ['kr', 'Korea'],
  ['gb', 'United Kingdom']
]

const fromItunes = (r) => ({
  title: r.trackName ?? '',
  artist: r.artistName ?? '',
  album: r.collectionName ?? '',
  duration: r.trackTimeMillis ? r.trackTimeMillis / 1000 : 0,
  artwork: (r.artworkUrl100 ?? '').replace('100x100', '200x200'),
  previewUrl: r.previewUrl ?? '',
  appleUrl: r.trackViewUrl ?? '',
  genre: r.primaryGenreName ?? '',
  source: 'itunes'
})

const fromLrclib = (r) => ({
  title: r.trackName ?? '',
  artist: r.artistName ?? '',
  album: r.albumName ?? '',
  duration: r.duration ?? 0,
  artwork: '',
  previewUrl: '',
  appleUrl: '',
  genre: '',
  source: 'lrclib'
})

async function itunes(term, store, fetchFn) {
  const url = `https://itunes.apple.com/search?${new URLSearchParams({ term, country: store, entity: 'song', limit: '8' })}`
  const res = await fetchFn(url)
  if (res.status === 403 || res.status === 429) throw Object.assign(new Error('busy'), { busy: true })
  if (!res.ok) throw new Error(`iTunes search answered ${res.status}`)
  return ((await res.json()).results ?? []).filter((r) => r.trackName).map(fromItunes)
}

async function lrclib(term, fetchFn) {
  const res = await fetchFn(`https://lrclib.net/api/search?${new URLSearchParams({ q: term })}`)
  if (!res.ok) throw new Error(`LRCLIB answered ${res.status}`)
  return (await res.json()).slice(0, 12).map(fromLrclib)
}

/**
 * Search both sources at once. Returns { songs, notes }: songs with previews
 * first, then the name-only matches that are not already listed; `notes`
 * says, in plain words, if a source could not be reached.
 */
export async function searchSongs(term, { store = 'tw', fetchFn = fetch } = {}) {
  term = term.trim()
  if (!term) return { songs: [], notes: [] }
  const notes = []
  const rich = (async () => {
    // Try the chosen store, then the US store, which carries most other music.
    for (const s of [...new Set([store, 'us'])]) {
      const found = await itunes(term, s, fetchFn)
      if (found.length) return found
    }
    return []
  })().catch((err) => {
    notes.push(err.busy ? 'Apple’s search is limiting requests right now — previews and artwork will be back in about a minute.' : 'Apple’s search could not be reached.')
    return []
  })
  const names = lrclib(term, fetchFn).catch(() => {
    notes.push('The lyrics database could not be reached.')
    return []
  })
  const [a, b] = await Promise.all([rich, names])

  const songs = []
  const seen = new Set()
  for (const song of [...a, ...b]) {
    // One row per title + artist + rough length, so live versions stay separate.
    const key = `${normalize(song.title)}|${normalize(song.artist)}|${Math.round(song.duration / 5)}`
    const loose = `${normalize(song.title)}|${normalize(song.artist)}`
    if (seen.has(key) || (song.source === 'lrclib' && seen.has(loose))) continue
    seen.add(key)
    seen.add(loose)
    songs.push(song)
  }
  return { songs, notes }
}
