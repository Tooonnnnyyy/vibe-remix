import { describe, expect, it, vi } from 'vitest'
import { createVoice, languageOf, localCommand, speechSupport, worthSending } from '../src/assist/voice.js'

// A stand-in for the browser's speech recognition: tests fire its events by hand.
function fakeWindow({ listen = true, speak = true } = {}) {
  const made = []
  class Recognition {
    constructor() {
      made.push(this)
    }
    start() {
      this.started = true
      this.onstart?.()
    }
    abort() {
      this.aborted = true
    }
    say(transcript, { final = true, confidence = 0.9 } = {}) {
      this.onspeechstart?.()
      const result = Object.assign([{ transcript, confidence }], { isFinal: final })
      this.onresult?.({ resultIndex: 0, results: [result] })
    }
    finish() {
      this.onend?.()
    }
    fail(error) {
      this.onerror?.({ error })
      this.onend?.()
    }
  }
  const spoken = []
  const win = {}
  if (listen) win.webkitSpeechRecognition = Recognition
  if (speak) {
    win.SpeechSynthesisUtterance = class {
      constructor(text) {
        this.text = text
      }
    }
    win.speechSynthesis = { speak: (u) => spoken.push(u), cancel: vi.fn() }
  }
  return { win, made, spoken, last: () => made.at(-1) }
}
const recorder = () => {
  const seen = { states: [], finals: [], interims: [], errors: [], ended: [] }
  return {
    seen,
    on: { state: (s) => seen.states.push(s), final: (t, c) => seen.finals.push([t, c]), interim: (t) => seen.interims.push(t), error: (m) => seen.errors.push(m), ended: (m) => seen.ended.push(m) }
  }
}

describe('what needs no assistant', () => {
  it('recognises whole-utterance commands in English and Chinese', () => {
    expect(['Play', 'play it.', '播放', '开始']).toSatisfy((list) => list.every((t) => localCommand(t) === 'play'))
    expect(['stop', 'Pause!', '停', '暂停。']).toSatisfy((list) => list.every((t) => localCommand(t) === 'stop'))
    expect(localCommand('撤销')).toBe('undo')
    expect(localCommand('Undo that')).toBe('undo')
    expect(localCommand('redo')).toBe('redo')
    expect(localCommand('hang up')).toBe('hangup')
    expect(localCommand('挂断')).toBe('hangup')
  })

  it('leaves real requests alone, even when they contain a command word', () => {
    for (const text of ['stop the drums', 'play it slower', 'undo the echo on the melody', '把鼓停掉', '']) expect(localCommand(text), text).toBeNull()
  })
})

describe('what is worth a request', () => {
  it('sends real sentences and drops noise', () => {
    expect(worthSending('make it slower')).toBe(true)
    expect(worthSending('慢一点')).toBe(true)
    expect(worthSending('uh')).toBe(false)
    expect(worthSending('嗯')).toBe(false)
    expect(worthSending('  ...  ')).toBe(false)
    expect(worthSending('make it slower', 0.2)).toBe(false) // the browser itself was unsure
    expect(worthSending('make it slower', 0)).toBe(true) // 0 means no score was given
  })

  it('picks a reading voice from the text', () => {
    expect(languageOf('慢一点了')).toBe('zh-CN')
    expect(languageOf('Slower now.', 'en-GB')).toBe('en-GB')
    expect(languageOf('Slower now.', 'zh-CN')).toBe('en-US')
  })
})

describe('speech support', () => {
  it('detects the prefixed constructor and reports what is missing', () => {
    expect(speechSupport(fakeWindow().win)).toMatchObject({ listen: true, speak: true })
    expect(speechSupport(fakeWindow({ listen: false, speak: false }).win)).toMatchObject({ listen: false, speak: false })
  })

  it('says so instead of failing where the browser has no speech recognition', () => {
    const { win } = fakeWindow({ listen: false })
    const { on, seen } = recorder()
    createVoice({ win, on }).start('once', 'en-US')
    expect(seen.errors[0]).toMatch(/not available/)
  })
})

describe('talk: one request', () => {
  it('listens, passes on interim and final text, and stops by itself', () => {
    const fake = fakeWindow()
    const { on, seen } = recorder()
    const voice = createVoice({ win: fake.win, on })
    voice.start('once', 'zh-CN')
    expect(fake.last().lang).toBe('zh-CN')
    expect(fake.last().interimResults).toBe(true)
    fake.last().say('慢一', { final: false })
    fake.last().say('慢一点', { confidence: 0.8 })
    fake.last().finish()
    expect(seen.interims).toEqual(['慢一'])
    expect(seen.finals).toEqual([['慢一点', 0.8]])
    expect(seen.states).toEqual(['listening', 'hearing', 'idle'])
    expect(voice.mode).toBeNull()
    expect(fake.made).toHaveLength(1) // it did not start listening again
  })

  it('explains a blocked microphone', () => {
    const fake = fakeWindow()
    const { on, seen } = recorder()
    const voice = createVoice({ win: fake.win, on })
    voice.start('once')
    fake.last().fail('not-allowed')
    expect(seen.errors[0]).toMatch(/microphone is blocked/)
    expect(voice.mode).toBeNull()
  })
})

describe('call: a conversation', () => {
  it('keeps listening round after round', () => {
    const fake = fakeWindow()
    const { on, seen } = recorder()
    const voice = createVoice({ win: fake.win, on })
    voice.start('call', 'en-US')
    fake.last().say('make it slower')
    fake.last().finish()
    expect(fake.made).toHaveLength(2)
    fake.last().say('add an echo')
    fake.last().finish()
    expect(seen.finals.map(([t]) => t)).toEqual(['make it slower', 'add an echo'])
    expect(voice.mode).toBe('call')
  })

  it('does not listen while the request is out or the reply is spoken', async () => {
    const fake = fakeWindow()
    const { on, seen } = recorder()
    const voice = createVoice({ win: fake.win, on })
    voice.start('call', 'en-US')
    const first = fake.last()
    first.say('make it slower')
    voice.hold()
    expect(first.aborted).toBe(true)
    first.finish() // the aborted round ending must not start a new one
    expect(fake.made).toHaveLength(1)
    const speaking = voice.speak('Slower now.')
    expect(fake.spoken[0].text).toBe('Slower now.')
    expect(seen.states.at(-1)).toBe('speaking')
    fake.spoken[0].onend()
    await speaking
    voice.resume()
    expect(fake.made).toHaveLength(2)
    expect(seen.states.at(-1)).toBe('listening')
  })

  it('hangs up after a long silence, and when asked to', () => {
    const fake = fakeWindow()
    const { on, seen } = recorder()
    const voice = createVoice({ win: fake.win, on })
    voice.start('call')
    fake.last().fail('no-speech')
    fake.last().fail('no-speech')
    expect(voice.mode).toBe('call')
    fake.last().fail('no-speech')
    expect(voice.mode).toBeNull()
    expect(seen.ended[0]).toMatch(/long silence/)
    expect(seen.errors).toEqual([]) // silence is not an error

    voice.start('call')
    voice.stop()
    expect(voice.mode).toBeNull()
    expect(fake.last().aborted).toBe(true)
  })

  it('silence between requests does not add up across a conversation', () => {
    const fake = fakeWindow()
    const voice = createVoice({ win: fake.win, on: {} })
    voice.start('call')
    fake.last().fail('no-speech')
    fake.last().fail('no-speech')
    fake.last().say('make it slower')
    fake.last().finish()
    fake.last().fail('no-speech')
    fake.last().fail('no-speech')
    expect(voice.mode).toBe('call')
  })
})
