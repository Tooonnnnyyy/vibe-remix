// Talking to the assistant: speech in (the browser's speech recognition) and
// speech out (the browser's speech synthesis). Nothing here records or stores
// audio; the browser turns speech into text and this module passes the text on.
//
// Two ways to listen:
//   once  — press, say one thing, it stops by itself
//   call  — keeps listening between turns until hung up, or after a long silence
//
// Speech recognition is not in every browser, so everything is feature-detected
// and typing always remains.

export function speechSupport(win = globalThis) {
  const Recognition = win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null
  return {
    listen: typeof Recognition === 'function',
    speak: !!win.speechSynthesis && typeof win.SpeechSynthesisUtterance === 'function',
    Recognition
  }
}

// Things said so often, and so plainly, that they should not cost a request:
// the whole utterance has to be the command — "stop" yes, "stop the drums" no.
const COMMANDS = {
  play: ['play', 'play it', 'start', 'start playing', 'go', '播放', '开始', '开始播放', '放一下', '放'],
  stop: ['stop', 'pause', 'stop playing', '停', '停止', '暂停', '停一下', '停下'],
  undo: ['undo', 'undo that', 'go back', 'take that back', '撤销', '撤回', '取消', '退回去'],
  redo: ['redo', 'redo that', '重做', '恢复'],
  hangup: ['hang up', 'end call', 'end the call', 'bye', 'goodbye', 'bye bye', '挂断', '挂了', '结束通话', '再见', '拜拜']
}
const normalize = (text) => String(text ?? '').toLowerCase().replace(/[\s.,!?;:'"。，！？、；：]+/gu, ' ').trim()
const COMMAND_OF = new Map(Object.entries(COMMANDS).flatMap(([name, phrases]) => phrases.map((p) => [normalize(p), name])))

export const localCommand = (text) => COMMAND_OF.get(normalize(text)) ?? null

// Worth sending? Recognition turns coughs, music and half-words into text too.
export function worthSending(text, confidence = 1) {
  const clean = normalize(text)
  if (!clean) return false
  if (confidence > 0 && confidence < 0.35) return false // 0 means the browser gave no score
  const cjk = (clean.match(/[㐀-鿿]/gu) ?? []).length
  return cjk >= 2 || clean.replace(/ /g, '').length >= 4
}

// Which voice language suits this text: Chinese if it has Chinese in it.
export const languageOf = (text, fallback = 'en-US') => (/[㐀-鿿]/u.test(text) ? 'zh-CN' : fallback.startsWith('zh') ? 'en-US' : fallback)

const MESSAGES = {
  'not-allowed': 'The microphone is blocked for this site. Allow it in the browser’s address bar, then try again.',
  'service-not-allowed': 'This browser does not allow speech recognition here.',
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs a connection and could not reach its service.',
  'language-not-supported': 'This browser cannot recognise that language. Pick another in the menu.'
}

const SILENT_ROUNDS = 3 // in a call: this many listening rounds with no speech, then hang up

/**
 * @param on  { state(state), interim(text), final(text, confidence), error(message), ended(reason, mode) }
 *            state: 'idle' | 'listening' | 'hearing' | 'speaking'
 */
export function createVoice({ win = globalThis, on = {} } = {}) {
  const support = speechSupport(win)
  let recognition = null
  let mode = null // null | 'once' | 'call'
  let lang = 'en-US'
  let paused = false // in a call, while the assistant is thinking or speaking
  let silent = 0
  let heard = false // did this listening round catch any speech
  let state = 'idle'

  const set = (next) => {
    if (next === state) return
    state = next
    on.state?.(state)
  }

  function listen() {
    if (!support.listen || !mode || paused) return
    const r = (recognition = new support.Recognition())
    r.lang = lang
    r.interimResults = true
    r.continuous = false // one utterance per round; a call starts the next round itself
    r.maxAlternatives = 1
    heard = false
    r.onstart = () => r === recognition && set('listening')
    r.onspeechstart = () => r === recognition && set('hearing')
    r.onresult = (event) => {
      if (r !== recognition) return
      let interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        const best = result[0]
        if (!best) continue
        if (result.isFinal) {
          heard = true
          on.final?.(best.transcript.trim(), Number(best.confidence) || 0)
        } else interim += best.transcript
      }
      if (interim) on.interim?.(interim.trim())
    }
    r.onerror = (event) => {
      if (r !== recognition) return
      const code = event.error
      if (code === 'aborted' || code === 'no-speech') return // 'end' follows and decides what happens next
      end(MESSAGES[code] ?? `Speech recognition stopped (${code}).`, true)
    }
    r.onend = () => {
      if (r !== recognition) return
      recognition = null
      if (mode === 'call' && !paused) {
        silent = heard ? 0 : silent + 1
        if (silent >= SILENT_ROUNDS) return end('The call ended after a long silence.')
        return listen()
      }
      if (mode === 'once') end()
      else set('idle')
    }
    try {
      r.start()
    } catch {
      end('Could not start listening.', true)
    }
  }

  function drop() {
    const r = recognition
    recognition = null
    try {
      r?.abort()
    } catch {
      /* already stopped */
    }
  }

  function end(message, isError = false) {
    const was = mode
    mode = null
    paused = false
    drop()
    win.speechSynthesis?.cancel?.()
    set('idle')
    if (message && isError) on.error?.(message)
    else if (was) on.ended?.(message ?? null, was)
  }

  return {
    support,
    get mode() {
      return mode
    },
    get state() {
      return state
    },

    start(nextMode, language) {
      if (!support.listen) return on.error?.('Voice input is not available in this browser. Typing works everywhere.')
      end()
      mode = nextMode
      lang = language || lang
      silent = 0
      listen()
    },
    stop: () => end(),

    // In a call: stop listening while a request is out or the reply is spoken,
    // so the app's own voice and the music are not heard as the next request.
    hold() {
      if (mode !== 'call') return
      paused = true
      drop()
      set('idle')
    },
    resume() {
      if (mode !== 'call' || !paused) return
      paused = false
      silent = 0
      listen()
    },

    /** Read text aloud. Resolves when it has finished, or at once if it cannot. */
    speak(text, language) {
      if (!support.speak || !text) return Promise.resolve()
      return new Promise((resolve) => {
        const synth = win.speechSynthesis
        synth.cancel()
        const utterance = new win.SpeechSynthesisUtterance(text)
        utterance.lang = language || languageOf(text, lang)
        utterance.rate = 1.05
        const done = () => {
          if (state === 'speaking') set('idle')
          resolve()
        }
        utterance.onend = done
        utterance.onerror = done
        set('speaking')
        synth.speak(utterance)
      })
    },
    hush: () => win.speechSynthesis?.cancel?.()
  }
}
