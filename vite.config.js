import { defineConfig } from 'vite'

// The assistant's endpoint is a Vercel function (api/assist.js). `vite dev`
// does not run those, so this serves the same handler locally.
//   ANTHROPIC_API_KEY=…  the real assistant
//   ASSIST_FAKE=1        a canned stand-in that understands a few words —
//                        enough to try the screen without a key or a bill
function assistDev() {
  return {
    name: 'assist-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/assist', async (req, res) => {
        const { createHandler } = await server.ssrLoadModule('/api/assist.js')
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const request = new Request('http://localhost/api/assist', { method: req.method, headers: req.headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined })
        const client = process.env.ASSIST_FAKE ? fakeClient() : null
        const env = client ? { ...process.env, ASSIST_OPEN: '1' } : process.env
        const response = req.method === 'POST' ? await createHandler({ env, client })(request) : new Response('POST only', { status: 405 })
        res.statusCode = response.status
        response.headers.forEach((value, key) => res.setHeader(key, value))
        res.end(await response.text())
      })
    }
  }
}

function fakeClient() {
  const op = (over) => ({ op: 'song_set', track: '', name: '', instrument: '', style: '', progression: '', key_scale: '', filter_type: '', code: '', parts: [], numbers: [], flags: [], notes: [], ...over })
  const reply = (say, ops, options = []) => ({ stop_reason: 'end_turn', parsed_output: { say, ops, options }, usage: { input_tokens: 0, output_tokens: 0 }, model: 'fake' })
  return {
    beta: {
      messages: {
        async parse({ messages }) {
          const text = messages[0].content
          const state = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('\n\nRequest: ')))
          const ask = text.slice(text.lastIndexOf('Request: ') + 9).toLowerCase()
          const first = state.tracks[0]?.name ?? ''
          const turns = (text.match(/They asked: /g) ?? []).length
          const lastAsked = text.includes('They asked: ') ? text.slice(text.lastIndexOf('They asked: ') + 12).split('\n')[0].toLowerCase() : ''
          if (ask.includes('new song')) return reply('What mood should the new song have? (canned answer)', [], ['sad piano', 'happy pop'])
          if (ask.includes('sad piano')) return reply(`A sad piano song, then. (canned answer, after ${turns} earlier turn${turns === 1 ? '' : 's'})`, [op({ op: 'song_new', name: 'sad piano', key_scale: 'minor', numbers: [{ field: 'bpm', value: 66 }, { field: 'key_root', value: 9 }] }), op({ op: 'arrange', style: 'ballad', parts: ['chords', 'melody'], numbers: [{ field: 'bars', value: 8 }, { field: 'seed', value: 7 }] })], ['slower'])
          if (ask.includes('more') && lastAsked.includes('slower')) return reply('Slower again. (canned answer, remembered the last request)', [op({ numbers: [{ field: 'bpm', value: Math.max(40, state.bpm - 16) }] })], ['more'])
          if (ask.includes('notes')) return reply(`The selected track sends ${state.tracks.reduce((n, t) => n + t.clips.reduce((m, c) => m + (c.note_list?.length ?? 0), 0), 0)} notes. (canned answer)`, [])
          if (ask.includes('slower')) return reply('Slower and a little darker now. (canned answer)', [op({ numbers: [{ field: 'bpm', value: Math.max(40, state.bpm - 16) }] }), op({ op: 'track_fx', track: first, filter_type: 'lowpass', numbers: [{ field: 'filter_freq', value: 1400 }] })], ['more', 'add an echo'])
          if (ask.includes('echo')) return reply('Added an echo. (canned answer)', [op({ op: 'track_fx', track: first, numbers: [{ field: 'delay_mix', value: 0.35 }] })])
          if (ask.includes('code')) return reply('Two code clips. (canned answer)', [op({ op: 'clip_pattern', track: first, code: 'note("c3 e3 g3")', numbers: [{ field: 'at_bar', value: 1 }] }), op({ op: 'clip_pattern', track: first, code: 'fetch("https://example.com")' })])
          if (ask.includes('ghost')) return reply('Tried a track that is not there. (canned answer)', [op({ op: 'track_set', track: 'ghost', flags: [{ field: 'mute', value: true }] })])
          return reply('This is the canned stand-in: it only knows “slower”, “more”, “echo”, “new song”, “notes”, “code” and “ghost”.', [])
        }
      }
    }
  }
}

// Local development and root-based hosts keep the default "/" base path.
// GitHub Pages serves the site from /vibe-remix/, so its build sets VITE_BASE.
export default defineConfig({
  base: process.env.VITE_BASE || '/',
  plugins: [assistDev()],
  // Two pages: the app, and the small recorder a phone opens.
  build: { rollupOptions: { input: { main: 'index.html', rec: 'rec.html' } } }
})
