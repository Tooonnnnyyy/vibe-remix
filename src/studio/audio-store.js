// Imported recordings. The project file only describes a recording (name,
// length, tempo, waveform); the sound itself is kept by the browser in
// IndexedDB, keyed by the same id, and decoded into memory when needed.

import { detectKey, detectTempo, toMono, waveformPeaks } from './analysis.js'

const DB_NAME = 'vibe-remix'
const STORE = 'audio'
export const MAX_FILE_BYTES = 80 * 1024 * 1024

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore(mode, run) {
  const db = await openDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const request = run(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(request?.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

export function createAudioStore(ctx) {
  const buffers = new Map() // id → AudioBuffer
  const pending = new Map() // id → Promise

  return {
    get: (id) => buffers.get(id) ?? null,
    has: (id) => buffers.has(id),

    /**
     * Decode a file, measure it, and keep it under `id`.
     * @returns the description that goes into the project, and the buffer.
     */
    async add(id, file) {
      if (file.size > MAX_FILE_BYTES) throw new Error(`that file is ${Math.round(file.size / 1048576)} MB; the limit is ${MAX_FILE_BYTES / 1048576} MB`)
      const bytes = await file.arrayBuffer()
      let buffer
      try {
        buffer = await ctx.decodeAudioData(bytes.slice(0))
      } catch {
        throw new Error('the browser could not read it as audio (try MP3, WAV, M4A, OGG or FLAC)')
      }
      buffers.set(id, buffer)
      // Storage can be refused (private window, full disk): the clip still
      // works until the page is closed, so this is not fatal.
      const stored = await withStore('readwrite', (store) => store.put(new Blob([bytes], { type: file.type }), id)).then(
        () => true,
        () => false
      )
      const mono = toMono(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)))
      const tempo = detectTempo(mono, buffer.sampleRate)
      const key = detectKey(mono, buffer.sampleRate)
      return {
        buffer,
        stored,
        asset: {
          name: (file.name || 'audio').replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 120),
          duration: buffer.duration,
          bpm: tempo?.bpm ?? null,
          firstBeat: tempo?.firstBeat ?? 0,
          key: key ? { root: key.root, scale: key.scale } : null,
          peaks: waveformPeaks(mono, buffer.sampleRate)
        }
      }
    },

    // Bring a stored recording back into memory. Resolves false if it is gone.
    load(id) {
      if (buffers.has(id)) return Promise.resolve(true)
      if (!pending.has(id)) {
        pending.set(
          id,
          withStore('readonly', (store) => store.get(id))
            .then(async (blob) => {
              if (!blob) return false
              buffers.set(id, await ctx.decodeAudioData(await blob.arrayBuffer()))
              return true
            })
            .catch(() => false)
            .finally(() => pending.delete(id))
        )
      }
      return pending.get(id)
    },

    // Forget recordings no project refers to any more.
    async prune(keepIds) {
      const keep = new Set(keepIds)
      for (const id of [...buffers.keys()]) if (!keep.has(id)) buffers.delete(id)
      try {
        const keys = await withStore('readonly', (store) => store.getAllKeys())
        const gone = keys.filter((k) => !keep.has(k))
        if (gone.length) await withStore('readwrite', (store) => (gone.forEach((k) => store.delete(k)), undefined))
      } catch {
        /* nothing stored, nothing to prune */
      }
    }
  }
}
