#!/usr/bin/env node
// Commons Wire's proposed sources, from the command line (worker/bot/wire-sources.js; Jason, 2026-12-15: "let's have the
// run identify new sources as part of its task. Then I can approve."). Each run proposes sites that what it read points
// to, with a feed its code found and checked; none is read until it's approved here. Talks to KV through wrangler (in a
// cloud session: CLOUDFLARE_API_TOKEN=proxy-injected).
//
//   node scripts/wire-sources.mjs list                    the proposals waiting, with their evidence
//   node scripts/wire-sources.mjs approve <id> [name]     read it from the next run on (name: how the Wire names it)
//   node scripts/wire-sources.mjs reject <id> [why]       never propose it (or its site) again; also retires an approved one
//   node scripts/wire-sources.mjs approved | rejected     what's been decided
//
// The reviewed list in code (WIRE_SOURCES) is changed only in the repository.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { approvalProblem } from '../worker/bot/wire-sources.js'

const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')
const NS = toml.match(/binding = "KV"\s*\nid = "([0-9a-f]{32})"/)?.[1]
if (!NS) { console.error('No KV namespace in wrangler.toml.'); process.exit(1) }

function kv(args, input) {
  const r = spawnSync('npx', ['wrangler', 'kv', 'key', ...args, '--namespace-id', NS, '--remote'], { encoding: 'utf8', input, env: { ...process.env, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || 'proxy-injected' }, maxBuffer: 16 * 1024 * 1024 })
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || '').split('\n').filter((l) => /error|✘/i.test(l)).join(' ').slice(0, 300) || 'wrangler failed')
  return r.stdout
}
const getJson = (key) => { try { return JSON.parse(kv(['get', key])) } catch { return null } }
const list = (prefix) => {
  let keys = []
  try { keys = JSON.parse(kv(['list', '--prefix', prefix])) } catch {}
  return keys.map((k) => ({ id: k.name.slice(prefix.length), ...(getJson(k.name) || {}) })).filter((x) => x.feed)
}
const ID = /^[0-9a-f]{16}$/

const P = 'wire:source:proposed:', A = 'wire:source:approved:', R = 'wire:source:rejected:'
const [cmd = 'list', id, ...rest] = process.argv.slice(2)
const say = (x) => console.log(x)

if (cmd === 'list') {
  const all = list(P).sort((a, b) => Number(b.count || 0) - Number(a.count || 0))
  if (!all.length) say('No proposals waiting.')
  for (const p of all) {
    say(`${p.id}  ${p.name}\n  feed: ${p.feed}\n  ${p.items} items, newest ${String(p.newest).slice(0, 10)}; pointed to ${p.count} time${p.count === 1 ? '' : 's'} over ${p.runs} run${p.runs === 1 ? '' : 's'} (${p.first} to ${p.last})`)
    for (const x of p.pointedBy || []) say(`  from: ${x.source}: ${x.title} (${x.url})`)
    for (const r of p.refs || []) say(`  link: ${r}`)
    for (const t of p.sample || []) say(`  recent: ${t}`)
    say('')
  }
} else if (cmd === 'approve' || cmd === 'reject') {
  if (!ID.test(id || '')) { console.error('Give the source id (16 hex digits), from list.'); process.exit(1) }
  const p = getJson(`${P}${id}`) || getJson(`${A}${id}`)
  if (!p?.feed) { console.error(`No proposal or approved source ${id}.`); process.exit(1) }
  const at = new Date().toISOString()
  if (cmd === 'approve') {
    // the Wire reads https feeds only; anything else is refused here rather than approved and never read
    const problem = approvalProblem(p)
    if (problem) { console.error(`Not approved. ${problem}`); process.exit(1) }
    const name = rest.join(' ').trim() || p.name
    kv(['put', `${A}${id}`, JSON.stringify({ feed: p.feed, home: p.home || '', host: p.host || '', name, approvedAt: at, by: 'scripts/wire-sources.mjs', evidence: { count: p.count, runs: p.runs, pointedBy: p.pointedBy || [] } })])
    say(`Approved ${name} (${p.feed}). The next Commons Wire reads it.`)
  } else {
    kv(['put', `${R}${id}`, JSON.stringify({ feed: p.feed, home: p.home || '', host: p.host || '', name: p.name, why: rest.join(' ').trim().slice(0, 300), rejectedAt: at, by: 'scripts/wire-sources.mjs' })])
    try { kv(['delete', `${A}${id}`]) } catch {}
    say(`Rejected ${p.name} (${p.feed}). It won't be proposed or read again.`)
  }
  try { kv(['delete', `${P}${id}`]) } catch {}
} else if (cmd === 'approved' || cmd === 'rejected') {
  const all = list(cmd === 'approved' ? A : R)
  if (!all.length) say(`None ${cmd}.`)
  for (const x of all) say(`${x.id}  ${x.name}  ${x.feed}  ${String(x.approvedAt || x.rejectedAt || '').slice(0, 10)}${x.why ? `  (${x.why})` : ''}`)
} else {
  console.error('Usage: node scripts/wire-sources.mjs list | approve <id> [name] | reject <id> [why] | approved | rejected')
  process.exit(1)
}
