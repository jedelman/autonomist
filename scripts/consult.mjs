#!/usr/bin/env node
// Asking autonomist a question from the command line (worker/bot/consult.js). The answer is a public record in its run
// journal, shown on /thinking/. Talks to KV through wrangler (in a cloud session: CLOUDFLARE_API_TOKEN=proxy-injected).
//
//   node scripts/consult.mjs request [--note <slug>] [--section <heading>] "<question>"
//   node scripts/consult.mjs fetch [latest | <id>] [--wait]
//
// --note and --section point it to a section of a note on the shared wiki, to read as data. fetch --wait polls until
// an answer newer than the request appears (up to fifteen minutes).
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')
const NS = toml.match(/binding = "KV"\s*\nid = "([0-9a-f]{32})"/)?.[1]
if (!NS) { console.error('No KV namespace in wrangler.toml.'); process.exit(1) }

function kv(args) {
  const r = spawnSync('npx', ['wrangler', 'kv', 'key', ...args, '--namespace-id', NS, '--remote'], { encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || 'proxy-injected' }, maxBuffer: 16 * 1024 * 1024 })
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || '').split('\n').filter((l) => /error|✘/i.test(l)).join(' ').slice(0, 300) || 'wrangler failed')
  return r.stdout
}
const get = (key) => { try { return kv(['get', key]).trim() } catch { return null } }
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))

const args = process.argv.slice(2)
const cmd = args.shift() || 'fetch'
const opt = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v }

if (cmd === 'request') {
  const note = opt('note'), section = opt('section')
  const question = args.join(' ').trim()
  if (!question) { console.error('Give the question.'); process.exit(1) }
  kv(['put', 'consult:request', JSON.stringify({ question, note, section, at: new Date().toISOString(), by: 'scripts/consult.mjs' })])
  console.log('Asked. The next five-minute run answers it; then: node scripts/consult.mjs fetch latest --wait')
} else if (cmd === 'fetch') {
  const wait = args.includes('--wait')
  const before = wait ? get('consult:latest') : null
  let id = args.find((a) => a !== 'latest' && a !== '--wait') || null
  for (let i = 0; !id && i < (wait ? 90 : 1); i++) {
    const latest = get('consult:latest')
    if (latest && (!wait || latest !== before)) id = latest
    else if (wait) { process.stdout.write('.'); await sleep(10_000) }
  }
  if (!id) { console.error('\nNo answer yet.'); process.exit(1) }
  const r = JSON.parse(get(`consult:result:${id}`) || 'null')
  if (!r) { console.error(`No answer ${id}.`); process.exit(1) }
  console.log(`\n${r.at}${r.note ? ` · on ${r.note}${r.section ? ` (${r.section})` : ''}` : ''}\nRecord: ${r.uri}\n\nQ: ${r.question}\n\n${r.answer}`)
}
