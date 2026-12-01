import { describe, expect, it, vi } from 'vitest'
import { createHandler } from '../api/assist.js'
import { SYSTEM_PROMPT, checkRequest, expandOps, userMessage } from '../src/assist/protocol.js'
import { askAssistant } from '../src/assist/client.js'
import { OPS } from '../src/studio/ops.js'

const state = { name: 'demo', bpm: 96, key: 'A minor', tracks: [{ name: 'Drums', instrument: 'drums', clips: [] }] }
const post = (body) => new Request('https://example.test/api/assist', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
const compactOp = (over) => ({ op: 'song_set', track: '', name: '', instrument: '', style: '', progression: '', key_scale: '', filter_type: '', code: '', parts: [], numbers: [], flags: [], notes: [], ...over })

// A stand-in for the SDK client that records what it was asked.
function fakeClient(reply) {
  const parse = vi.fn(async () => (typeof reply === 'function' ? reply() : reply))
  return { beta: { messages: { parse } }, parse }
}
const ok = (parsed) => ({ stop_reason: 'end_turn', parsed_output: parsed, usage: { input_tokens: 2100, output_tokens: 180 }, model: 'claude-opus-5-5' })

describe('the prompt', () => {
  it('names every operation, style and instrument the app has', () => {
    for (const op of Object.keys(OPS)) expect(SYSTEM_PROMPT).toContain(`- ${op}:`)
    for (const word of ['lofi', 'guofeng', 'violin', 'epiano', 'minorPentatonic', '1564']) expect(SYSTEM_PROMPT).toContain(word)
  })

  it('puts the song state and the request in the user turn, not the system prompt', () => {
    const message = userMessage('make it faster', state)
    expect(message).toContain('"bpm":96')
    expect(message).toMatch(/Request: make it faster$/)
    expect(SYSTEM_PROMPT).not.toContain('96')
  })
})

describe('expandOps', () => {
  it('turns the compact reply into flat operations, dropping what is unused', () => {
    const ops = expandOps([
      compactOp({ op: 'song_set', numbers: [{ field: 'bpm', value: 120 }] }),
      compactOp({ op: 'track_fx', track: 'Drums', filter_type: 'lowpass', numbers: [{ field: 'filter_freq', value: 900 }, { field: 'nonsense', value: 1 }] }),
      compactOp({ op: 'track_set', track: 'Drums', flags: [{ field: 'mute', value: true }] }),
      compactOp({ op: 'arrange', style: 'pop', parts: ['melody', 'kazoo'] }),
      compactOp({ op: 'clip_notes', track: 'Lead', notes: [{ beat: 0, length: 1, note: 60, velocity: 0.8 }] }),
      compactOp({ op: 'format_disk' }),
      null
    ])
    expect(ops).toEqual([
      { op: 'song_set', bpm: 120 },
      { op: 'track_fx', track: 'Drums', filter_type: 'lowpass', filter_freq: 900 },
      { op: 'track_set', track: 'Drums', mute: true },
      { op: 'arrange', style: 'pop', parts: ['melody'] },
      { op: 'clip_notes', track: 'Lead', notes: [{ beat: 0, length: 1, note: 60, velocity: 0.8 }] }
    ])
  })
})

describe('checkRequest', () => {
  it('accepts a normal request and rejects empty, oversized or stateless ones', () => {
    expect(checkRequest({ prompt: '  slower  ', state })).toEqual({ prompt: 'slower', state })
    expect(checkRequest({ prompt: '', state }).error).toBeTruthy()
    expect(checkRequest({ prompt: 'x'.repeat(601), state }).error).toMatch(/600/)
    expect(checkRequest({ prompt: 'hi' }).error).toBeTruthy()
    expect(checkRequest({ prompt: 'hi', state: { blob: 'x'.repeat(30000) } }).error).toMatch(/too large/)
  })
})

describe('POST /api/assist', () => {
  it('answers 503 when no key is configured, without calling anything', async () => {
    const res = await createHandler({ env: {} })(post({ prompt: 'faster', state }))
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe('not_configured')
  })

  it('stays off when a key is set but nothing guards it', async () => {
    const client = fakeClient(ok({ say: 'ok', ops: [] }))
    const res = await createHandler({ env: { ANTHROPIC_API_KEY: 'k' }, client })(post({ prompt: 'faster', state }))
    expect(res.status).toBe(503)
    expect(client.parse).not.toHaveBeenCalled()
  })

  it('asks for the access code when one is set, before spending anything', async () => {
    const client = fakeClient(ok({ say: 'ok', ops: [] }))
    const handle = createHandler({ env: { ANTHROPIC_API_KEY: 'k', ASSIST_ACCESS_CODE: 'letmein' }, client })
    expect((await handle(post({ prompt: 'faster', state }))).status).toBe(401)
    expect((await handle(post({ prompt: 'faster', state, code: 'wrong' }))).status).toBe(401)
    expect(client.parse).not.toHaveBeenCalled()
    expect((await handle(post({ prompt: 'faster', state, code: 'letmein' }))).status).toBe(200)
    expect(client.parse).toHaveBeenCalledTimes(1)
  })

  it('rejects bad input without calling the model', async () => {
    const client = fakeClient(ok({ say: 'ok', ops: [] }))
    const handle = createHandler({ env: { ANTHROPIC_API_KEY: 'k', ASSIST_OPEN: '1' }, client })
    expect((await handle(post('not json'))).status).toBe(400)
    expect((await handle(post({ prompt: '', state }))).status).toBe(400)
    expect(client.parse).not.toHaveBeenCalled()
  })

  it('sends the documented request shape and returns flat operations', async () => {
    const client = fakeClient(ok({ say: 'Faster now.', ops: [compactOp({ numbers: [{ field: 'bpm', value: 120 }] })] }))
    const res = await createHandler({ env: { ANTHROPIC_API_KEY: 'k', ASSIST_OPEN: '1' }, client })(post({ prompt: 'faster', state }))
    expect(await res.json()).toEqual({ say: 'Faster now.', ops: [{ op: 'song_set', bpm: 120 }], usage: { input: 2100, output: 180, model: 'claude-opus-5-5' } })

    const sent = client.parse.mock.calls[0][0]
    expect(sent.model).toBe('claude-opus-5-5')
    expect(sent.system).toBe(SYSTEM_PROMPT)
    expect(sent.messages).toEqual([{ role: 'user', content: userMessage('faster', state) }])
    expect(sent.output_config.effort).toBe('low')
    expect(sent.output_config.format).toBeTruthy()
    expect(sent.fallbacks).toBe('default')
    expect(sent.betas).toContain('server-side-fallback-2026-07-01')
    expect(sent).not.toHaveProperty('tool_choice') // forced tool use is rejected by this model
    expect(sent).not.toHaveProperty('temperature')
  })

  it('lets the model and effort be changed from the environment', async () => {
    const client = fakeClient(ok({ say: '', ops: [] }))
    await createHandler({ env: { ANTHROPIC_API_KEY: 'k', ASSIST_OPEN: '1', ASSIST_MODEL: 'claude-haiku-5-5', ASSIST_EFFORT: 'medium' }, client })(post({ prompt: 'faster', state }))
    expect(client.parse.mock.calls[0][0]).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'medium' } })
  })

  it('handles a refusal and a cut-off answer without pretending they worked', async () => {
    const env = { ANTHROPIC_API_KEY: 'k', ASSIST_OPEN: '1' }
    const refused = await createHandler({ env, client: fakeClient({ stop_reason: 'refusal', parsed_output: null, usage: {} }) })(post({ prompt: 'x', state }))
    expect(await refused.json()).toMatchObject({ ops: [] })
    const cut = await createHandler({ env, client: fakeClient({ stop_reason: 'max_tokens', parsed_output: null, usage: {} }) })(post({ prompt: 'x', state }))
    expect(cut.status).toBe(502)
  })
})

describe('askAssistant (browser side)', () => {
  const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body })

  it('returns the operations on success', async () => {
    const result = await askAssistant('faster', state, { fetchFn: reply(200, { say: 'ok', ops: [{ op: 'song_set', bpm: 120 }] }), endpoint: '/api/assist' })
    expect(result.ops).toHaveLength(1)
  })

  it('turns every kind of failure into a message, never an exception', async () => {
    const opts = (fetchFn) => ({ fetchFn, endpoint: '/api/assist' })
    expect(await askAssistant('x', state, opts(reply(503, { error: 'not_configured', message: 'off' })))).toEqual({ error: 'not_configured', message: 'off' })
    expect((await askAssistant('x', state, opts(reply(401, { error: 'access_code', message: 'code' })))).error).toBe('access_code')
    expect((await askAssistant('x', state, opts(async () => ({ ok: false, status: 404, json: async () => { throw new Error('html') } })))).error).toBe('not_configured')
    expect((await askAssistant('x', state, opts(async () => { throw new Error('network') }))).error).toBe('offline')
  })
})
