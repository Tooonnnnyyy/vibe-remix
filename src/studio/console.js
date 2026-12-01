// The console: start from a preset script, ask for changes in plain words, and
// read or edit the script that built the song. All three write the same thing —
// a list of operations (see ops.js) — so nothing the assistant or a preset does
// is hidden: it is in the script, and the script can be edited, saved and run.

import { PRESETS } from './presets.js'
import { formatScript } from './ops.js'
import { esc } from './dom.js'

const IDEAS = ['make it slower and warmer', 'give the melody to a flute', 'busier drums', 'add an echo to the melody', 'repeat bars 1–8 once more', 'a new sad piano song']

export function createConsole(root, { store, actions, accessCode }) {
  const log = [] // { kind: 'you' | 'say' | 'ok' | 'skip' | 'note' | 'error', text }
  let dirty = false // the script box holds edits that have not been run
  let busy = false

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
      <h3 id="con-ask-title">Assistant <span class="con__hint">say what you want changed</span></h3>
      <div class="con__log" role="log" aria-live="polite" aria-label="what happened"></div>
      <div class="con__ideas" aria-label="examples">
        ${IDEAS.map((idea) => `<button class="con__idea" type="button" data-idea="${esc(idea)}">${esc(idea)}</button>`).join('')}
      </div>
      <form class="con__form">
        <label class="sr-only" for="con-prompt">what should change</label>
        <input id="con-prompt" class="con__prompt" type="text" maxlength="600" autocomplete="off" placeholder="e.g. make the chorus bigger · 把鼓换成更轻的" />
        <button class="btn-s btn-s--magic" type="submit">ask</button>
      </form>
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
    ask: root.querySelector('.con__form button'),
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

  async function ask(prompt) {
    const text = prompt.trim()
    if (!text || busy) return
    busy = true
    el.ask.disabled = true
    el.ask.textContent = '…'
    say('you', text)
    el.prompt.value = ''
    try {
      const result = await actions.ask(text)
      if (result.error) {
        say('error', result.message)
        if (result.error === 'access_code') {
          el.code.open = true
          el.codeInput.focus()
        }
        return
      }
      if (result.say) say('say', result.say)
      sayResults(result.log)
      if (result.blocked) say('skip', `skipped — ${result.blocked} code clip${result.blocked === 1 ? '' : 's'} used more than plain pattern functions, so ${result.blocked === 1 ? 'it was' : 'they were'} not run`)
      if (!result.log.length && !result.blocked && !result.say) say('note', 'Nothing was changed.')
    } finally {
      busy = false
      el.ask.disabled = false
      el.ask.textContent = 'ask'
      render()
    }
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
      render()
      return
    }
    const idea = e.target.closest('[data-idea]')
    if (idea) {
      el.prompt.value = idea.dataset.idea
      el.prompt.focus()
      return
    }
    const act = e.target.closest('[data-act]')?.dataset.act
    if (act === 'run') runEditor()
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
    ask(el.prompt.value)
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

  renderLog()
  render()
  return { render, say }
}
