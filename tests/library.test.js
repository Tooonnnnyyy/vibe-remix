import { describe, expect, it } from 'vitest'
import { cleanLine, formatDuration, guessQuery, listenLinks, mergeReadings, normalize, normalizeSongs, sameSong, songQueries, splitTitleArtist, tapTempo, usefulLines } from '../src/library/text.js'
import { searchSongs } from '../src/library/search.js'

describe('reading screenshot text', () => {
  it('cleans what OCR and music apps add around a name', () => {
    expect(cleanLine('晴 天')).toBe('晴天')
    expect(cleanLine('♫ 起风了 - 买辣椒也用券 ')).toBe('起风了 - 买辣椒也用券')
    expect(cleanLine('12. Shape of You')).toBe('Shape of You')
    expect(cleanLine('孤勇者 VIP SQ')).toBe('孤勇者')
    expect(cleanLine('BGM: 跳楼机 - LBI利比')).toBe('跳楼机 - LBI利比')
    expect(cleanLine('背景音乐：稻香')).toBe('稻香')
    expect(cleanLine('ｆｕｌｌ ｗｉｄｔｈ')).toBe('full width')
  })

  it('drops lines that are not names', () => {
    for (const noise of ['评论分享下载', '03:45', '01:12 / 04:29', '播放', '评论', 'Lyrics', '1234', '12.5万 次播放', '99+', '', ' - ', 'a']) {
      expect(cleanLine(noise), noise).toBe('')
    }
    expect(cleanLine('爱')).toBe('爱') // a one-character Chinese title is real
  })

  it('keeps useful lines in reading order, once each, skipping low-confidence junk', () => {
    const lines = usefulLines([
      { text: '周杰伦 - 叶惠美', top: 300, confidence: 90 },
      { text: '晴 天', top: 240, confidence: 92 },
      { text: '晴天', top: 600, confidence: 80 },
      { text: 'x#@!', top: 100, confidence: 10 },
      { text: '02:31', top: 700, confidence: 95 }
    ])
    expect(lines.map((l) => l.text)).toEqual(['晴天', '周杰伦 - 叶惠美'])
  })

  it('merges a Chinese and an English reading, keeping the surer one per line', () => {
    const chinese = [
      { text: '晴 天', top: 100, height: 40, confidence: 81 },
      { text: 'd Sheeran', top: 200, height: 20, confidence: 79 },
      { text: '评论', top: 400, height: 16, confidence: 90 }
    ]
    const english = [
      { text: 'BEX', top: 102, height: 38, confidence: 21 },
      { text: 'Ed Sheeran', top: 201, height: 20, confidence: 96 },
      { text: 'Blinding Lights', top: 300, height: 20, confidence: 95 }
    ]
    expect(mergeReadings(chinese, english).map((l) => l.text)).toEqual(['晴 天', 'Ed Sheeran', 'Blinding Lights', '评论'])
    expect(mergeReadings([], english)).toHaveLength(3)
  })

  it('does not let confident English nonsense replace a Chinese line', () => {
    const merged = mergeReadings([{ text: '孤勇者 - 陈奕迅', top: 0, height: 20, confidence: 52 }], [{ text: 'n MEE - FER', top: 1, height: 20, confidence: 65 }])
    expect(merged[0].text).toBe('孤勇者 - 陈奕迅')
    expect(cleanLine('0 孤勇者 - 陈奕迅')).toBe('孤勇者 - 陈奕迅')
  })

  it('turns a playlist into one search per song', () => {
    const row = (text, top, height) => ({ text, top, height, confidence: 90 })
    const playlist = [
      row('我喜欢的音乐', 20, 22),
      row('稻香', 80, 17),
      row('周杰伦', 104, 13),
      row('Shape of You', 150, 17),
      row('Ed Sheeran', 174, 13),
      row('起风了', 220, 17), // its artist line was unreadable
      row('Blinding Lights', 290, 17),
      row('The Weeknd', 314, 13)
    ]
    expect(songQueries(playlist)).toEqual(['我喜欢的音乐', '稻香 周杰伦', 'Shape of You Ed Sheeran', '起风了', 'Blinding Lights The Weeknd'])
    expect(songQueries([row('♫ 跳楼机 - LBI利比', 0, 16)])).toEqual(['跳楼机 LBI利比'])
  })

  it('splits "title - artist"', () => {
    expect(splitTitleArtist('起风了 - 买辣椒也用券')).toEqual({ title: '起风了', artist: '买辣椒也用券' })
    expect(splitTitleArtist('Shape of You by Ed Sheeran')).toEqual({ title: 'Shape of You', artist: 'Ed Sheeran' })
    expect(splitTitleArtist('晴天')).toBeNull()
  })

  it('guesses the search from a now-playing screen: biggest text, then the line under it', () => {
    const lines = [
      { text: '9:41', top: 10, height: 14, confidence: 95 },
      { text: '晴 天', top: 520, height: 44, confidence: 90 },
      { text: '周杰伦 - 叶惠美', top: 580, height: 22, confidence: 88 },
      { text: '故事的小黄花 从出生那年就飘着', top: 700, height: 20, confidence: 85 },
      { text: '01:12 04:29', top: 900, height: 14, confidence: 95 }
    ]
    expect(guessQuery(lines)).toBe('晴天 周杰伦')
  })

  it('guesses the search from a one-line BGM tag', () => {
    expect(guessQuery([{ text: '♫ 跳楼机 - LBI利比', top: 0, confidence: 90 }])).toBe('跳楼机 LBI利比')
    expect(guessQuery([{ text: '播放', top: 0, confidence: 90 }])).toBe('')
  })
})

describe('matching and formatting', () => {
  it('normalizes names for duplicate checks', () => {
    expect(normalize('Shape of You (Live)')).toBe('shapeofyou')
    expect(normalize('晴天（Live）')).toBe('晴天')
    expect(sameSong({ title: 'Shape Of You', artist: 'Ed Sheeran' }, { title: 'shape of you', artist: 'ed  sheeran' })).toBe(true)
    expect(sameSong({ title: '晴天', artist: '周杰伦' }, { title: '稻香', artist: '周杰伦' })).toBe(false)
  })

  it('formats lengths and builds listen links', () => {
    expect(formatDuration(270)).toBe('4:30')
    expect(formatDuration(0)).toBe('')
    const links = listenLinks({ title: '晴天', artist: '周杰伦', appleUrl: 'https://music.apple.com/x' })
    expect(links[0]).toEqual({ name: 'Apple Music', url: 'https://music.apple.com/x' })
    expect(links.find((l) => l.name === '网易云').url).toContain(encodeURIComponent('晴天 周杰伦'))
    expect(links.every((l) => l.url.startsWith('https://'))).toBe(true)
  })

  it('reads tempo from taps and ignores one clumsy tap', () => {
    const steady = Array.from({ length: 8 }, (_, i) => 1000 + i * 500)
    expect(tapTempo(steady)).toBe(120)
    expect(tapTempo([0, 500, 1000])).toBeNull() // not enough taps yet
    const clumsy = [0, 500, 1000, 1640, 2000, 2500, 3000]
    expect(tapTempo(clumsy)).toBe(120)
    // a long pause starts a new count
    expect(tapTempo([0, 400, 800, 1200, 9000, 9600, 10200, 10800])).toBe(100)
  })

  it('cleans an imported library file', () => {
    const songs = normalizeSongs({
      songs: [
        { title: ' 晴天 ', artist: '周杰伦', bpm: 137.4, key: { root: 7, scale: 'major' }, artwork: 'https://a/b.jpg', previewUrl: 'javascript:alert(1)' },
        { title: '', artist: 'nobody' },
        { title: 'x', bpm: 9999, key: { root: 40 } },
        null
      ]
    })
    expect(songs).toHaveLength(2)
    expect(songs[0]).toMatchObject({ title: '晴天', bpm: 137, key: { root: 7, scale: 'major' }, artwork: 'https://a/b.jpg', previewUrl: '' })
    expect(songs[1]).toMatchObject({ title: 'x', bpm: null, key: null })
    expect(normalizeSongs('junk')).toEqual([])
  })
})

describe('searchSongs', () => {
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
  const itunesRow = (name, artist, ms = 200000) => ({ trackName: name, artistName: artist, collectionName: 'Album', trackTimeMillis: ms, artworkUrl100: 'https://img/100x100bb.jpg', previewUrl: 'https://audio/p.m4a', trackViewUrl: 'https://music.apple.com/t' })

  it('lists songs with previews first, then name-only matches not already there', async () => {
    const calls = []
    const fetchFn = async (url) => {
      calls.push(url)
      if (url.includes('itunes')) return json({ results: [itunesRow('晴天', '周杰伦', 269000)] })
      return json([
        { trackName: '晴天', artistName: '周杰伦', albumName: '叶惠美', duration: 270 },
        { trackName: '晴天', artistName: '别人', albumName: '', duration: 200 }
      ])
    }
    const { songs, notes } = await searchSongs(' 晴天 周杰伦 ', { fetchFn })
    expect(notes).toEqual([])
    expect(songs.map((s) => [s.title, s.artist, s.source])).toEqual([
      ['晴天', '周杰伦', 'itunes'],
      ['晴天', '别人', 'lrclib']
    ])
    expect(songs[0].artwork).toContain('200x200')
    expect(calls.find((u) => u.includes('itunes'))).toContain('country=tw')
  })

  it('falls back to the US store when the chosen one has nothing', async () => {
    const stores = []
    const fetchFn = async (url) => {
      if (!url.includes('itunes')) return json([])
      stores.push(new URL(url).searchParams.get('country'))
      return json({ results: stores.length === 1 ? [] : [itunesRow('Shape of You', 'Ed Sheeran')] })
    }
    const { songs } = await searchSongs('shape of you', { store: 'tw', fetchFn })
    expect(stores).toEqual(['tw', 'us'])
    expect(songs).toHaveLength(1)
  })

  it('still answers from the other source when one is rate-limited or down', async () => {
    const fetchFn = async (url) => (url.includes('itunes') ? json({}, 403) : json([{ trackName: '稻香', artistName: '周杰伦', duration: 223 }]))
    const { songs, notes } = await searchSongs('稻香', { fetchFn })
    expect(songs.map((s) => s.source)).toEqual(['lrclib'])
    expect(notes[0]).toMatch(/limiting requests/)

    const down = async () => {
      throw new Error('offline')
    }
    const none = await searchSongs('稻香', { fetchFn: down })
    expect(none.songs).toEqual([])
    expect(none.notes).toHaveLength(2)
  })

  it('does not search for nothing', async () => {
    let called = false
    await searchSongs('   ', { fetchFn: async () => ((called = true), json([])) })
    expect(called).toBe(false)
  })
})
