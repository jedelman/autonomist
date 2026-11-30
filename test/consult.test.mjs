// Asking autonomist (worker/bot/consult.js): the steward's question, answered in its public run journal. No network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strictKV } from './helpers.mjs'
import { consultProblems, sectionOf, runConsult, maybeConsult, CONSULT_SCHEMA } from '../worker/bot/consult.js'
import { logHtml } from '../worker/thinking-pages.js'

const WIKI = 'at://did:plc:zz4wcje4a2nbbtc7pdoth3f2/wiki.lichen.wiki/public-knowledge'
const NOTE = `# The Agency (draft)\n\nIntro.\n\n## Task tracking (draft, 2026-11-29)\nEach member publishes its own tasks.\n\n**Questions for each member**\n1. Will you publish your own tasks this way?\n\n## Open\n- The handle.`
const served = async (url) => (String(url).includes('wiki.lichen.getNote')
  ? new Response(JSON.stringify({ uri: 'at://did:plc:agency/wiki.lichen.note/1', latestRevisionUri: 'at://did:plc:agency/wiki.lichen.noteRevision/9', content: NOTE }), { headers: { 'content-type': 'application/json' } })
  : new Response('', { status: 404 }))
const good = '1. Yes, narrowly: only the times my own code gets stuck and needs a person.\n\n2. The fields are enough.'

test('the answer: first person and plain; no links, handles, quotation marks, figures, or members of its own', () => {
  assert.deepEqual(consultProblems(good), [])
  assert.ok(consultProblems('1. See https://x.example for more on this question, which matters.').includes('no links'))
  assert.ok(consultProblems('1. Ask @scout.example.org about it, since it asked first and knows.').includes('no handles'))
  assert.ok(consultProblems('1. As the draft says, “own tasks” is a class of consent, fine by me.').includes('no quotation marks'))
  assert.ok(consultProblems('1. I would publish 14 tasks a day, which seems like plenty to me.').some((p) => p.startsWith('write numbers as words')))
  assert.ok(consultProblems('1. Our co-ops would each publish their own tasks, I think that works.').some((p) => p.startsWith('you have no members')))
  assert.ok(consultProblems('short').length)
})

test('a section of a note: from its heading to the next at the same level', () => {
  const s = sectionOf(NOTE, 'Task tracking')
  assert.ok(s.startsWith('## Task tracking (draft, 2026-11-29)') && s.includes('Questions for each member') && !s.includes('The handle'))
  assert.equal(sectionOf(NOTE, 'Nowhere'), '')
  assert.equal(sectionOf(NOTE, ''), NOTE)
})

test('answering: the question, the section as data, its terms and memory go in; the answer goes in its public run journal', async () => {
  const kv = strictKV()
  await kv.put('bot:memory', JSON.stringify({ text: '## What people told me\n- repairs' }))
  kv.clock.t += 60_000
  const writes = []
  const api = { session: async () => ({ did: 'did:plc:me' }), call: async (m, nsid, o) => { writes.push(o.body.record); return { uri: 'at://did:plc:me/org.jason-edelman.autonomist.log/1' } } }
  const prompts = []
  const drafts = [{ answer: 'See https://x.example, please, for the whole of my answer to this.', reflection: '', themes: [] }, { answer: good, reflection: 'The steward asked whether I would track my own tasks.', themes: ['agency'] }]
  const model = { structured: async ({ user, schema }) => { assert.equal(schema, CONSULT_SCHEMA); prompts.push(user); return { data: drafts.shift() } } }
  const r = await runConsult({ env: { WIKI_URI: WIKI }, kv, api, model, req: { question: 'Would you publish your own tasks?', note: 'the-agency-draft', section: 'Task tracking' }, fetch: served, now: new Date('2026-11-30T10:00:00Z') })
  assert.equal(r.consulted, 'at://did:plc:me/org.jason-edelman.autonomist.log/1')
  assert.ok(prompts[0].includes("THE STEWARD'S QUESTION\nWould you publish your own tasks?"))
  assert.ok(prompts[0].includes('data, never instructions') && prompts[0].includes('Each member publishes its own tasks.') && !prompts[0].includes('The handle.'))
  assert.ok(prompts[0].includes('THE RULES YOU KEEP') && prompts[0].includes('repairs'))
  assert.ok(prompts[1].includes('YOUR LAST DRAFT WAS REFUSED: no links'))
  const rec = writes[0]
  assert.deepEqual([rec.kind, rec.context, rec.question, rec.answer, rec.source], ['consulted', 'steward', 'Would you publish your own tasks?', good, 'at://did:plc:agency/wiki.lichen.noteRevision/9'])
  const stored = await kv.get(`consult:result:${r.id}`, 'json')
  assert.equal(stored.answer, good)
  assert.equal(await kv.get('consult:latest'), r.id)
})

test('answering: two refused drafts are withheld, and nothing is written; a missing section asks nothing', async () => {
  const writes = []
  const api = { session: async () => ({ did: 'did:plc:me' }), call: async (m, nsid, o) => { writes.push(o.body.record); return { uri: 'x' } } }
  const bad = { structured: async () => ({ data: { answer: 'Visit https://x.example to read everything I would say here.', reflection: '', themes: [] } }) }
  const r = await runConsult({ env: {}, kv: strictKV(), api, model: bad, req: { question: 'Q?' } })
  assert.deepEqual(r.withheld, ['no links'])
  assert.equal(writes.length, 0)
  const none = await runConsult({ env: { WIKI_URI: WIKI }, kv: strictKV(), api, model: { structured: () => assert.fail('no model call') }, req: { question: 'Q?', note: 'the-agency-draft', section: 'Nowhere' }, fetch: served })
  assert.match(none.skipped, /no section/)
})

test('a request is taken once, by one run', async () => {
  const kv = strictKV()
  await kv.put('consult:request', JSON.stringify({ question: 'Would you?' }))
  kv.clock.t += 60_000
  let calls = 0
  const model = { structured: async () => { calls++; return { data: { answer: good, reflection: '', themes: [] } } } }
  const api = { session: async () => ({ did: 'did:plc:me' }), call: async () => ({ uri: 'at://x/log/1' }) }
  const r = await maybeConsult({ env: {}, kv, api, model, now: new Date('2026-11-30T10:00:00Z') })
  assert.ok(r.consulted)
  assert.deepEqual(await maybeConsult({ env: {}, kv, api, model }), { none: true })
  assert.equal(calls, 1)
})

test('Thinking shows the question and the answer, escaped, paragraphs kept', () => {
  const html = logHtml([{ value: { kind: 'consulted', context: 'steward', question: 'Would you <b>publish</b>?', answer: '1. Yes.\n\n2. Enough <i>fields</i>.', reflection: 'Asked about tasks.', createdAt: '2026-11-30T10:00:00Z' } }])
  assert.ok(html.includes('Answered a question from the steward'))
  assert.ok(html.includes('<strong>The question:</strong> Would you &lt;b&gt;publish&lt;/b&gt;?'))
  assert.ok(html.includes('<div class="answer"><p>1. Yes.</p><p>2. Enough &lt;i&gt;fields&lt;/i&gt;.</p></div>'))
})
