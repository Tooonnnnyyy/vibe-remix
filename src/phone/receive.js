// The computer's side of phone recording: show the pairing link, watch the
// room, and bring each take that arrives onto a studio track.

import qrcode from 'qrcode-generator'
import { myRoom, phoneLink } from './pairing.js'
import { track } from '../analytics.js'

const FAST = 4000 // while the pairing window is open
const SLOW = 20000 // in the background

export function initPhoneReceiver(dialog, { importTake, toast, fetchFn = (...args) => fetch(...args), endpoint = `${import.meta.env?.BASE_URL ?? '/'}api/takes` }) {
  const room = myRoom()
  const link = phoneLink(room)
  const seen = new Set()
  let timer = null
  let off = false // the site has no file store: stop asking

  const qr = qrcode(0, 'M')
  qr.addData(link)
  qr.make()
  dialog.innerHTML = `
    <h2 id="ph-title">📱 Record on your phone</h2>
    <p>Scan this with your phone's camera, or open the link there. Record, press stop, and the take lands on a new track here. The link stays the same for this computer, so you can keep it on your phone.</p>
    <div class="ph__qr" role="img" aria-label="QR code for the phone link">${qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}</div>
    <p class="ph__link"><a href="${link}" target="_blank" rel="noopener">${link}</a></p>
    <p class="ph__status" role="status">Waiting for a take…</p>
    <form method="dialog"><button class="btn-s" type="submit">close</button></form>`
  dialog.setAttribute('aria-labelledby', 'ph-title')
  const status = (text) => (dialog.querySelector('.ph__status').textContent = text)

  async function check() {
    if (off || document.hidden) return
    let response
    try {
      response = await fetchFn(`${endpoint}?room=${room}`)
    } catch {
      return status('Could not reach the server — still trying.')
    }
    if (response.status === 503 || response.status === 404) {
      off = true
      return status('Phone sync is not switched on for this site yet (it needs a file store).')
    }
    if (!response.ok) return
    const { takes = [] } = await response.json()
    for (const take of takes) {
      if (seen.has(take.url)) continue
      seen.add(take.url)
      try {
        const got = await fetchFn(take.url)
        if (!got.ok) throw new Error(`download ${got.status}`)
        const blob = await got.blob()
        // Keep the take on the server unless it really became a track.
        const placed = await importTake(new File([blob], take.name.replace(/-[A-Za-z0-9]{6,}(\.[a-z0-9]+)$/, '$1'), { type: blob.type || 'audio/webm' }))
        if (!placed) throw new Error('not placed')
        status(`Got “${take.name}”. It is on a new track.`)
        toast(`A take from your phone arrived.`)
        track('phone_take', {})
        // Collected: it no longer needs to sit on the server.
        fetchFn(`${endpoint}?room=${room}&url=${encodeURIComponent(take.url)}`, { method: 'DELETE' }).catch(() => {})
      } catch {
        seen.delete(take.url)
        status('A take arrived but could not be read. It will be tried again.')
      }
    }
  }

  function schedule() {
    clearInterval(timer)
    if (!off) timer = setInterval(check, dialog.open ? FAST : SLOW)
  }
  dialog.addEventListener('close', schedule)
  schedule()

  return {
    room,
    link,
    check,
    open() {
      dialog.showModal()
      check()
      schedule()
    }
  }
}
