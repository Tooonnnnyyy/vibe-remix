// The browser side of the assistant: send the request and the song's state,
// get back what to say and which operations to run.

const CODE_KEY = 'vibe-remix:assist-code'

export const accessCode = {
  get() {
    try {
      return localStorage.getItem(CODE_KEY) ?? ''
    } catch {
      return ''
    }
  },
  set(value) {
    try {
      value ? localStorage.setItem(CODE_KEY, value) : localStorage.removeItem(CODE_KEY)
    } catch {
      /* private mode: it lasts for this visit only */
    }
  }
}

/**
 * @returns {Promise<{ say, ops, options } | { error, message }>} — never throws; a
 *   failure comes back as { error, message } with words fit to show a person.
 */
export async function askAssistant(prompt, state, { history = [], signal, fetchFn = fetch, endpoint = `${import.meta.env?.BASE_URL ?? '/'}api/assist` } = {}) {
  let response
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, state, history, code: accessCode.get() || undefined }),
      signal
    })
  } catch (err) {
    if (err?.name === 'AbortError') return { error: 'cancelled', message: 'Cancelled.' }
    return { error: 'offline', message: 'Could not reach the assistant. Check your connection.' }
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    /* not JSON: handled below */
  }
  if (response.ok && data && Array.isArray(data.ops)) return data
  if (response.status === 404 || !data) {
    return { error: 'not_configured', message: 'The assistant is not available on this copy of the site.' }
  }
  return { error: data.error ?? 'failed', message: data.message ?? 'The assistant could not answer.' }
}
