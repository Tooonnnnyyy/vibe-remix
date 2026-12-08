// The phone's page: record, then send the take to the paired computer's room.

import { upload } from '@vercel/blob/client'
import { isRoom, takeName, takePath } from './pairing.js'

const $ = (id) => document.getElementById(id)
const room = new URLSearchParams(location.search).get('room')
const button = $('rec-button')
const status = (text) => ($('rec-status').textContent = text)
let recorder = null
let started = 0
let timer = null

const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

if (!isRoom(room)) {
  button.disabled = true
  status('This link is missing its room code. Open the link or scan the code shown on your computer (studio → 📱 phone).')
} else if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder !== 'function') {
  button.disabled = true
  status('This browser cannot record from the microphone.')
} else {
  $('rec-room').textContent = `paired with room ${room.slice(0, 3)}…${room.slice(-2)}`
  status('Press record. Press again to stop and send.')
}

async function send(blob) {
  const type = (blob.type || 'audio/webm').split(';')[0]
  const name = takeName(type)
  const item = document.createElement('li')
  item.textContent = `${name} — sending…`
  $('rec-list').prepend(item)
  try {
    await upload(takePath(room, name), blob, { access: 'public', handleUploadUrl: '/api/takes', contentType: type })
    item.textContent = `${name} — sent ✓ (${(blob.size / 1048576).toFixed(1)} MB)`
    status('Sent. It appears in the studio on your computer in a few seconds.')
  } catch (err) {
    item.textContent = `${name} — not sent`
    status(/not switched on|503/.test(String(err?.message)) ? 'Phone sync is not switched on for this site yet.' : 'The take could not be sent. Check the connection and record again.')
  }
}

button.addEventListener('click', async () => {
  if (recorder) return recorder.stop()
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
  } catch (err) {
    return status(err?.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site in the browser settings.' : 'No microphone could be opened.')
  }
  const chunks = []
  recorder = new MediaRecorder(stream)
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)
  recorder.onstop = () => {
    const type = recorder.mimeType || chunks[0]?.type || 'audio/webm'
    recorder = null
    clearInterval(timer)
    stream.getTracks().forEach((t) => t.stop())
    button.setAttribute('aria-pressed', 'false')
    button.textContent = '● Record'
    const blob = new Blob(chunks, { type })
    if (blob.size < 2000) return status('Nothing was recorded.')
    send(blob)
  }
  recorder.start()
  started = Date.now()
  timer = setInterval(() => ($('rec-time').textContent = clock(Date.now() - started)), 250)
  button.setAttribute('aria-pressed', 'true')
  button.textContent = '■ Stop & send'
  status('Recording…')
})
