// Pairing a phone with a computer, without accounts: the computer makes a
// room code once and keeps it; anything recorded on a phone that opened the
// room's link is uploaded under that code, and the computer collects it.
// Whoever knows the code can add a take to that room and nothing else, so the
// code is long and random.

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // no 0/o, 1/l/i: easy to read aloud and type
export const ROOM_PATTERN = /^[a-hjkmnp-z2-9]{10}$/
const ROOM_KEY = 'vibe-remix:phone-room'
export const TAKE_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/x-m4a', 'audio/aac']
export const MAX_TAKE_BYTES = 60 * 1024 * 1024

export const isRoom = (value) => typeof value === 'string' && ROOM_PATTERN.test(value)

export function newRoom(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  // Rejection sampling keeps every letter equally likely.
  let out = ''
  while (out.length < 10) {
    for (const byte of random(16)) {
      if (byte < 248 && out.length < 10) out += ALPHABET[byte % ALPHABET.length]
    }
  }
  return out
}

/** This computer's room: made once, then remembered. */
export function myRoom(storage = localStorage) {
  try {
    const saved = storage.getItem(ROOM_KEY)
    if (isRoom(saved)) return saved
    const room = newRoom()
    storage.setItem(ROOM_KEY, room)
    return room
  } catch {
    return newRoom() // private mode: it lasts for this visit
  }
}

export const takePath = (room, name) => `takes/${room}/${name}`
export const roomOfPath = (pathname) => /^takes\/([^/]+)\/[^/]+$/.exec(pathname ?? '')?.[1] ?? null

export function takeName(type, now = new Date()) {
  const ext = type.includes('mp4') || type.includes('m4a') || type.includes('aac') ? 'm4a' : type.includes('ogg') ? 'ogg' : type.includes('mpeg') ? 'mp3' : type.includes('wav') ? 'wav' : 'webm'
  const pad = (n) => String(n).padStart(2, '0')
  return `phone-${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}.${ext}` // no spaces: it becomes part of a URL
}

export const phoneLink = (room, origin = location.origin, base = import.meta.env?.BASE_URL ?? '/') => `${origin}${base}rec.html?room=${room}`
