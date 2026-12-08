// The console: start from a preset script, ask for changes in plain words, and
// read or edit the script that built the song. All three write the same thing —
// a list of operations (see ops.js) — so nothing the assistant or a preset does
// is hidden: it is in the script, and the script can be edited, saved and run.

import { PRESETS } from './presets.js'
import { formatScript } from './ops.js'
import { esc } from './dom.js'
import { createVoice, localCommand, worthSending } from '../assist/voice.js'
import { track } from '../analytics.js'

const IDEAS = ['make it slower and warmer', 'give the melody to a flute', 'busier drums', 'add an echo to the melody', 'repeat bars 1–8 once more', 'a new sad piano song']

const HISTORY_TURNS = 8 // how much of the conversation travels with each request
const CALL_REQUESTS = 40 // a call ends by itself after this many requests: each one costs money
const PREFS_KEY = 'vibe-remix:voice'
const LANGUAGES = [
  ['', 'auto'],
  ['zh-CN', '中文 (普通话)'],
  ['en-US', 'English'],
  ['zh-HK', '粵語'],
  ['zh-TW', '國語 (台灣)']
]
const STATE_TEXT = { listening: 'listening…', hearing: 'hearing you…', speaking: 'speaking…', thinking: 'working on it…' }
const COMMAND_TEXT = { play: 'Playing.', stop: 'Stopped.', undo: 'Undid the last edit.', redo: 'Redid it.' }

function loadPrefs() {
  try {
    return { speak: false, lang: '', ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') }
  } catch {
    return { speak: false, lang: '' }
  }
}

export function createConsole(root, { store, actions, accessCode }) {
  const log = [] // { kind: 'you' | 'say' | 'ok' | 'skip' | 'note' | 'error', text }
  const history = [] // { you, say, did } — what the assistant is reminded of
  const prefs = loadPrefs()
  let next = null // after an answer: { options, undoMark } offered under the log
  let dirty = false // the script box holds edits that have not been run
  let busy = false
  let cancel = null // AbortController of the request in flight
  let callCount = 0

  root.innerHTML = `
    <section class="con__col con__presets" aria-labelledby="con-presets-title">
      <h3 id="con-presets-title">Presets <span class="con__hint">pick one — it writes the song and plays it</span></h3>
      <div class="con__cards">
        ${PRESETS.map(
          (p) => `<button class="con__card" type="button" data-preset="${esc(p.id)}">
            <span class="con__card-name">▶ ${esc(p.name)}</span>
            <span class="con__card-mood">${esc(p.mood)}</span>
          </button>`
        ).join('')}
      </div>
    </section>

    <section class="con__col con__ask" aria-labelledby="con-ask-title">
      <h3 id="con-ask-title">Assistant <span class="con__hint">type or talk — it changes the song while it plays</span>
        <button class="con__clear" type="button" data-act="clear">clear chat</button></h3>
      <div class="con__log" role="log" aria-label="conversation"></div>
      <div class="con__next"></div>
      <form class="con__form">
        <label class="sr-only" for="con-prompt">what should change</label>
        <input id="con-prompt" class="con__prompt" type="text" maxlength="600" autocomplete="off" placeholder="e.g. make the chorus bigger · 把鼓换成更轻的" />
        <button class="btn-s con__mic" type="button" data-act="mic" aria-pressed="false" title="say one request">🎙 talk</button>
        <button class="btn-s con__call" type="button" data-act="call" aria-pressed="false" title="a hands-free conversation: it keeps listening and answers aloud until you hang up">☎ call</button>
        <button class="btn-s btn-s--magic con__send" type="submit">ask</button>
        <button class="btn-s con__cancel" type="button" data-act="cancel" hidden>cancel</button>
      </form>
      <div class="con__voice">
        <span class="con__state" hidden></span>
        <progress class="con__busy" aria-label="the assistant is working" hidden></progress>
        <span class="con__voice-opts">
          <input id="con-speak" class="con__speak" type="checkbox" /><label for="con-speak">read replies aloud</label>
          <label for="con-lang">voice language</label>
          <select id="con-lang" class="con__lang">${LANGUAGES.map(([value, label]) => `<option value="${value}">${esc(label)}</option>`).join('')}</select>
        </span>
        <span class="con__voice-note"></span>
      </div>
      <details class="con__code">
        <summary>access code</summary>
        <label>If this site asks for a code before the assistant answers, enter it here. It is kept in this browser only.
          <input class="con__code-input" type="password" autocomplete="off" aria-label="assistant access code" />
        </label>
      </details>
    </section>

    <section class="con__col con__script" aria-labelledby="con-script-title">
      <h3 id="con-script-title">Script <span class="con__hint">the steps that built this song</span></h3>
      <textarea class="con__editor" spellcheck="false" aria-label="script: a list of operations as JSON"></textarea>
      <div class="con__script-bar">
        <button class="btn-s btn-s--play" type="button" data-act="run" title="run the script in the box">▶ run</button>
        <button class="btn-s" type="button" data-act="revert" title="put the song's own script back in the box" hidden>revert</button>
        <button class="btn-s" type="button" data-act="import" title="open a .vibescript.json file">import</button>
        <button class="btn-s" type="button" data-act="export" title="save the script as a file to share or reuse">export</button>
        <span class="con__status" role="status"></span>
      </div>
      <input class="con__file" type="file" accept=".json,application/json" hidden />
    </section>`

  const el = {
    log: root.querySelector('.con__log'),
    form: root.querySelector('.con__form'),
    prompt: root.querySelector('.con__prompt'),
    send: root.querySelector('.con__send'),
    cancel: root.querySelector('.con__cancel'),
    next: root.querySelector('.con__next'),
    mic: root.querySelector('.con__mic'),
    call: root.querySelector('.con__call'),
    state: root.querySelector('.con__state'),
    busy: root.querySelector('.con__busy'),
    speak: root.querySelector('.con__speak'),
    lang: root.querySelector('.con__lang'),
    voiceOpts: root.querySelector('.con__voice-opts'),
    voiceNote: root.querySelector('.con__voice-note'),
    code: root.querySelector('.con__code'),
    codeInput: root.querySelector('.con__code-input'),
    editor: root.querySelector('.con__editor'),
    revert: root.querySelector('[data-act="revert"]'),
    status: root.querySelector('.con__status'),
    file: root.querySelector('.con__file')
  }
  el.codeInput.value = accessCode.get()

  // ---- log -----------------------------------------------------------------

  function say(kind, text) {
    log.push({ kind, text })
    if (log.length > 80) log.splice(0, log.length - 80)
    renderLog()
  }

  function sayResults(results) {
    for (const r of results) say(r.ok ? 'ok' : 'skip', r.ok ? r.text : `skipped — ${r.text}`)
  }

  function renderLog() {
    el.log.innerHTML = log.length
      ? log.map((line) => `<p class="con__line con__line--${line.kind}">${esc(line.text)}</p>`).join('')
      : `<p class="con__line con__line--note">Nothing yet. Run a preset, or describe a change — each step is added to the script on the right, and one undo takes it back.</p>`
    el.log.scrollTop = el.log.scrollHeight
  }

  // ---- script --------------------------------------------------------------

  const ownScript = () => formatScript(store.project.script ?? [])

  function setStatus(text, isError = false) {
    el.status.textContent = text
    el.status.classList.toggle('is-error', isError)
  }

  function render() {
    if (!dirty && document.activeElement !== el.editor) el.editor.value = ownScript()
    el.revert.hidden = !dirty
    if (!dirty) {
      const steps = store.project.script?.length ?? 0
      setStatus(steps ? `${steps} step${steps === 1 ? '' : 's'} · edits made by hand on the timeline are kept in the project, not in the script` : 'empty — this song was not built by a script yet')
    }
  }

  function parseEditor() {
    try {
      return actions.readScript(el.editor.value)
    } catch (err) {
      setStatus(`not run: ${err.message}`, true)
      return null
    }
  }

  function runEditor() {
    const script = parseEditor()
    if (!script) return
    const results = actions.runScript(script.ops, { name: script.name, ask: true })
    if (!results) return // declined at the confirmation
    dirty = false
    say('note', script.ops[0]?.op === 'song_new' ? 'Ran the script: the song was rebuilt from it.' : 'Ran the script on top of the current song.')
    sayResults(results)
    render()
  }

  // ---- assistant -----------------------------------------------------------

  // Under the log: examples to begin with, then what the last answer offers —
  // taking it back, and the next steps or answers the assistant suggested.
  function renderNext() {
    if (!next) {
      el.next.innerHTML = IDEAS.map((idea) => `<button class="con__idea" type="button" data-idea="${esc(idea)}">${esc(idea)}</button>`).join('')
      return
    }
    el.next.innerHTML =
      (next.undoMark !== null ? `<button class="con__idea con__idea--undo" type="button" data-act="undo-answer">↶ undo that change</button>` : '') +
      next.options.map((option) => `<button class="con__idea con__idea--option" type="button" data-option="${esc(option)}">${esc(option)}</button>`).join('')
  }

  function remember(turn) {
    history.push(turn)
    if (history.length > HISTORY_TURNS) history.splice(0, history.length - HISTORY_TURNS)
  }

  function setBusy(on) {
    busy = on
    el.send.hidden = on
    el.cancel.hidden = !on
    el.busy.hidden = !on
    showState()
  }

  function showState() {
    const text = busy ? STATE_TEXT.thinking : (STATE_TEXT[voice.state] ?? '')
    el.state.textContent = text
    el.state.hidden = !text
    el.mic.setAttribute('aria-pressed', voice.mode === 'once')
    el.call.setAttribute('aria-pressed', voice.mode === 'call')
    el.mic.classList.toggle('is-on', voice.mode === 'once')
    el.call.classList.toggle('is-on', voice.mode === 'call')
  }

  const voiceLanguage = () => prefs.lang || (navigator.language?.startsWith('zh') ? 'zh-CN' : navigator.language || 'en-US')

  const voice = createVoice({
    on: {
      state(state) {
        // Turn the music down while someone is talking, in either direction.
        actions.duck(state === 'hearing' || state === 'speaking')
        showState()
      },
      interim: (text) => (el.prompt.value = text),
      final: (text, confidence) => submit(text, { spoken: true, confidence }),
      error(message) {
        say('error', message)
        showState()
      },
      ended(message, mode) {
        if (message) say('note', message)
        else if (mode === 'call') say('note', 'Call ended.')
        showState()
      }
    }
  })

  /**
   * One request, typed or spoken. Plain commands (play, stop, undo…) are done
   * on the spot; everything else goes to the assistant with the conversation.
   */
  async function submit(prompt, { spoken = false, confidence = 1 } = {}) {
    const text = prompt.trim()
    if (!text) return
    const inCall = voice.mode === 'call'
    el.prompt.value = ''

    const command = localCommand(text)
    if (command) {
      say('you', text)
      if (command === 'hangup') {
        if (voice.mode) voice.stop()
        else say('note', 'There is no call to end.')
      } else if (actions.command(command)) say('note', COMMAND_TEXT[command])
      return
    }
    // Speech recognition also hears coughs, the music and half-words.
    if (spoken && !worthSending(text, confidence)) return
    if (busy) {
      if (spoken) say('note', `Still working on the last request — “${text}” was not sent.`)
      return
    }
    if (inCall && ++callCount > CALL_REQUESTS) {
      voice.stop()
      return say('note', `The call ended after ${CALL_REQUESTS} requests. Start another when you are ready.`)
    }

    say('you', text)
    next = null
    renderNext()
    cancel = new AbortController()
    setBusy(true)
    voice.hold() // do not listen to the reply or the music as if it were the next request
    let spokenReply = ''
    try {
      const result = await actions.ask(text, { history: history.slice(), signal: cancel.signal })
      // Counted: how the request was made and how it ended — never its words.
      track('assistant_request', { input: spoken ? 'voice' : 'typed', outcome: result.error ?? 'ok', changes: result.error ? 0 : result.log.filter((line) => line.ok).length })
      if (result.error) {
        say(result.error === 'cancelled' ? 'note' : 'error', result.message)
        if (result.error === 'access_code') {
          el.code.open = true
          if (!inCall) el.codeInput.focus()
        }
        // A call cannot go on if the assistant cannot answer at all.
        if (inCall && ['access_code', 'not_configured', 'offline'].includes(result.error)) voice.stop()
        return
      }
      if (result.say) say('say', result.say)
      sayResults(result.log)
      if (result.blocked) say('skip', `skipped — ${result.blocked} code clip${result.blocked === 1 ? '' : 's'} used more than plain pattern functions, so ${result.blocked === 1 ? 'it was' : 'they were'} not run`)
      if (!result.log.length && !result.blocked && !result.say) say('note', 'Nothing was changed.')
      remember({ you: text, say: result.say ?? '', did: result.log.filter((line) => line.ok).map((line) => line.text) })
      next = { options: result.options ?? [], undoMark: result.undoMark }
      spokenReply = result.say ?? ''
    } finally {
      cancel = null
      setBusy(false)
      renderNext()
      render()
      if (!spokenReply) voice.resume() // every way out of a request leaves a call listening again
    }
    if (!spokenReply) return
    if (prefs.speak || voice.mode === 'call') await voice.speak(spokenReply)
    voice.resume()
  }

  function undoAnswer() {
    if (!next || next.undoMark === null) return
    if (actions.undoAnswer(next.undoMark)) {
      say('note', 'Took that change back.')
      remember({ you: '(pressed undo)', say: '', did: ['the last change was taken back'] })
    } else {
      say('note', 'Other edits came after that change — use undo (Ctrl/⌘ Z) to step back through them.')
    }
    next = { ...next, undoMark: null }
    renderNext()
    render()
  }

  function toggleVoice(mode) {
    if (voice.mode === mode) return voice.stop()
    callCount = 0
    if (mode === 'call') say('note', 'Call started. Say what you want changed; say “hang up” or press call again to end. Headphones keep the music out of the microphone.')
    voice.start(mode, voiceLanguage())
    showState()
  }

  // ---- events --------------------------------------------------------------

  root.addEventListener('click', (e) => {
    const preset = e.target.closest('[data-preset]')
    if (preset) {
      const chosen = PRESETS.find((p) => p.id === preset.dataset.preset)
      const results = actions.runPreset(chosen)
      if (!results) return
      dirty = false
      say('note', `Preset “${chosen.name}”.`)
      sayResults(results)
      remember({ you: `(started the preset “${chosen.name}”)`, say: '', did: ['a new song was written from the preset'] })
      next = null
      renderNext()
      render()
      return
    }
    const option = e.target.closest('[data-option]')
    if (option) return void submit(option.dataset.option)
    const idea = e.target.closest('[data-idea]')
    if (idea) {
      el.prompt.value = idea.dataset.idea
      el.prompt.focus()
      return
    }
    const act = e.target.closest('[data-act]')?.dataset.act
    if (act === 'undo-answer') undoAnswer()
    else if (act === 'mic') toggleVoice('once')
    else if (act === 'call') toggleVoice('call')
    else if (act === 'cancel') cancel?.abort()
    else if (act === 'clear') {
      log.length = 0
      history.length = 0
      next = null
      renderLog()
      renderNext()
    } else if (act === 'run') runEditor()
    else if (act === 'revert') {
      dirty = false
      el.editor.value = ownScript()
      render()
    } else if (act === 'import') el.file.click()
    else if (act === 'export') {
      // Export what is in the box if it has been edited, so "edit, export" works.
      const script = dirty ? parseEditor() : { ops: store.project.script ?? [] }
      if (!script) return
      if (!script.ops.length) return setStatus('nothing to export yet — run a preset or ask for a change first', true)
      actions.exportScript(script.ops)
    }
  })

  el.form.addEventListener('submit', (e) => {
    e.preventDefault()
    submit(el.prompt.value)
  })

  const savePrefs = () => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch {
      /* private mode: the choice lasts for this visit */
    }
  }
  el.speak.addEventListener('change', () => {
    prefs.speak = el.speak.checked
    if (!prefs.speak) voice.hush()
    savePrefs()
  })
  el.lang.addEventListener('change', () => {
    prefs.lang = el.lang.value
    savePrefs()
  })

  el.editor.addEventListener('input', () => {
    dirty = true
    el.revert.hidden = false
    setStatus('edited — press ▶ run to hear it')
  })

  el.codeInput.addEventListener('change', () => accessCode.set(el.codeInput.value.trim()))

  el.file.addEventListener('change', async () => {
    const file = el.file.files[0]
    el.file.value = ''
    if (!file) return
    try {
      const script = actions.readScript(await file.text())
      el.editor.value = formatScript(script.ops)
      dirty = true
      el.revert.hidden = false
      setStatus(`loaded “${script.name ?? file.name}” — ${script.ops.length} steps. Read it, then press ▶ run.`)
    } catch (err) {
      setStatus(`could not read that file: ${err.message}`, true)
    }
  })

  // Escape hands the letter keys back to the instrument.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (e.target === el.prompt || e.target === el.editor || e.target === el.codeInput)) e.target.blur()
    // Ctrl/⌘+Enter runs the script, as in the live-code tab.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target === el.editor) {
      e.preventDefault()
      runEditor()
    }
  })

  // Voice is offered only where the browser has it; typing is always there.
  el.speak.checked = prefs.speak && voice.support.speak
  el.lang.value = LANGUAGES.some(([value]) => value === prefs.lang) ? prefs.lang : ''
  el.mic.hidden = el.call.hidden = !voice.support.listen
  el.speak.disabled = !voice.support.speak
  el.voiceNote.textContent = voice.support.listen
    ? 'Talking uses your browser’s speech recognition: most browsers send the audio to their own speech service to turn it into text. Only the text goes to the assistant.'
    : 'Voice input is not available in this browser (Chrome, Edge and Safari have it). Typing works everywhere.'

  renderLog()
  renderNext()
  render()
  return { render, say }
}
