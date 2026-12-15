// The digest by email (worker/newsletter.js), through Resend. No network: Resend is a fake that records each call.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryKV, strictKV, assets } from './helpers.mjs'
import { digestEmail, wireEmail, styleEmail, plainText, subscribe, confirm, sendNewsletter, previewToSteward, queueKey, newsletterReady, inboxOf, UNSUBSCRIBE } from '../worker/newsletter.js'
import { finishPublish } from '../worker/bot/digest.js'
import { sha256hex } from '../worker/invites.js'
import worker from '../worker/index.js'

const env = (extra = {}) => ({ KV: strictKV(), IP_SALT: 'salt', RESEND_API_KEY: 're_test', RESEND_SEGMENT_ID: 'seg-1', NEWSLETTER_FROM: 'autonomist <digest@example.org>', PUBLIC_ORIGIN: 'https://autonomist.test', ...extra })
const noSleep = async () => {}

/** A fake Resend: answers by method and path, and keeps every call. */
function fakeResend(routes = {}) {
  const calls = []
  const f = async (url, init = {}) => {
    const u = new URL(String(url))
    const call = { method: init.method || 'GET', path: u.pathname, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const key = `${call.method} ${call.path}`
    const route = routes[key] ?? Object.entries(routes).find(([k]) => new RegExp(`^${k}$`).test(key))?.[1]
    const [status, data] = typeof route === 'function' ? route(call) : route || [200, { id: 'x' }]
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  }
  return { f, calls }
}

const RECORD = {
  $type: 'org.jason-edelman.autonomist.journal',
  kind: 'digest',
  title: 'Rents frozen, land sold {{contact.email}}',
  summary: 'What the network read today.',
  question: 'Who owns the land around you?',
  body: '## What the network is reading\n\nIn the last day, 6 accounts shared 4 links.\n\n## The common threads\n\nOne paper heard “Tenants packed the chamber for six hours,” and **another** “The vote came after midnight.” See [the framework](https://power-explained.jason-edelman.org/start-here). {{{RESEND_UNSUBSCRIBE_URL}}} <script>alert(1)</script>\n\n## A question to take to your neighbors\n\nWho owns the land around you?',
  date: '2026-11-25',
  network: { links: 4, accounts: 6, read: 2, closed: 1, stories: [{ label: 'Rent freezes', sharers: 3, articles: [{ url: 'https://a.example/1', title: 'Council freezes rents', outlet: 'a.example' }] }] },
  sources: ['https://a.example/1', 'https://power-explained.jason-edelman.org/start-here'],
  checks: { quotes: 2, figures: 2, articlesQuoted: 2, claims: [{ claim: 'The council froze rents.', verdict: 'confirmed', sources: [{ url: 'https://c.example/x', stance: 'supports', quote: 'froze rents' }] }] },
}

test('the email: the page’s own words, inline styles, a text part, one unsubscribe link, no template tags from content', () => {
  const m = digestEmail({ ...RECORD, slug: '2026-11-25-rents' }, { origin: 'https://autonomist.test', uri: 'at://did:plc:me/org.jason-edelman.autonomist.journal/2026-11-25-rents' })
  assert.ok(m.subject.startsWith('Rents frozen, land sold'))
  assert.ok(!m.subject.includes('{{'))
  for (const part of [m.html, m.text]) {
    // the one real placeholder is Resend's, in the footer; the body's copy and the title's tag are broken up
    assert.equal(part.split(UNSUBSCRIBE).length - 1, 1, part.slice(-400))
    assert.ok(!/\{\{(?!\{RESEND_UNSUBSCRIBE_URL\}\}\})/.test(part.replace(UNSUBSCRIBE, '')))
  }
  assert.ok(!m.html.includes('<script'))
  assert.ok(m.html.includes('&lt;script&gt;'))
  assert.ok(!/\sclass=/.test(m.html), 'classes are replaced by inline styles')
  assert.match(m.html, /<h2 style="[^"]+">The common threads<\/h2>/)
  assert.ok(m.html.includes('href="https://power-explained.jason-edelman.org/start-here"'))
  assert.ok(m.html.includes('What the network shared') && m.html.includes('https://a.example/1'))
  assert.ok(m.html.includes('Checked against other sources') && m.html.includes('The council froze rents.'))
  assert.ok(m.html.includes('https://autonomist.test/journal/2026-11-25-rents/'))
  assert.ok(m.html.includes('public-interest project') && m.html.includes('sells nothing'))
  assert.ok(m.html.includes('What the network read today.'), 'the summary is the preheader')
  assert.ok(m.text.includes('THE COMMON THREADS') && m.text.includes('the framework (https://power-explained.jason-edelman.org/start-here)'))
  assert.ok(m.text.includes('Council freezes rents (a.example): https://a.example/1'))
  assert.ok(m.text.includes('- The council froze rents.: confirmed'))
  assert.ok(!m.text.includes('**'))
})

test('styleEmail keeps attributes, drops classes and ids, and mutes what the page mutes', () => {
  // the broadsheet's inks: links in ink, underlined in vermilion
  assert.equal(styleEmail('<a href="https://x.example" rel="noopener">x</a>'), '<a href="https://x.example" rel="noopener" style="color:#261b16;text-decoration:underline;text-decoration-color:#d73d1f">x</a>')
  assert.match(styleEmail('<p class="muted" id="a">m</p>'), /^<p style="margin:0 0 15px;color:#63554d;font-size:14px">m<\/p>$/)
  assert.match(styleEmail('<p class="q">Who owns it?</p>'), /^<p style="margin:0 0 15px;font-family:Georgia[^"]*font-size:23px[^"]*">Who owns it\?<\/p>$/)
  assert.equal(styleEmail('<strong>b</strong>'), '<strong>b</strong>')
  assert.equal(plainText('## Head\n\n**b** and *i* and [l](https://u.example)'), 'HEAD\n\nb and i and l (https://u.example)')
})

test('sign-up: off without config; the honeypot and a bad address send nothing', async () => {
  const { f, calls } = fakeResend()
  assert.equal((await subscribe({ env: env({ RESEND_API_KEY: '' }), body: { email: 'a@b.org' }, visitor: 'v', fetch: f, sleep: noSleep })).status, 503)
  assert.equal(newsletterReady(env({ NEWSLETTER_FROM: '' })), false)
  const e = env()
  assert.equal((await subscribe({ env: e, body: { email: 'a@b.org', website: 'spam' }, visitor: 'v', fetch: f, sleep: noSleep })).status, 200)
  assert.equal((await subscribe({ env: e, body: { email: 'not an address' }, visitor: 'v', fetch: f, sleep: noSleep })).status, 400)
  assert.equal(calls.length, 0)
  assert.equal([...e.KV.m.keys()].filter((k) => k.startsWith('nl:pending:')).length, 0)
})

test('sign-up: one confirmation, with the token only in the link’s fragment; asking again sends nothing and says the same', async () => {
  const { f, calls } = fakeResend({ 'POST /emails': [200, { id: 'em-1' }] })
  const e = env()
  const r = await subscribe({ env: e, body: { email: ' A@B.org ' }, visitor: 'v', fetch: f, sleep: noSleep })
  assert.equal(r.status, 200)
  assert.equal(calls.length, 1)
  const c = calls[0]
  assert.deepEqual(c.body.to, ['a@b.org'])
  assert.equal(c.body.from, 'autonomist <digest@example.org>')
  assert.equal(c.headers.Authorization, 'Bearer re_test')
  assert.ok(c.headers['User-Agent'])
  assert.ok(c.headers['Idempotency-Key'].startsWith('confirm/'))
  const t = c.body.text.match(/https:\/\/autonomist\.test\/newsletter\/confirm\/#t=([A-Za-z0-9_-]{43})/)[1]
  assert.ok(c.body.html.includes(`#t=${t}`))
  // kept under a hash of the token, never the token
  assert.deepEqual(await e.KV.get(`nl:pending:${await sha256hex(t)}`, 'json').then((x) => x.email), 'a@b.org')
  assert.ok(![...e.KV.m.keys()].some((k) => k.includes(t)))
  const again = await subscribe({ env: e, body: { email: 'a@b.org' }, visitor: 'w', fetch: f, sleep: noSleep })
  assert.deepEqual(again, r)
  assert.equal(calls.length, 1)
})

test('sign-up: one confirmation per inbox, whatever the +tag or Gmail dots', async () => {
  assert.equal(inboxOf('Victim+news@Example.org'), 'victim@example.org')
  assert.equal(inboxOf('v.i.c.t.i.m+1@googlemail.com'), 'victim@gmail.com')
  const { f, calls } = fakeResend({ 'POST /emails': [200, { id: 'em' }] })
  const e = env()
  for (const [n, address] of ['victim+1@gmail.com', 'victim+2@gmail.com', 'vic.tim@gmail.com'].entries()) {
    assert.equal((await subscribe({ env: e, body: { email: address }, visitor: `v${n}`, fetch: f, sleep: noSleep })).status, 200)
  }
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body.to, ['victim+1@gmail.com'], 'the email goes to the address as typed')
  // the mark is keyed with the salt: the plain address's hash isn't in KV
  assert.ok(![...e.KV.m.keys()].some((k) => k.includes('victim')))
})

test('sign-up: limits per visitor and for the whole site; a failed send leaves nothing pending', async () => {
  const { f } = fakeResend({ 'POST /emails': [200, { id: 'em' }] })
  const e = env({ NEWSLETTER_PER_VISITOR_DAILY: '2', NEWSLETTER_CONFIRMS_DAILY: '3' })
  for (const n of [1, 2]) assert.equal((await subscribe({ env: e, body: { email: `p${n}@b.org` }, visitor: 'v', fetch: f, sleep: noSleep })).status, 200)
  assert.equal((await subscribe({ env: e, body: { email: 'p3@b.org' }, visitor: 'v', fetch: f, sleep: noSleep })).status, 429)
  assert.equal((await subscribe({ env: e, body: { email: 'p4@b.org' }, visitor: 'w', fetch: f, sleep: noSleep })).status, 200)
  const capped = await subscribe({ env: e, body: { email: 'p5@b.org' }, visitor: 'x', fetch: f, sleep: noSleep })
  assert.equal(capped.status, 429)
  assert.match(capped.body.error, /paused/)
  const bad = fakeResend({ 'POST /emails': [422, { name: 'validation_error', message: 'domain not verified' }] })
  const e2 = env()
  // the failed send waits out KV's one-write-a-second before forgetting what it marked
  const sleep = async (ms) => { e2.KV.clock.t += ms }
  const out = await subscribe({ env: e2, body: { email: 'z@b.org' }, visitor: 'v', fetch: bad.f, sleep })
  assert.equal(out.status, 502)
  assert.ok(![...e2.KV.m.keys()].some((k) => k.startsWith('nl:pending:') || k.startsWith('nl:asked:')))
  // so the same address can try again, in a later request
  e2.KV.clock.t += 5000
  const good = fakeResend({ 'POST /emails': [200, { id: 'em' }] })
  assert.equal((await subscribe({ env: e2, body: { email: 'z@b.org' }, visitor: 'v', fetch: good.f, sleep })).status, 200)
  assert.equal(good.calls.length, 1)
})

async function pendingToken(e, email = 'a@b.org') {
  const { f, calls } = fakeResend({ 'POST /emails': [200, { id: 'em' }] })
  await subscribe({ env: e, body: { email }, visitor: 'v', fetch: f, sleep: noSleep })
  e.KV.clock.t += 60_000 // the link is opened later, in another request
  return calls[0].body.text.match(/#t=([A-Za-z0-9_-]{43})/)[1]
}

test('confirm: adds the address to the segment once; a bad, used or unknown token adds nothing', async () => {
  const e = env()
  const t = await pendingToken(e)
  // a new address: read first (not found), created subscribed and in the segment, then read back
  let created = false
  const { f, calls } = fakeResend({ 'POST /contacts': () => { created = true; return [201, { object: 'contact', id: 'c-1' }] }, 'GET /contacts/a@b.org': () => (created ? [200, { id: 'c-1', unsubscribed: false }] : [404, { name: 'not_found' }]), 'GET /contacts/c-1/segments': [200, { data: [{ id: 'seg-1' }] }] })
  assert.equal((await confirm({ env: e, body: { token: 'short' }, fetch: f })).status, 400)
  assert.equal((await confirm({ env: e, body: { token: 'A'.repeat(43) }, fetch: f })).status, 400)
  assert.equal(calls.length, 0)
  const ok = await confirm({ env: e, body: { token: t }, fetch: f })
  assert.equal(ok.status, 200)
  assert.deepEqual(calls[1].body, { email: 'a@b.org', unsubscribed: false, segments: [{ id: 'seg-1' }] })
  // read back: subscribed and in the segment, so nothing more to fix
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['GET /contacts/a@b.org', 'POST /contacts', 'GET /contacts/a@b.org', 'GET /contacts/c-1/segments'])
  assert.equal((await confirm({ env: e, body: { token: t }, fetch: f })).status, 400)
  assert.equal(calls.length, 4)
})

/** A fake Resend contact whose segments change as the calls do, so what's read back is what was done. */
function contactResend({ email = 'a@b.org', unsubscribed, segments, failDelete = false, ignoreDelete = false, exists = true }) {
  const segs = new Set(segments)
  let there = exists
  return fakeResend({
    [`GET /contacts/${email}`]: () => (there ? [200, { id: 'c-1', unsubscribed }] : [404, { name: 'not_found' }]),
    'POST /contacts': (c) => { if (there) return [409, { name: 'conflict' }]; there = true; unsubscribed = c.body.unsubscribed; c.body.segments.forEach((x) => segs.add(x.id)); return [201, { id: 'c-1' }] },
    'PATCH /contacts/c-1': (c) => { unsubscribed = c.body.unsubscribed; return [200, { id: 'c-1' }] },
    'GET /contacts/c-1/segments': () => [200, { data: [...segs].map((id) => ({ id })), has_more: false }],
    'POST /contacts/c-1/segments/[^/]+': (c) => { segs.add(decodeURIComponent(c.path.split('/').pop())); return [200, {}] },
    'DELETE /contacts/c-1/segments/[^/]+': (c) => { if (failDelete) return [500, { message: 'down' }]; if (!ignoreDelete) segs.delete(decodeURIComponent(c.path.split('/').pop())); return [200, {}] },
  })
}

test('confirm: an address already a contact (or unsubscribed before) is subscribed again and added to the segment', async () => {
  // unsubscribed before, and in no other list's segment: subscribed again and added
  const e1 = env()
  const t1 = await pendingToken(e1)
  const r1 = contactResend({ unsubscribed: true, segments: [] })
  assert.equal((await confirm({ env: e1, body: { token: t1 }, fetch: r1.f })).status, 200, JSON.stringify(r1.calls))
  assert.deepEqual(r1.calls.map((c) => `${c.method} ${c.path}`), ['GET /contacts/a@b.org', 'GET /contacts/c-1/segments', 'PATCH /contacts/c-1', 'POST /contacts/c-1/segments/seg-1'])
  assert.deepEqual(r1.calls[2].body, { unsubscribed: false })
  // already subscribed and in the segment: nothing to change
  const e2 = env()
  const t2 = await pendingToken(e2)
  const r2 = contactResend({ unsubscribed: false, segments: ['seg-1'] })
  assert.equal((await confirm({ env: e2, body: { token: t2 }, fetch: r2.f })).status, 200)
  assert.deepEqual(r2.calls.map((c) => `${c.method} ${c.path}`), ['GET /contacts/a@b.org', 'GET /contacts/c-1/segments'])
  // created by someone else between reading and creating (a conflict): read again and fixed the same way
  const e4 = env()
  const t4 = await pendingToken(e4)
  let reads = 0
  const race = fakeResend({ 'GET /contacts/a@b.org': () => (reads++ ? [200, { id: 'c-1', unsubscribed: true }] : [404, {}]), 'POST /contacts': [409, { name: 'conflict' }], 'GET /contacts/c-1/segments': [200, { data: [] }], 'PATCH /contacts/c-1': [200, {}], 'POST /contacts/c-1/segments/seg-1': [200, {}] })
  assert.equal((await confirm({ env: e4, body: { token: t4 }, fetch: race.f })).status, 200, JSON.stringify(race.calls))
  assert.deepEqual(race.calls.map((c) => `${c.method} ${c.path}`), ['GET /contacts/a@b.org', 'POST /contacts', 'GET /contacts/a@b.org', 'GET /contacts/c-1/segments', 'PATCH /contacts/c-1', 'POST /contacts/c-1/segments/seg-1'])
  // an address with a +tag goes in the path as written
  const e3 = env()
  const t3 = await pendingToken(e3, 'a+news@b.org')
  const plus = contactResend({ email: 'a+news@b.org', unsubscribed: false, segments: ['seg-1'] })
  assert.equal((await confirm({ env: e3, body: { token: t3 }, fetch: plus.f })).status, 200, JSON.stringify(plus.calls))
  // Resend down: the pending address stays, so the same link works later
  const e5 = env()
  const t5 = await pendingToken(e5)
  const down = fakeResend({ 'GET /contacts/a@b.org': [503, { message: 'unavailable' }] })
  assert.equal((await confirm({ env: e5, body: { token: t5 }, fetch: down.f })).status, 502)
  assert.ok([...e5.KV.m.keys()].some((k) => k.startsWith('nl:pending:')))
})

test('a published digest queues its record for the newsletter, once, with its at:// uri, before the day is marked done', async () => {
  const kv = strictKV()
  const order = []
  const put = kv.put
  kv.put = async (k, v, o) => { order.push(k); return put(k, v, o) }
  const api = { session: async () => ({ did: 'did:plc:me' }), call: async () => ({}) }
  const pending = { slug: '2026-11-25-rents', url: 'https://autonomist.test/journal/2026-11-25-rents/', record: RECORD, announcement: { slug: '2026-11-25-rents' } }
  await finishPublish({ kv, api, day: '2026-11-25', pending })
  const q = await kv.get(queueKey('2026-11-25'), 'json')
  assert.equal(q.slug, '2026-11-25-rents')
  assert.equal(q.uri, 'at://did:plc:me/org.jason-edelman.autonomist.journal/2026-11-25-rents')
  assert.equal(q.record.title, RECORD.title)
  // a run killed after marking the day done would never queue it: so the queue comes first
  assert.ok(order.indexOf(queueKey('2026-11-25')) < order.indexOf('journal:done:2026-11-25'), order.join(' '))
})

async function queued(kv, day = '2026-11-25') {
  // the 2026-11-27 title, whose broadcast name ran past Resend's 70 characters
  await kv.put(queueKey(day), JSON.stringify({ slug: `${day}-rents`, url: 'u', uri: 'at://x', record: { ...RECORD, title: 'Who checks the official account when public systems step back', date: day } }))
}

test('sending: one broadcast per digest, as a draft first, sent only while it is still a draft, each key written once', async () => {
  const now = new Date('2026-11-25T14:07:00Z')
  const none = fakeResend()
  assert.deepEqual(await sendNewsletter({ env: env({ RESEND_SEGMENT_ID: '' }), kv: memoryKV(), now, fetch: none.f }), { skipped: 'not configured' })
  const e = env()
  assert.deepEqual(await sendNewsletter({ env: e, kv: e.KV, now, fetch: none.f }), { none: true })
  assert.equal(none.calls.length, 0)
  // queued by the journal step moments before, in the same run: the clock doesn't move, so every key the send
  // writes must be a new one (strictKV throws on a second write)
  await queued(e.KV)
  const { f, calls } = fakeResend({ 'POST /broadcasts': [201, { object: 'broadcast', id: 'b-1' }], 'GET /broadcasts/b-1': [200, { id: 'b-1', status: 'draft' }], 'POST /broadcasts/b-1/send': [200, { id: 'b-1' }] })
  const r = await sendNewsletter({ env: e, kv: e.KV, now, fetch: f })
  assert.equal(r.sent, 'b-1')
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /broadcasts', 'GET /broadcasts/b-1', 'POST /broadcasts/b-1/send'])
  const b = calls[0].body
  assert.equal(b.segment_id, 'seg-1')
  assert.equal(b.from, 'autonomist <digest@example.org>')
  assert.ok(b.html.includes(UNSUBSCRIBE) && b.text.includes(UNSUBSCRIBE))
  assert.ok(!('send' in b), 'created as a draft')
  // Resend refuses a broadcast name over 70 characters (the 2026-11-27 first send failed on it)
  assert.ok(b.name.length <= 70, b.name)
  assert.equal(await e.KV.get('newsletter:sent:2026-11-25-rents'), 'sent')
  // the queue's delete came too soon after its write (KV's limit) and is left for the next run, which finds it sent
  e.KV.clock.t += 60 * 60_000
  const again = fakeResend()
  assert.deepEqual(await sendNewsletter({ env: e, kv: e.KV, now: new Date('2026-11-25T15:07:00Z'), fetch: again.f }), { already: 'sent', slug: '2026-11-25-rents' })
  assert.equal(again.calls.length, 0)
  assert.equal(await e.KV.get(queueKey('2026-11-25')), null)
})

test('sending: a run cut short after the send never sends again; one try an hour; yesterday’s queue still goes; four tries at most', async () => {
  const now = new Date('2026-11-26T00:07:00Z')
  const e = env()
  await queued(e.KV, '2026-11-25')
  // an earlier run created the draft and asked Resend to send it, then was cut short before marking it sent
  await e.KV.put('newsletter:draft:2026-11-25-rents', 'b-1')
  await e.KV.put('newsletter:try:2026-11-25-rents:2026-11-25T23', '1')
  e.KV.clock.t += 60 * 60_000
  const { f, calls } = fakeResend({ 'GET /broadcasts/b-1': [200, { id: 'b-1', status: 'queued' }] })
  const r = await sendNewsletter({ env: e, kv: e.KV, now, fetch: f })
  assert.equal(r.status, 'queued')
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['GET /broadcasts/b-1'])
  // a failing send: one try an hour (a second run in the same hour does nothing), and none after the fourth
  const e2 = env()
  await queued(e2.KV, '2026-11-26')
  const bad = fakeResend({ 'POST /broadcasts': [422, { name: 'validation_error', message: 'The domain is not verified' }] })
  const at = (h) => new Date(`2026-11-26T${String(h).padStart(2, '0')}:07:00Z`)
  await assert.rejects(sendNewsletter({ env: e2, kv: e2.KV, now: at(13), fetch: bad.f }), /create: Resend 422 validation_error/)
  assert.deepEqual(await sendNewsletter({ env: e2, kv: e2.KV, now: at(13), fetch: bad.f }), { skipped: 'tried this hour', slug: '2026-11-26-rents' })
  for (const h of [14, 15, 16]) await assert.rejects(sendNewsletter({ env: e2, kv: e2.KV, now: at(h), fetch: bad.f }))
  const gave = await sendNewsletter({ env: e2, kv: e2.KV, now: at(17), fetch: bad.f })
  assert.deepEqual(gave, { gaveUp: '2026-11-26-rents', tries: 4 })
  assert.equal(bad.calls.length, 4)
})

test('sending: the newest queued digest goes, and an older one still waiting is dropped, never sent after it', async () => {
  // 2026-11-27: switching the newsletter on found yesterday's digest and today's both queued
  const e = env()
  await queued(e.KV, '2026-11-26')
  await queued(e.KV, '2026-11-27')
  e.KV.clock.t += 60_000
  const { f, calls } = fakeResend({ 'POST /broadcasts': [201, { id: 'b-27' }], 'GET /broadcasts/b-27': [200, { id: 'b-27', status: 'draft' }], 'POST /broadcasts/b-27/send': [200, { id: 'b-27' }] })
  const r = await sendNewsletter({ env: e, kv: e.KV, now: new Date('2026-11-27T20:07:00Z'), fetch: f })
  assert.deepEqual(r, { sent: 'b-27', slug: '2026-11-27-rents', status: 'sent', superseded: ['2026-11-26-rents'] })
  assert.equal(calls[0].body.name.startsWith('Digest 2026-11-27'), true)
  assert.equal(await e.KV.get(queueKey('2026-11-26')), null)
  // the hours after: today's is found sent, and yesterday's never goes
  for (const h of [21, 22, 23]) {
    e.KV.clock.t += 60 * 60_000
    const later = fakeResend()
    const x = await sendNewsletter({ env: e, kv: e.KV, now: new Date(`2026-11-27T${h}:07:00Z`), fetch: later.f })
    assert.ok(x.already || x.none, JSON.stringify(x))
    assert.equal(later.calls.length, 0)
  }
  assert.equal(await e.KV.get('newsletter:sent:2026-11-26-rents'), null)
})

test('a dry run’s email goes to the steward alone, with a plain link where the unsubscribe placeholder was', async () => {
  const mail = digestEmail({ ...RECORD, slug: 's' }, { origin: 'https://autonomist.test' })
  const { f, calls } = fakeResend({ 'POST /emails': [200, { id: 'em' }] })
  const out = await previewToSteward({ env: env(), email: mail, to: 'steward@example.org', id: '2026-11-25T14-00-00-000Z', fetch: f })
  assert.equal(out.status, 200)
  assert.deepEqual(calls[0].body.to, ['steward@example.org'])
  assert.ok(calls[0].body.subject.startsWith('[dry run] '))
  assert.ok(!calls[0].body.html.includes(UNSUBSCRIBE) && calls[0].body.html.includes('https://autonomist.test/newsletter/'))
  assert.equal((await previewToSteward({ env: env(), email: null, to: 's@x.org', id: 'x', fetch: f })).status, 404)
})

test('routes: closed without config, open with it, and POSTs only from the site', async () => {
  const O = 'https://autonomist.test'
  const base = { KV: memoryKV(), ASSETS: assets, IP_SALT: 'salt', PUBLIC_ORIGIN: O }
  const call = (e, path, init) => worker.fetch(new Request(O + path, init), e, { waitUntil() {} })
  assert.deepEqual(await (await call(base, '/api/newsletter')).json(), { open: false })
  const post = (e, body, origin = O) => call(e, '/api/newsletter/subscribe', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await post(base, { email: 'a@b.org' })).status, 503)
  const open = { ...base, RESEND_API_KEY: 'k', RESEND_SEGMENT_ID: 's', NEWSLETTER_FROM: 'a <a@b.org>' }
  assert.deepEqual(await (await call(open, '/api/newsletter')).json(), { open: true })
  assert.equal((await post(open, { email: 'a@b.org' }, 'https://evil.example')).status, 403)
  // the honeypot answers without calling Resend
  assert.equal((await post(open, { email: 'a@b.org', website: 'x' })).status, 200)
})

// ---- Commons Wire's own list (Jason, 2026-12-15: "let's stick to just an email newsletter") -------------------------

const wireEnv = (extra = {}) => env({ WIRE_RESEND_SEGMENT_ID: 'seg-wire', ...extra })

test('Commons Wire: its own list, off until its segment is set; one confirmation per inbox a day for each list', async () => {
  const { f, calls } = fakeResend({ 'POST /emails': [200, { id: 'em' }] })
  assert.equal(newsletterReady(env(), 'wire'), false)
  assert.equal((await subscribe({ env: env(), body: { email: 'a@b.org', list: 'wire' }, visitor: 'v', fetch: f, sleep: noSleep })).status, 503)
  assert.equal((await subscribe({ env: wireEnv(), body: { email: 'a@b.org', list: 'nope' }, visitor: 'v', fetch: f, sleep: noSleep })).status, 400)
  assert.equal(calls.length, 0)
  const e = wireEnv()
  assert.equal((await subscribe({ env: e, body: { email: 'a@b.org', list: 'wire' }, visitor: 'v', fetch: f, sleep: noSleep })).status, 200)
  assert.equal(calls[0].body.subject, 'Confirm: Commons Wire')
  assert.ok(calls[0].body.text.includes('Commons Wire') && calls[0].body.text.includes('/newsletter/confirm/#t='))
  const t = calls[0].body.text.match(/#t=([A-Za-z0-9_-]{43})/)[1]
  assert.equal((await e.KV.get(`nl:pending:${await sha256hex(t)}`, 'json')).list, 'wire')
  // asking again for the Wire sends nothing; asking for the digest the same day is a different list, so it's sent
  await subscribe({ env: e, body: { email: 'a@b.org', list: 'wire' }, visitor: 'w', fetch: f, sleep: noSleep })
  assert.equal(calls.length, 1)
  await subscribe({ env: e, body: { email: 'a@b.org' }, visitor: 'w', fetch: f, sleep: noSleep })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.subject, "Confirm: autonomist's daily digest")
  assert.ok([...e.KV.m.keys()].some((k) => k.startsWith('nl:asked:wire:')))
  // the digest's pending record carries no list (as before Commons Wire)
  const t2 = calls[1].body.text.match(/#t=([A-Za-z0-9_-]{43})/)[1]
  assert.equal((await e.KV.get(`nl:pending:${await sha256hex(t2)}`, 'json')).list, undefined)
})

test('Commons Wire: confirming never undoes an unsubscribe from the digest, and a digest subscriber gets the Wire only by confirming it', async () => {
  // subscribed to the digest: confirming the Wire adds its segment, and changes nothing else
  const e1 = wireEnv()
  const pending = async (e, email = 'a@b.org') => {
    const { f, calls } = fakeResend({ 'POST /emails': [200, { id: 'em' }] })
    await subscribe({ env: e, body: { email, list: 'wire' }, visitor: 'v', fetch: f, sleep: noSleep })
    e.KV.clock.t += 60_000
    return calls[0].body.text.match(/#t=([A-Za-z0-9_-]{43})/)[1]
  }
  const t1 = await pending(e1)
  const r1 = contactResend({ unsubscribed: false, segments: ['seg-1'] })
  const ok = await confirm({ env: e1, body: { token: t1 }, fetch: r1.f })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.list, 'wire')
  assert.match(ok.body.note, /Commons Wire/)
  assert.deepEqual(r1.calls.map((c) => `${c.method} ${c.path}`), ['GET /contacts/a@b.org', 'GET /contacts/c-1/segments', 'POST /contacts/c-1/segments/seg-wire'])
  // unsubscribed (from the digest, the only list it was on): out of the digest's segment first, read back, and only
  // then subscribed again, so the digest stays stopped
  const e2 = wireEnv()
  const t2 = await pending(e2)
  const r2 = contactResend({ unsubscribed: true, segments: ['seg-1'] })
  assert.equal((await confirm({ env: e2, body: { token: t2 }, fetch: r2.f })).status, 200, JSON.stringify(r2.calls))
  assert.deepEqual(r2.calls.map((c) => `${c.method} ${c.path}`), ['GET /contacts/a@b.org', 'GET /contacts/c-1/segments', 'DELETE /contacts/c-1/segments/seg-1', 'GET /contacts/c-1/segments', 'PATCH /contacts/c-1', 'POST /contacts/c-1/segments/seg-wire'])
  // if it can't be taken out of the other list, or the read-back still shows it there, nothing changes (fails closed)
  for (const broken of [{ failDelete: true }, { ignoreDelete: true }]) {
    const e3 = wireEnv()
    const t3 = await pending(e3)
    const r3 = contactResend({ unsubscribed: true, segments: ['seg-1'], ...broken })
    assert.equal((await confirm({ env: e3, body: { token: t3 }, fetch: r3.f })).status, 502)
    assert.ok(!r3.calls.some((c) => c.method === 'PATCH' || (c.method === 'POST' && c.path.includes('/segments/'))), JSON.stringify(r3.calls))
    assert.ok([...e3.KV.m.keys()].some((k) => k.startsWith('nl:pending:')), 'the link still works later')
  }
  // and the same holds the other way: confirming the digest takes an unsubscribed address out of the Wire's segment
  const e4 = wireEnv()
  const t4 = await pendingToken(e4)
  const r4 = contactResend({ unsubscribed: true, segments: ['seg-wire'] })
  assert.equal((await confirm({ env: e4, body: { token: t4 }, fetch: r4.f })).status, 200)
  assert.ok(r4.calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/segments/seg-wire')))
})

const WIRE_RECORD = {
  $type: 'org.jason-edelman.autonomist.journal',
  kind: 'wire',
  title: 'What land trusts keep {{contact.email}}',
  summary: 'The week in research on land trusts and co-ops.',
  question: 'Who holds the land under your block?',
  body: '## What it says\n\nOne study finds “trust homes resold below market,” and [another](https://r.example/2) disagrees. {{{RESEND_UNSUBSCRIBE_URL}}}\n\n## A question to take to your neighbors\n\nWho holds the land under your block?',
  date: '2026-12-14',
  wire: { from: '2026-12-07', to: '2026-12-14', feeds: 9, items: 40, ranked: 14, read: 2, full: 1, unread: 0, reading: [{ url: 'https://r.example/1', title: 'Land trusts and resale', source: 'A Journal', read: 'abstract', date: '2026-12-10', doi: '10.1234/x.1' }, { url: 'https://r.example/2', title: 'Co-op equity', source: 'B Notes', read: 'page' }] },
  sources: ['https://r.example/1', 'https://r.example/2'],
  checks: { quotes: 1, figures: 0, articlesQuoted: 1 },
}

test('Commons Wire: its email is the page’s words, says the unsubscribe stops both lists, and carries no template tags', () => {
  const m = wireEmail({ ...WIRE_RECORD, slug: '2026-12-14-wire-land' }, { origin: 'https://autonomist.test', uri: 'at://did:plc:me/org.jason-edelman.autonomist.journal/2026-12-14-wire-land' })
  assert.ok(m.subject.startsWith('Commons Wire: What land trusts keep'))
  assert.ok(!m.subject.includes('{{'))
  for (const part of [m.html, m.text]) {
    assert.equal(part.split(UNSUBSCRIBE).length - 1, 1)
    assert.ok(!/\{\{(?!\{RESEND_UNSUBSCRIBE_URL\}\}\})/.test(part.replace(UNSUBSCRIBE, '')))
    assert.ok(part.includes('the daily digest and Commons Wire alike'))
    assert.ok(part.includes('/newsletter/wire/'))
  }
  assert.ok(!/\sclass=/.test(m.html))
  assert.ok(m.html.includes('What Commons Wire read') && m.html.includes('href="https://r.example/1"') && m.html.includes('abstract only'))
  assert.ok(m.html.includes('href="https://r.example/2"'))
  assert.ok(m.text.includes('WHAT COMMONS WIRE READ') && m.text.includes('Land trusts and resale (abstract only): https://r.example/1'))
  assert.ok(!m.html.includes('reply under autonomist'), 'no Bluesky post to point to')
})

test('Commons Wire: one broadcast per issue to its own segment, with its own keys; the digest’s send never sees it', async () => {
  const now = new Date('2026-12-14T16:07:00Z')
  const e = wireEnv()
  await e.KV.put(queueKey('2026-12-14', 'wire'), JSON.stringify({ slug: '2026-12-14-wire-land', url: 'u', uri: 'at://x', record: WIRE_RECORD }))
  assert.equal(queueKey('2026-12-14', 'wire'), 'wire:newsletter:queue:2026-12-14')
  const none = fakeResend()
  assert.deepEqual(await sendNewsletter({ env: e, kv: e.KV, now, fetch: none.f }), { none: true })
  assert.deepEqual(await sendNewsletter({ env: env(), kv: e.KV, now, fetch: none.f, list: 'wire' }), { skipped: 'not configured' })
  const { f, calls } = fakeResend({ 'POST /broadcasts': [201, { id: 'w-1' }], 'GET /broadcasts/w-1': [200, { id: 'w-1', status: 'draft' }], 'POST /broadcasts/w-1/send': [200, { id: 'w-1' }] })
  const r = await sendNewsletter({ env: e, kv: e.KV, now, fetch: f, list: 'wire' })
  assert.equal(r.sent, 'w-1')
  assert.equal(calls[0].body.segment_id, 'seg-wire')
  assert.ok(calls[0].body.name.startsWith('Wire 2026-12-14') && calls[0].body.name.length <= 70)
  assert.ok(calls[0].body.subject.startsWith('Commons Wire: '))
  assert.equal(await e.KV.get('wire:newsletter:sent:2026-12-14-wire-land'), 'sent')
  assert.ok(![...e.KV.m.keys()].some((k) => k.startsWith('newsletter:')), 'none of the digest’s keys')
})

test('the digest’s email says its unsubscribe stops Commons Wire too, once the Wire’s list exists', async () => {
  const e = wireEnv()
  await queued(e.KV)
  const { f, calls } = fakeResend({ 'POST /broadcasts': [201, { id: 'b-1' }], 'GET /broadcasts/b-1': [200, { id: 'b-1', status: 'draft' }], 'POST /broadcasts/b-1/send': [200, {}] })
  await sendNewsletter({ env: e, kv: e.KV, now: new Date('2026-11-25T14:07:00Z'), fetch: f })
  assert.ok(calls[0].body.text.includes('the daily digest and Commons Wire alike'))
  assert.ok(!digestEmail({ ...RECORD, slug: 's' }, { origin: 'https://autonomist.test' }).text.includes('Commons Wire'))
})

test('routes: each list says whether it’s open', async () => {
  const O = 'https://autonomist.test'
  const base = { KV: memoryKV(), ASSETS: assets, IP_SALT: 'salt', PUBLIC_ORIGIN: O, RESEND_API_KEY: 'k', RESEND_SEGMENT_ID: 's', NEWSLETTER_FROM: 'a <a@b.org>' }
  const open = async (e, q) => (await worker.fetch(new Request(`${O}/api/newsletter${q}`), e, { waitUntil() {} })).json()
  assert.deepEqual(await open(base, ''), { open: true })
  assert.deepEqual(await open(base, '?list=wire'), { open: false })
  assert.deepEqual(await open({ ...base, WIRE_RESEND_SEGMENT_ID: 'w' }, '?list=wire'), { open: true })
  assert.deepEqual(await open(base, '?list=other'), { open: false })
})
