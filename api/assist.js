// POST /api/assist — the assistant. Takes a request in plain words plus the
// song's state, asks Claude what to change, and returns operations for the
// browser to carry out (it never edits anything itself).
//
// Configuration (Vercel → Project → Settings → Environment Variables):
//   ANTHROPIC_API_KEY    required. Without it this endpoint answers 503.
//   ASSIST_ACCESS_CODE   callers must send the same value. This keeps the key
//                        from being spent by strangers, so the endpoint stays
//                        off until it is set —
//   ASSIST_OPEN          — unless this is "1", which lets anyone who can reach
//                        the site use the assistant at the key owner's cost.
//   ASSIST_MODEL         optional. Defaults to claude-opus-5-5.
//   ASSIST_EFFORT        optional. low (default) | medium | high.

import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import { createHash, timingSafeEqual } from 'node:crypto'
import { FLAG_FIELDS, NUMBER_FIELDS, OP_NAMES, PARTS, SYSTEM_PROMPT, checkRequest, cleanOptions, expandOps, userMessage } from '../src/assist/protocol.js'

export const maxDuration = 60

const Reply = z.object({
  say: z.string(),
  options: z.array(z.string()),
  ops: z.array(
    z.object({
      op: z.enum(OP_NAMES),
      track: z.string(),
      name: z.string(),
      instrument: z.string(),
      style: z.string(),
      progression: z.string(),
      key_scale: z.string(),
      filter_type: z.string(),
      code: z.string(),
      parts: z.array(z.enum(PARTS)),
      numbers: z.array(z.object({ field: z.enum(NUMBER_FIELDS), value: z.number() })),
      flags: z.array(z.object({ field: z.enum(FLAG_FIELDS), value: z.boolean() })),
      notes: z.array(z.object({ beat: z.number(), length: z.number(), note: z.number(), velocity: z.number() }))
    })
  )
})

// Compare without leaking, through timing, how much of a guess was right.
const digest = (value) => createHash('sha256').update(String(value ?? '')).digest()
const sameCode = (a, b) => timingSafeEqual(digest(a), digest(b))

const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/**
 * The handler, with its dependencies passed in so it can be tested without a
 * network or a key: `env` for configuration, `client` for the Anthropic SDK.
 */
export function createHandler({ env = process.env, client = null } = {}) {
  return async function handle(request) {
    const guarded = !!env.ASSIST_ACCESS_CODE || env.ASSIST_OPEN === '1'
    if ((!env.ANTHROPIC_API_KEY && !client) || !guarded) {
      return json({ error: 'not_configured', message: 'The assistant is not switched on for this site yet.' }, 503)
    }
    let body
    try {
      body = await request.json()
    } catch {
      return json({ error: 'bad_request', message: 'The request was not valid JSON.' }, 400)
    }
    if (env.ASSIST_ACCESS_CODE && !sameCode(body?.code, env.ASSIST_ACCESS_CODE)) {
      return json({ error: 'access_code', message: 'An access code is needed to use the assistant.' }, 401)
    }
    const checked = checkRequest(body)
    if (checked.error) return json({ error: 'bad_request', message: checked.error }, 400)

    const anthropic = client ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY })
    try {
      const response = await anthropic.beta.messages.parse({
        model: env.ASSIST_MODEL || 'claude-opus-5-5',
        max_tokens: 8000,
        // If a safety classifier declines the request, let the API retry it on
        // its default fallback model instead of failing outright.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: env.ASSIST_EFFORT || 'low', format: betaZodOutputFormat(Reply) },
        cache_control: { type: 'ephemeral' }, // the long system prompt is identical every time
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userMessage(checked.prompt, checked.state, checked.history) }]
      })
      if (response.stop_reason === 'refusal') {
        return json({ say: 'I can’t help with that request. Try describing the change you want in the music.', ops: [], options: [] })
      }
      if (response.stop_reason === 'max_tokens' || !response.parsed_output) {
        return json({ error: 'incomplete', message: 'The answer was cut short. Try asking for a smaller change.' }, 502)
      }
      return json({
        say: response.parsed_output.say,
        ops: expandOps(response.parsed_output.ops),
        options: cleanOptions(response.parsed_output.options),
        usage: { input: response.usage.input_tokens, output: response.usage.output_tokens, model: response.model }
      })
    } catch (error) {
      // Most specific first: each of these needs a different reaction.
      if (error instanceof Anthropic.AuthenticationError) return json({ error: 'not_configured', message: 'The assistant’s API key was rejected.' }, 503)
      if (error instanceof Anthropic.RateLimitError) return json({ error: 'busy', message: 'The assistant is busy. Try again in a moment.' }, 429)
      if (error instanceof Anthropic.BadRequestError) return json({ error: 'bad_request', message: 'The assistant could not process that request.' }, 400)
      if (error instanceof Anthropic.APIError) return json({ error: 'upstream', message: 'The assistant is not available right now.' }, 502)
      throw error
    }
  }
}

export const POST = createHandler()
