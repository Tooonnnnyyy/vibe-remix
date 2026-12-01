// Reading the text off a screenshot, in the browser. The image is never
// uploaded: Tesseract (an OCR engine compiled to WebAssembly) runs locally.
// Its code and language data (a few megabytes) are downloaded from a CDN the
// first time and cached by the browser after that.

import { mergeReadings } from './text.js'

// [primary model, label]. Every choice but plain English is read twice —
// once with this model, once with the English one — and the results merged.
export const OCR_LANGS = [
  ['chi_sim', '中文（简体）+ English'],
  ['chi_tra', '中文（繁體）+ English'],
  ['eng', 'English'],
  ['jpn', '日本語 + English'],
  ['kor', '한국어 + English']
]

const workers = new Map() // language → Promise<worker>
let onProgress = null

function getWorker(lang) {
  if (!workers.has(lang)) {
    workers.set(
      lang,
      import('tesseract.js').then(({ createWorker }) => createWorker(lang, 1, { logger: (m) => onProgress?.(m.status, m.progress ?? 0) }))
    )
    workers.get(lang).catch(() => workers.delete(lang)) // let a failed download be retried
  }
  return workers.get(lang)
}

// Music apps love light text on dark, blurry artwork, which OCR reads badly.
// Turn the picture into large dark-on-light greyscale first, with a margin
// (text touching the edge of a tight crop is often missed).
async function prepare(file, { target = 2400, pad = 32 } = {}) {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(3, Math.max(1, target / Math.max(bitmap.width, bitmap.height)))
  const w = Math.round(bitmap.width * scale)
  const h = Math.round(bitmap.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w + pad * 2
  canvas.height = h + pad * 2
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, pad, pad, w, h)
  const image = ctx.getImageData(pad, pad, w, h)
  const px = image.data
  let sum = 0
  for (let i = 0; i < px.length; i += 4) {
    const grey = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
    px[i] = grey
    sum += grey
  }
  const dark = sum / (px.length / 4) < 120
  for (let i = 0; i < px.length; i += 4) {
    let grey = dark ? 255 - px[i] : px[i]
    grey = Math.min(255, Math.max(0, (grey - 128) * 1.35 + 128)) // a little more contrast
    px[i] = px[i + 1] = px[i + 2] = grey
  }
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.putImageData(image, pad, pad)
  return { canvas, scale, pad }
}

async function readWith(lang, canvas, scale, margin) {
  const engine = await getWorker(lang)
  // Page segmentation mode 6: treat the picture as one block of text lines,
  // top to bottom — the closest of Tesseract's layouts to an app screen.
  await engine.setParameters({ tessedit_pageseg_mode: '6' })
  const { data } = await engine.recognize(canvas, {}, { blocks: true })
  const lines = []
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const text = (line.text ?? '').trim()
        if (!text) continue
        lines.push({
          text,
          height: (line.bbox.y1 - line.bbox.y0) / scale,
          top: (line.bbox.y0 - margin) / scale,
          confidence: line.confidence ?? 0
        })
      }
    }
  }
  return lines
}

/**
 * @returns {Promise<Array<{ text, height, top, confidence }>>} one entry per
 *   line of text, with its size so the caller can tell a title from small print.
 */
export async function readScreenshot(file, { lang = 'chi_sim', progress } = {}) {
  onProgress = progress
  const { canvas, scale, pad } = await prepare(file)
  if (lang === 'eng') return readWith('eng', canvas, scale, pad)
  const [primary, english] = await Promise.all([readWith(lang, canvas, scale, pad), readWith('eng', canvas, scale, pad)])
  return mergeReadings(primary, english)
}
