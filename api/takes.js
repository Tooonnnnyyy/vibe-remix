// Phone → computer recordings. A phone uploads a take straight to the file
// store under its room code; the computer lists the room, downloads each take
// and deletes it. Takes that are never collected expire after a day.
//
//   POST   /api/takes               upload handshake (used by @vercel/blob's client)
//   GET    /api/takes?room=CODE     the takes waiting in a room
//   DELETE /api/takes?room=CODE&url=…   remove one after it has been collected
//
// Needs a Vercel Blob store connected to the project (BLOB_READ_WRITE_TOKEN).
// Without one, every call answers 503 and the app says phone sync is off.

import { del, list } from '@vercel/blob'
import { handleUpload } from '@vercel/blob/client'
import { MAX_TAKE_BYTES, TAKE_TYPES, isRoom, roomOfPath } from '../src/phone/pairing.js'

const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const off = () => json({ error: 'not_configured', message: 'Phone sync is not switched on for this site yet.' }, 503)

export function createHandlers({ env = process.env, blob = { del, list, handleUpload } } = {}) {
  const token = () => env.BLOB_READ_WRITE_TOKEN
  const roomFrom = (request) => {
    const room = new URL(request.url).searchParams.get('room')
    return isRoom(room) ? room : null
  }

  return {
    async POST(request) {
      if (!token()) return off()
      let body
      try {
        body = await request.json()
      } catch {
        return json({ error: 'bad_request', message: 'Not valid JSON.' }, 400)
      }
      try {
        const result = await blob.handleUpload({
          token: token(),
          body,
          request,
          // Only audio, only into a well-formed room, only so large, gone in a day.
          onBeforeGenerateToken: async (pathname) => {
            if (!isRoom(roomOfPath(pathname))) throw new Error('That is not a valid room.')
            return { allowedContentTypes: TAKE_TYPES, maximumSizeInBytes: MAX_TAKE_BYTES, addRandomSuffix: true, ttlDays: 1 }
          },
          onUploadCompleted: async () => {}
        })
        return json(result)
      } catch (error) {
        return json({ error: 'refused', message: String(error?.message ?? 'The upload was refused.') }, 400)
      }
    },

    async GET(request) {
      if (!token()) return off()
      const room = roomFrom(request)
      if (!room) return json({ error: 'bad_request', message: 'That is not a valid room.' }, 400)
      const page = await blob.list({ token: token(), prefix: `takes/${room}/`, limit: 50 })
      return json({ takes: page.blobs.map((b) => ({ url: b.url, name: b.pathname.split('/').pop(), size: b.size, uploadedAt: b.uploadedAt })) })
    },

    async DELETE(request) {
      if (!token()) return off()
      const room = roomFrom(request)
      const url = new URL(request.url).searchParams.get('url') ?? ''
      // Only a take inside the caller's own room can be removed.
      let pathname = ''
      try {
        pathname = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''))
      } catch {
        /* not a URL */
      }
      if (!room || roomOfPath(pathname) !== room) return json({ error: 'bad_request', message: 'That take is not in this room.' }, 400)
      await blob.del(url, { token: token() })
      return json({ ok: true })
    }
  }
}

export const { POST, GET, DELETE } = createHandlers()
