// Pure helpers for the song library: making sense of text read off a
// screenshot, matching search results, and tap tempo. No DOM, no network.

const CJK = '\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af'

// Things a music app prints around a song that are not the song.
const UI_WORDS = new Set(
  (
    '播放 暂停 评论 分享 下载 收藏 喜欢 歌词 推荐 关注 已关注 搜索 我的 首页 发现 更多 会员 开通 立即开通 试听 原唱 伴奏 ' +
    '播放全部 全部播放 歌曲 专辑 歌手 视频 相似推荐 正在播放 播放列表 添加到 添加到歌单 标准 极高 无损 音质 倍速 定时关闭 ' +
    'play pause share download lyrics comments follow following search home library more premium now playing up next queue'
  )
    .split(' ')
    .map((w) => w.toLowerCase())
)
const BADGES = /\b(VIP|SVIP|SQ|HQ|HR|MV|Hi-?Res|4K|1080P|Dolby|Atmos|原唱|独家|首发|试听|无损|热门|新歌|Explicit)\b/gi

const HAS_CJK = new RegExp(`[${CJK}]`)

// Below this the engine is guessing; in practice such lines are noise.
const MIN_CONFIDENCE = 45

// One OCR line → the part that could be a title or an artist, or '' for noise.
export function cleanLine(raw) {
  let s = String(raw ?? '')
    .normalize('NFKC')
    // OCR spaces out Chinese: "晴 天" → "晴天"
    .replace(new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}])`, 'g'), '')
    .replace(/\d{1,2}:\d{2}(:\d{2})?/g, ' ') // clock and track times
    .replace(BADGES, ' ')
    .replace(/[♪♫♬🎵🎶▶►⏸⏯❤♥★☆•·|｜_~=<>«»©®]+/gu, ' ')
    .replace(/^(bgm|背景音乐|原声|配乐|音乐|歌曲|song|music|sound)\s*[:：\-—]\s*/i, '')
    .replace(/^\s*\d{1,3}\s*[.、)]\s*/, '') // "12. " playlist numbers
    .replace(new RegExp(`^[0-9a-zA-Z]\\s+(?=[${CJK}])`), '') // a stray mark read off an icon
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s\-—–:：,，.。]+|[\s\-—–:：,，.。]+$/g, '')
  if (s.length < 2 && !new RegExp(`[${CJK}]`).test(s)) return ''
  if (/^[\d\s.,%+\-/]+$/.test(s)) return '' // counts, percentages, dates
  if (UI_WORDS.has(s.toLowerCase())) return ''
  // "评论分享下载": a row of buttons read as one line
  let rest = s
  for (const word of UI_WORDS) if (HAS_CJK.test(word)) rest = rest.split(word).join('')
  if (!rest.trim()) return ''
  if (/^\d+(\.\d+)?\s*(万|亿|k|w|m)?\s*(次|人|条|首|评论|播放|粉丝|收藏|likes?|plays?|views?)/i.test(s)) return ''
  return s
}

/**
 * The same picture read twice — once with the Chinese (or Japanese, Korean)
 * model, once with the English one — merged into one list. Each model is
 * far better at its own script than a combined model is at both, so for
 * every line of the picture keep whichever reading the engine was surer of.
 */
export function mergeReadings(primary, english) {
  const out = primary.map((line) => ({ ...line }))
  for (const line of english) {
    const twin = out.find((o) => {
      const overlap = Math.min(o.top + o.height, line.top + line.height) - Math.max(o.top, line.top)
      return overlap > 0.5 * Math.min(o.height, line.height)
    })
    if (!twin) out.push({ ...line })
    // The English model reads Chinese as confident-looking nonsense, so it has
    // to be clearly surer before it replaces a line that has Chinese in it.
    else if (line.confidence > twin.confidence + (HAS_CJK.test(twin.text) ? 25 : 0)) Object.assign(twin, line)
  }
  return out.sort((a, b) => a.top - b.top)
}

/**
 * Lines from OCR ({ text, height, top, confidence }) → the usable ones, in
 * reading order, each with a `text` that is ready to search for.
 */
export function usefulLines(lines) {
  const seen = new Set()
  const out = []
  for (const line of [...lines].sort((a, b) => (a.top ?? 0) - (b.top ?? 0))) {
    const text = cleanLine(line.text)
    if (!text || (line.confidence ?? 100) < MIN_CONFIDENCE) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ ...line, text })
  }
  return out
}

// "歌名 - 歌手" / "Song — Artist" / "Song by Artist" → the two halves.
export function splitTitleArtist(text) {
  const m = /^(.+?)\s+(?:-|—|–|by)\s+(.+)$/i.exec(text) ?? /^(.+?)\s*[-—–]\s*(.+)$/.exec(text)
  return m ? { title: m[1].trim(), artist: m[2].trim() } : null
}

/**
 * Best guess at what to search for. On a "now playing" screen the title is
 * the biggest text and the artist is the line right under it; a video's BGM
 * tag is usually one line, "title - artist".
 */
export function guessQuery(lines) {
  const useful = usefulLines(lines)
  if (!useful.length) return ''
  const combined = useful.find((l) => splitTitleArtist(l.text))
  const biggest = useful.reduce((a, b) => ((b.height ?? 0) > (a.height ?? 0) * 1.15 ? b : a))
  const sized = useful.some((l) => (l.height ?? 0) > 0)
  if (combined && (!sized || combined === biggest)) {
    const { title, artist } = splitTitleArtist(combined.text)
    return `${title} ${artist}`
  }
  const below = useful[useful.indexOf(biggest) + 1]
  const artist = below && below.text.length <= 40 ? (splitTitleArtist(below.text)?.title ?? below.text) : ''
  return `${biggest.text} ${artist}`.trim()
}

/**
 * A playlist screenshot is rows of a title with a smaller artist line under
 * it. Turn the lines into one search per song: working up from the bottom,
 * a line clearly smaller than the one above it is that line's artist.
 */
export function songQueries(lines) {
  const useful = usefulLines(lines)
  const out = []
  for (let i = useful.length - 1; i >= 0; i--) {
    const line = useful[i]
    const above = useful[i - 1]
    const split = splitTitleArtist(line.text)
    if (!split && above && line.height > 0 && above.height > line.height * 1.15 && !splitTitleArtist(above.text)) {
      out.unshift(`${above.text} ${line.text}`)
      i--
    } else {
      out.unshift(split ? `${split.title} ${split.artist}` : line.text)
    }
  }
  return out
}

// Lower-case, strip brackets, punctuation and spaces: for spotting duplicates.
export function normalize(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[（(【[].*?[）)】\]]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

export const sameSong = (a, b) => normalize(a.title) === normalize(b.title) && normalize(a.artist) === normalize(b.artist)

// Beats per minute from the times (ms) of taps: the median gap between taps,
// which shrugs off one clumsy tap. Needs four taps; a long pause starts over.
export function tapTempo(times) {
  let taps = times.slice(-9)
  for (let i = taps.length - 1; i > 0; i--) {
    if (taps[i] - taps[i - 1] > 2500) {
      taps = taps.slice(i)
      break
    }
  }
  if (taps.length < 4) return null
  const gaps = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b)
  const median = gaps.length % 2 ? gaps[(gaps.length - 1) / 2] : (gaps[gaps.length / 2 - 1] + gaps[gaps.length / 2]) / 2
  const bpm = Math.round(60000 / median)
  return bpm >= 30 && bpm <= 300 ? bpm : null
}

export function formatDuration(seconds) {
  if (!(seconds > 0)) return ''
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// Where to listen: search pages on the services, plus the exact Apple page when known.
export function listenLinks(song) {
  const q = encodeURIComponent(`${song.title} ${song.artist}`.trim())
  return [
    { name: 'Apple Music', url: song.appleUrl || `https://music.apple.com/search?term=${q}` },
    { name: '网易云', url: `https://music.163.com/#/search/m/?s=${q}&type=1` },
    { name: 'Spotify', url: `https://open.spotify.com/search/${q}` },
    { name: 'YouTube Music', url: `https://music.youtube.com/search?q=${q}` }
  ]
}

// A library file or stored list → clean song records.
export function normalizeSongs(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.songs) ? raw.songs : []
  const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')
  const https = (v) => (typeof v === 'string' && /^https:\/\//.test(v) ? v : '')
  const out = []
  for (const s of list) {
    if (!s || typeof s !== 'object' || !str(s.title).trim()) continue
    const bpm = Number(s.bpm)
    const root = Number(s.key?.root)
    out.push({
      id: str(s.id, 60) || `song_${Math.random().toString(36).slice(2, 10)}`,
      title: str(s.title).trim(),
      artist: str(s.artist).trim(),
      album: str(s.album).trim(),
      duration: Number(s.duration) > 0 ? Number(s.duration) : 0,
      artwork: https(s.artwork),
      previewUrl: https(s.previewUrl),
      appleUrl: https(s.appleUrl),
      genre: str(s.genre, 60),
      source: str(s.source, 20) || 'manual',
      bpm: bpm >= 30 && bpm <= 300 ? Math.round(bpm) : null,
      key: Number.isInteger(root) && root >= 0 && root < 12 ? { root, scale: s.key.scale === 'minor' ? 'minor' : 'major' } : null,
      note: str(s.note, 500),
      addedAt: Number(s.addedAt) || Date.now()
    })
  }
  return out
}
