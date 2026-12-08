import { describe, expect, it, vi } from 'vitest'
import { createHandlers } from '../api/takes.js'
import { MAX_TAKE_BYTES, isRoom, myRoom, newRoom, phoneLink, roomOfPath, takeName, takePath } from '../src/phone/pairing.js'

const ROOM = 'abcdefgh23'
const req = (method, query = '', body) => new Request(`https://x.test/api/takes${query}`, { method, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
const fakeBlob = (over = {}) => ({ list: vi.fn(async () => ({ blobs: [] })), del: vi.fn(async () => {}), handleUpload: vi.fn(async ({ body, onBeforeGenerateToken }) => ({ type: 'blob.generate-client-token', clientToken: 't', rules: await onBeforeGenerateToken(body.payload.pathname, null, false) })), ...over })
const on = (blob) => createHandlers({ env: { BLOB_READ_WRITE_TOKEN: 'tok' }, blob })

describe('room codes', () => {
  it('are long, random and made of unambiguous characters', () => {
    const rooms = new Set(Array.from({ length: 200 }, () => newRoom()))
    expect(rooms.size).toBe(200)
    for (const room of rooms) expect(isRoom(room), room).toBe(true)
    expect([...rooms].join('')).not.toMatch(/[01ilo]/)
  })

  it('reject anything else', () => {
    for (const bad of ['', 'short', 'ABCDEFGH23', 'abcdefgh2!', 'abcdefgh231', '../../etc12', null, 12]) expect(isRoom(bad), String(bad)).toBe(false)
  })

  it('are made once per computer and then remembered', () => {
    const store = new Map()
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
    const first = myRoom(storage)
    expect(myRoom(storage)).toBe(first)
    store.set('vibe-remix:phone-room', 'garbage')
    expect(isRoom(myRoom(storage))).toBe(true)
  })

  it('give the phone a link and takes a place', () => {
    expect(phoneLink(ROOM, 'https://x.test', '/')).toBe(`https://x.test/rec.html?room=${ROOM}`)
    expect(takePath(ROOM, 'a.webm')).toBe(`takes/${ROOM}/a.webm`)
    expect(roomOfPath(`takes/${ROOM}/a.webm`)).toBe(ROOM)
    expect(roomOfPath(`takes/${ROOM}/deeper/a.webm`)).toBeNull()
    expect(roomOfPath('other/x')).toBeNull()
    expect(takeName('audio/mp4', new Date(2026, 0, 1, 9, 5, 7))).toBe('phone-09.05.07.m4a')
    expect(takeName('audio/webm;codecs=opus', new Date(2026, 0, 1, 9, 5, 7))).toBe('phone-09.05.07.webm')
  })
})

describe('/api/takes', () => {
  it('answers 503 for everything when no file store is connected', async () => {
    const h = createHandlers({ env: {}, blob: fakeBlob() })
    expect((await h.GET(req('GET', `?room=${ROOM}`))).status).toBe(503)
    expect((await h.POST(req('POST', '', {}))).status).toBe(503)
    expect((await h.DELETE(req('DELETE', `?room=${ROOM}&url=x`))).status).toBe(503)
  })

  it('only lets audio into a well-formed room, capped in size and expiring in a day', async () => {
    const blob = fakeBlob()
    const res = await on(blob).POST(req('POST', '', { type: 'blob.generate-client-token', payload: { pathname: `takes/${ROOM}/a.webm`, multipart: false, clientPayload: null } }))
    const { rules } = await res.json()
    expect(rules.allowedContentTypes).toContain('audio/webm')
    expect(rules.allowedContentTypes.every((t) => t.startsWith('audio/'))).toBe(true)
    expect(rules).toMatchObject({ maximumSizeInBytes: MAX_TAKE_BYTES, addRandomSuffix: true, ttlDays: 1 })
  })

  it('refuses uploads aimed anywhere else', async () => {
    const realRule = fakeBlob({ handleUpload: async ({ body, onBeforeGenerateToken }) => onBeforeGenerateToken(body.payload.pathname, null, false) })
    for (const pathname of ['takes/short/a.webm', 'secrets/a.webm', `takes/${ROOM}/../x.webm/y`, `${ROOM}/a.webm`]) {
      const res = await on(realRule).POST(req('POST', '', { type: 'blob.generate-client-token', payload: { pathname, multipart: false, clientPayload: null } }))
      expect(res.status, pathname).toBe(400)
    }
    expect((await on(fakeBlob()).POST(req('POST', '', 'not json'))).status).toBe(400)
  })

  it('lists only the asked room', async () => {
    const blob = fakeBlob({ list: vi.fn(async () => ({ blobs: [{ url: `https://store.test/takes/${ROOM}/phone-x1.webm`, pathname: `takes/${ROOM}/phone-x1.webm`, size: 9, uploadedAt: 'now' }] })) })
    const res = await on(blob).GET(req('GET', `?room=${ROOM}`))
    expect(blob.list.mock.calls[0][0]).toMatchObject({ prefix: `takes/${ROOM}/` })
    expect((await res.json()).takes).toEqual([{ url: `https://store.test/takes/${ROOM}/phone-x1.webm`, name: 'phone-x1.webm', size: 9, uploadedAt: 'now' }])
    expect((await on(blob).GET(req('GET', '?room=nope'))).status).toBe(400)
  })

  it('deletes a take only from the caller\'s own room', async () => {
    const blob = fakeBlob()
    const url = `https://store.test/takes/${ROOM}/phone-x1.webm`
    expect((await on(blob).DELETE(req('DELETE', `?room=${ROOM}&url=${encodeURIComponent(url)}`))).status).toBe(200)
    expect(blob.del).toHaveBeenCalledTimes(1)
    const other = 'https://store.test/takes/zzzzzzzz99/phone-x1.webm'
    expect((await on(blob).DELETE(req('DELETE', `?room=${ROOM}&url=${encodeURIComponent(other)}`))).status).toBe(400)
    expect((await on(blob).DELETE(req('DELETE', `?room=${ROOM}&url=garbage`))).status).toBe(400)
    expect(blob.del).toHaveBeenCalledTimes(1)
  })
})
