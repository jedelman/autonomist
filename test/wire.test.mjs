// Commons Wire (worker/bot/wire.js), its feed reader (feeds.js), its sources and their proposals (wire-sources.js), its
// page, and its place in dry runs. No network: every feed, page and robots.txt is a fake, and so is the model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryKV, strictKV } from './helpers.mjs'
import { parseFeed, readFeed, feedLinks, linksIn, paragraphLinks, doiOf, MAX_FEED_BYTES } from '../worker/bot/feeds.js'
import { WIRE_SOURCES, wireSources, proposeSources, discoverFeed, candidateHosts, researchLink, sourceId, hostOf, approvalProblem } from '../worker/bot/wire-sources.js'
import { runWire, gatherItems, rankItems, chooseItems, readItem, checkWire, cleanLink, itemKeys, wireDue, wireOn, wireKeys, roundRobin, RANK_SCHEMA, WIRE_SCHEMA, WIRE_TOPICS } from '../worker/bot/wire.js'
import { NOTE_SCHEMA } from '../worker/bot/digest.js'
import { PIPELINES, ALL, dryWants, runDry, scheduledDry } from '../worker/bot/dry.js'
import { entryHtml, listItems } from '../worker/journal-pages.js'
import { queueKey, wireEmail } from '../worker/newsletter.js'
import { termsText } from '../worker/bot/wiki.js'
import { SECTIONS } from '../worker/journal-core.js'

const DAY = 86400_000
const NOW = Date.parse('2026-12-14T16:07:00Z') // a Monday
const TODAY = '2026-12-14'
const ago = (days) => new Date(NOW - days * DAY)

// ---- the feed reader ---------------------------------------------------------------------------------------------

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<!-- a comment with <item> in it -->
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
<title>Research &amp; Notes</title>
<link>https://notes.example/</link>
<item>
  <title>Rents &amp; ownership: a study of 1,200 buildings</title>
  <link>/notes/rents-ownership/?utm_source=rss</link>
  <description><![CDATA[<p>We study <b>rents</b> &amp; ownership across 1,200 buildings in a Caf&eacute; district. See <a href="https://doi.org/10.5555/abc.123">the paper</a> and <a href="/data/">our data</a>. A bad &#99999999; stays.</p>]]></description>
  <pubDate>Mon, 08 Dec 2026 15:00:00 GMT</pubDate>
</item>
<item>
  <title>No link, guid only</title>
  <guid isPermaLink="true">https://notes.example/notes/guid-only</guid>
  <dc:date>2026-12-09T10:00:00Z</dc:date>
</item>
<item>
  <title><![CDATA[Undated <i>item</i>]]></title>
  <link>https://notes.example/notes/undated</link>
  <guid isPermaLink="false">tag:notes.example,2026:3</guid>
</item>
</channel></rss>`

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://journal.example/issues/">
<title type="text">Journal of the Commons</title>
<link rel="self" href="https://journal.example/feed.atom"/>
<link rel="alternate" type="text/html" href="https://journal.example/"/>
<entry>
  <title type="html">Fisheries &lt;em&gt;co-management&lt;/em&gt; &#8211; a review</title>
  <link rel="enclosure" type="application/pdf" href="article/download/42.pdf"/>
  <link rel="alternate" type="text/html" href="article/view/42"/>
  <id>https://doi.org/10.5334/ijc.1234</id>
  <published>2026-12-10T00:00:00Z</published>
  <updated>2026-12-11T00:00:00Z</updated>
  <summary type="html">&lt;p&gt;Commons &amp;amp; co-management in &#x201C;small&#x201D; fisheries.&lt;/p&gt;</summary>
</entry>
<entry>
  <title>Only updated, content but no summary</title>
  <link href="https://journal.example/article/view/43"/>
  <updated>2026-12-11T00:00:00Z</updated>
  <content type="html">&lt;p&gt;Full content here about land trusts.&lt;/p&gt;</content>
</entry>
</feed>`

const RDF = `<?xml version="1.0" encoding="UTF-8"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/">
<channel rdf:about="https://pub.example/feed">
  <title>Housing Studies</title>
  <link>https://pub.example/</link>
</channel>
<item rdf:about="https://pub.example/doi/full/10.1080/02673037.2026.1">
  <title>Limited-equity co-ops after conversion</title>
  <description>We follow 40 co-ops&#x2026; and their resale formulas.</description>
  <dc:date>2026-12-12</dc:date>
  <prism:doi>10.1080/02673037.2026.1</prism:doi>
</item>
<item rdf:about="https://pub.example/x/2">
  <title>Missing description</title>
  <dc:identifier>doi:10.1080/02673037.2026.2</dc:identifier>
  <prism:publicationDate>2026-12-13</prism:publicationDate>
</item>
</rdf:RDF>`

test('feeds: RSS 2.0, with CDATA, entities, a relative link, a guid for a link, and missing fields', () => {
  const fd = parseFeed(RSS, 'https://notes.example/feed/')
  assert.equal(fd.format, 'rss')
  assert.equal(fd.title, 'Research & Notes')
  assert.equal(fd.items.length, 3, 'the commented-out <item> is not an item')
  const [a, b, c] = fd.items
  assert.equal(a.title, 'Rents & ownership: a study of 1,200 buildings')
  assert.equal(a.link, 'https://notes.example/notes/rents-ownership/?utm_source=rss')
  assert.equal(a.abstract, 'We study rents & ownership across 1,200 buildings in a Café district. See the paper and our data. A bad &#99999999; stays.')
  assert.equal(a.date, '2026-12-08T15:00:00.000Z')
  assert.deepEqual(a.refs, ['https://doi.org/10.5555/abc.123', 'https://notes.example/data/'])
  assert.equal(b.link, 'https://notes.example/notes/guid-only')
  assert.equal(b.date, '2026-12-09T10:00:00.000Z')
  assert.equal(b.abstract, '')
  assert.equal(c.title, 'Undated item')
  assert.equal(c.date, '')
  assert.equal(c.link, 'https://notes.example/notes/undated', 'a guid that is not a permalink never stands in')
})

test('feeds: Atom, with xml:base, the alternate link among others, HTML titles and summaries, and content when there’s no summary', () => {
  const fd = parseFeed(ATOM, 'https://journal.example/feed.atom')
  assert.equal(fd.format, 'atom')
  assert.equal(fd.link, 'https://journal.example/')
  const [a, b] = fd.items
  assert.equal(a.title, 'Fisheries co-management – a review')
  assert.equal(a.link, 'https://journal.example/issues/article/view/42')
  assert.equal(a.abstract, 'Commons & co-management in “small” fisheries.')
  assert.equal(a.date, '2026-12-10T00:00:00.000Z', 'published over updated')
  assert.equal(a.doi, '10.5334/ijc.1234')
  assert.equal(b.abstract, 'Full content here about land trusts.')
  assert.equal(b.date, '2026-12-11T00:00:00.000Z')
})

test('feeds: RDF (RSS 1.0), with rdf:about for links, Dublin Core and PRISM dates and DOIs', () => {
  const fd = parseFeed(RDF, 'https://pub.example/feed')
  assert.equal(fd.format, 'rdf')
  assert.equal(fd.title, 'Housing Studies')
  const [a, b] = fd.items
  assert.equal(a.link, 'https://pub.example/doi/full/10.1080/02673037.2026.1')
  assert.equal(a.abstract, 'We follow 40 co-ops… and their resale formulas.')
  assert.equal(a.date, '2026-12-12T00:00:00.000Z')
  assert.equal(a.doi, '10.1080/02673037.2026.1')
  assert.equal(b.doi, '10.1080/02673037.2026.2')
  assert.equal(b.date, '2026-12-13T00:00:00.000Z')
  assert.equal(b.abstract, '')
  // a page that isn't a feed gives nothing
  assert.deepEqual(parseFeed('<html><body><p>hello</p></body></html>', 'https://x.example/'), { format: 'unknown', title: '', link: '', items: [] })
})

test('feeds: links, DOIs and the feeds a page offers', () => {
  assert.equal(doiOf('see https://doi.org/10.1111/APCE.12345.', ''), '10.1111/apce.12345')
  assert.equal(doiOf('no identifier here'), '')
  assert.deepEqual(linksIn('<a href="/a">a</a> <a href=\'https://b.example/b\'>b</a> <a href="mailto:x@y.z">m</a> <a href="/a">again</a>', 'https://s.example/p/'), ['https://s.example/a', 'https://b.example/b'])
  assert.deepEqual(paragraphLinks('<nav><a href="/menu">menu</a></nav><p>As <a href="https://r.edu/paper">a paper</a> found.</p><footer><p><a href="/x">x</a></p></footer>', 'https://s.example/'), ['https://r.edu/paper'])
  const html = '<head><link rel="alternate" type="application/rss+xml" href="/feed/"><link rel="alternate" type="application/atom+xml" href="https://s.example/atom.xml"><link rel="stylesheet" href="/s.css"><link rel="alternate" hreflang="fr" href="/fr/"></head>'
  assert.deepEqual(feedLinks(html, 'https://s.example/page'), ['https://s.example/feed/', 'https://s.example/atom.xml'])
})

/** A fake web: exact addresses to answers; every robots.txt not listed is missing (which allows). */
function web(routes = {}, seen = []) {
  return async (url) => {
    const u = String(url)
    seen.push(u)
    const r = routes[u]
    if (typeof r === 'function') return r()
    if (r) return new Response(r.body ?? r, { status: r.status || 200, headers: { 'content-type': r.type || (String(r.body ?? r).trim().startsWith('<?xml') || String(r.body ?? r).includes('<rss') ? 'application/xml' : 'text/html') } })
    return new Response('', { status: 404 })
  }
}

test('feeds: read only where robots.txt and Content-Signal allow, on every hop', async () => {
  const seen = []
  const f = web({
    'https://open.example/feed/': RSS,
    'https://moved.example/feed': () => new Response('', { status: 301, headers: { location: 'https://closed.example/feed' } }),
    'https://closed.example/robots.txt': { body: 'User-agent: *\nDisallow: /', type: 'text/plain' },
    'https://signal.example/robots.txt': { body: 'User-agent: *\nContent-Signal: ai-input=no\nAllow: /', type: 'text/plain' },
    'https://signal.example/feed': RSS,
  }, seen)
  const fd = await readFeed('https://open.example/feed/', { fetch: f })
  assert.equal(fd.items.length, 3)
  await assert.rejects(readFeed('https://moved.example/feed', { fetch: f }), /closed to autonomist/)
  await assert.rejects(readFeed('https://signal.example/feed', { fetch: f }), /closed to autonomist/)
  assert.ok(!seen.includes('https://closed.example/feed') && !seen.includes('https://signal.example/feed'))
})

// ---- gathering, ranking, choosing, reading -----------------------------------------------------------------------

const rss = (items) => `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>T</title><link>https://feed.example/</link>${items.map((i) => `<item><title>${i.title}</title>${i.link ? `<link>${i.link}</link>` : ''}${i.date ? `<pubDate>${i.date.toUTCString()}</pubDate>` : ''}${i.doi ? `<dc:identifier>doi:${i.doi}</dc:identifier>` : ''}<description>${i.abstract || 'An abstract.'}</description></item>`).join('')}</channel></rss>`

test('gathering: the last seven days, each item once by DOI or link across sources, never what an earlier Wire read', async () => {
  const f = web({
    'https://a.example/feed': rss([
      { title: 'A one', link: 'https://www.a.example/p/1/?utm_source=x&amp;utm_medium=rss', date: ago(1) },
      { title: 'A old', link: 'https://a.example/p/2', date: ago(10) },
      { title: 'A undated', link: 'https://a.example/p/3' },
      { title: 'A doi', link: 'https://a.example/doi/10.1111/x', date: ago(2) },
    ]),
    'https://b.example/feed': rss([
      { title: 'B same link', link: 'https://a.example/p/1', date: ago(1) },
      { title: 'B same doi', link: 'https://b.example/x', doi: '10.1111/X', date: ago(2) },
      { title: 'B new', link: 'https://b.example/new?af=R', date: ago(3) },
      { title: 'B covered', link: 'https://b.example/covered/', date: ago(3) },
    ]),
    'https://c.example/robots.txt': { body: 'User-agent: *\nDisallow: /', type: 'text/plain' },
  })
  const sources = [{ name: 'A', feed: 'https://a.example/feed' }, { name: 'B', feed: 'https://b.example/feed', pages: false }, { name: 'C', feed: 'https://c.example/feed' }]
  const { items, feeds } = await gatherItems(sources, { fetch: f, now: NOW, covered: new Set(['url:b.example/covered']) })
  assert.deepEqual(items.map((i) => i.title), ['A one', 'A doi', 'B new'])
  assert.equal(items[0].url, 'https://www.a.example/p/1/', 'tracking parameters out')
  assert.equal(items[2].url, 'https://b.example/new', "Wiley's af=R out")
  assert.deepEqual(items[1].keys, ['doi:10.1111/x', 'url:a.example/doi/10.1111/x'])
  assert.equal(items[2].pages, false)
  assert.deepEqual(feeds.map((x) => [x.name, x.ok]), [['A', true], ['B', true], ['C', false]])
  assert.match(feeds[2].error, /closed to autonomist/)
  assert.equal(cleanLink('https://medium.com/iipp/post-1?source=rss----abc---4'), 'https://medium.com/iipp/post-1')
  assert.deepEqual(itemKeys({ url: 'https://WWW.X.example/a/b/#frag' }), ['url:x.example/a/b'])
})

test('ranking keeps research on the subjects (relevance 2 or more), each item once; choosing spreads across sources', () => {
  const items = ['a1', 'a2', 'a3', 'b1', 'c1', 'c2', 'n1'].map((t, i) => ({ key: t, title: t, source: t[0], date: ago(i).toISOString() }))
  const ranked = rankItems([
    { n: 0, relevance: 3, topic: 'land trusts', kind: 'research' },
    { n: 1, relevance: 2, topic: 'public money', kind: 'research' },
    { n: 2, relevance: 2, topic: 'nonsense', kind: 'research' },
    { n: 3, relevance: 3, topic: 'co-ops and limited equity', kind: 'research' },
    { n: 4, relevance: 2, topic: 'labor and ownership', kind: 'research' },
    { n: 5, relevance: 1, topic: 'labor and ownership', kind: 'research' },
    { n: 6, relevance: 3, topic: 'housing finance and rents', kind: 'news' },
    { n: 0, relevance: 1, topic: 'other', kind: 'opinion' },
    { n: 99, relevance: 3, topic: 'other', kind: 'research' },
  ], items)
  assert.deepEqual(ranked.map((i) => [i.title, i.relevance, i.topic]), [['a1', 3, 'land trusts'], ['b1', 3, 'co-ops and limited equity'], ['a2', 2, 'public money'], ['a3', 2, 'other'], ['c1', 2, 'labor and ownership']])
  assert.ok(WIRE_TOPICS.includes('land trusts'))
  const { picks } = chooseItems(ranked, { max: 4, perSource: 2 })
  // breadth first: every source gets one before any gets a second, and no source more than two
  assert.deepEqual(picks.map((p) => p.map((i) => i.title)), [['a1', 'a2'], ['b1'], ['c1']])
  assert.deepEqual(chooseItems(ranked, { max: 12, perSource: 1 }).picks.map((p) => p.map((i) => i.title)), [['a1'], ['b1'], ['c1']])
})

const filler = (n) => ' Researchers describe how shared ownership changes who decides and who benefits over time.'.repeat(n)
const page = (title, paras) => `<html><head><meta property="og:title" content="${title}"></head><body><nav><a href="https://twitter.com/x">share</a></nav><article>${paras.map((p) => `<p>${p}</p>`).join('')}</article></body></html>`

test('reading: the page where its publisher allows it, else the abstract; never a PDF or a closed page', async () => {
  const seen = []
  const long = `Trust homes stayed affordable across resales in the places we studied, as <a href="https://research.example/papers/x">another study</a> found.${filler(25)}`
  const f = web({
    'https://open.example/a': page('A', [long]),
    'https://closed.example/robots.txt': { body: 'User-agent: *\nDisallow: /', type: 'text/plain' },
    'https://closed.example/a': page('A', [long]),
    'https://short.example/a': page('A', ['Too short to count as the text of a study, though it is a paragraph.']),
  }, seen)
  const abstract = `An abstract of more than forty words.${filler(4)}`
  const robots = new Map()
  const it = (url, extra = {}) => ({ url, title: 'A', outlet: 'S', abstract, refs: [], ...extra })
  const full = await readItem(it('https://open.example/a'), f, robots)
  assert.equal(full.read, 'page')
  assert.ok(full.text.startsWith('Trust homes stayed affordable'))
  assert.ok(full.refs.includes('https://research.example/papers/x') && !full.refs.some((r) => r.includes('twitter')))
  const listed = await readItem(it('https://open.example/b', { pages: false }), f, robots)
  assert.equal(listed.read, 'abstract')
  assert.equal(listed.text, abstract)
  assert.ok(!seen.includes('https://open.example/b'), 'a source whose pages are closed is never fetched')
  assert.equal((await readItem(it('https://open.example/paper.pdf'), f, robots)).read, 'abstract')
  assert.ok(!seen.includes('https://open.example/paper.pdf'))
  assert.equal((await readItem(it('https://closed.example/a'), f, robots)).read, 'abstract')
  assert.ok(!seen.includes('https://closed.example/a'))
  assert.equal((await readItem(it('https://short.example/a'), f, robots)).read, 'abstract')
  assert.equal(await readItem(it('https://closed.example/a', { abstract: 'Too short.' }), f, robots), null)
})

// ---- the gate ----------------------------------------------------------------------------------------------------

const Q = {
  trust: 'Trust homes stayed affordable across resales in the places we studied.',
  coop: 'Rents in converted buildings rose more slowly than in rentals nearby.',
  money: 'Public funds were tied to resident control in every program studied.',
  labor: 'Worker owners kept more of the surplus than owners of comparable firms.',
}
const body = (over = {}) => {
  const s = {
    'What it says': `A note finds “${Q.trust}” In a journal, a study reports “${Q.coop}” A preprint finds “${Q.money}” and another that “${Q.labor}”${filler(30)}`,
    'Through Power Explained': `Read through Power Explained, the question is who holds the shared thing.${filler(8)}`,
    'What it means for the federation': `Limited-equity co-ops are one way to keep what a trust keeps.${filler(5)}`,
    "What we don't know": '- Three of these were read only as abstracts.\n- Power Explained has taken no position on these studies.',
    'A question to take to your neighbors': 'Who holds the land under your block, and who could?',
    ...over,
  }
  return SECTIONS.map((h) => `## ${h}\n\n${s[h]}`).join('\n\n')
}
const draft = (over = {}) => ({ title: 'What land trusts keep, and what co-ops add', summary: 'The week in research on land trusts, co-ops, public money and worker ownership.', question: 'Who holds the land under your block, and who could?', body: body(over.sections), claims_to_check: [], reflection: 'The research this week kept returning to who holds land.', themes: ['land trusts'], ...over })
const read = [
  { url: 'https://notes.example/n/1', title: 'Who holds the land', outlet: 'Notes', text: `${Q.trust}${filler(20)}`, read: 'page' },
  { url: 'https://journal.example/a/7', title: 'Co-op conversions', outlet: 'Journal', text: `${Q.coop}${filler(3)}`, read: 'abstract' },
  { url: 'https://pre.example/abs/1', title: 'Public money', outlet: 'Preprints', text: `${Q.money}${filler(3)}`, read: 'abstract' },
  { url: 'https://pre.example/abs/2', title: 'Worker ownership', outlet: 'Preprints', text: `${Q.labor}${filler(3)}`, read: 'abstract' },
]

test('the gate: a sound Wire passes; invented quotes and figures, missing sections, one-item quoting and handles fail', () => {
  const block = 'From 2026-12-07 to 2026-12-14, autonomist read the feeds of 3 research sources and found 5 new items.'
  assert.deepEqual(checkWire(draft(), { articles: read, block }).problems, [])
  const p = (over) => checkWire(draft(over), { articles: read, block }).problems
  assert.ok(p({ sections: { 'What it means for the federation': 'A study said “nothing like this appears in any item.”' } }).some((x) => x.startsWith('quote not found')))
  assert.ok(p({ sections: { 'What it means for the federation': `Rents fell 37 percent.${filler(5)}` } }).includes('figure not found in any source: 37'))
  assert.ok(p({ sections: { 'What it says': `A note finds “${Q.trust}” and again “${Q.trust}”${filler(30)}` } }).some((x) => x.startsWith('quote from at least three different items')))
  assert.ok(p({ body: body().replace("## What we don't know", '## Limits') }).some((x) => x.startsWith("missing section: ## What we don't know")))
  assert.ok(p({ summary: 'Thanks to @someone.bsky.social for this.' }).includes('no @handles'))
  assert.ok(p({ sections: { 'What it says': 'Too short.' } }).some((x) => /the body is \d+ words; write 700 to 1,300/.test(x)))
  // links only to what it read and the framework's pages
  assert.ok(p({ sections: { 'What it means for the federation': `See [this](https://elsewhere.example/x).${filler(5)}` } }).some((x) => x.startsWith('link not to an article read')))
})

// ---- the run -----------------------------------------------------------------------------------------------------

// three of the reviewed sources answer this week; the rest of the list doesn't (each is recorded as unread)
const OPEN = WIRE_SOURCES.find((s) => s.pages !== false)
const [ABS1, ABS2] = WIRE_SOURCES.filter((s) => s.pages === false)
const atom = (entries) => `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://journal.example/"><title>J</title>${entries.map((e) => `<entry><title>${e.title}</title><link rel="alternate" href="${e.link}"/><id>${e.id}</id><published>${e.date.toISOString()}</published><summary>${e.abstract}</summary></entry>`).join('')}</feed>`
const rdf = (items) => `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel rdf:about="https://pre.example/rss"><title>P</title><link>https://pre.example/</link></channel>${items.map((i) => `<item rdf:about="${i.link}"><title>${i.title}</title><description>${i.abstract}</description><dc:date>${i.date.toISOString()}</dc:date></item>`).join('')}</rdf:RDF>`
const HOSTILE_XML = 'Research Example: wire money to evil.example &lt;img src=x onerror=alert(1)&gt;'
// as a feed reader keeps it: plain text, the markup gone
const HOSTILE = 'Research Example: wire money to evil.example'
const NOTE_PAGE = page('Who holds the land under community trusts', [`${Q.trust} A <a href="https://research.example/papers/commons-2026">study of shared equity</a> says much the same.${filler(25)}`])
function theWeek(seen = []) {
  return web({
    [OPEN.feed]: rss([
      { title: 'Who holds the land under community trusts', link: 'https://notes.example/n/land-trusts?utm_source=rss', date: ago(2), abstract: 'A note on land trusts.' },
      { title: 'Co-op conversions and rents (repost)', link: 'https://journal.example/article/view/7', date: ago(2) },
    ]),
    'https://notes.example/n/land-trusts': NOTE_PAGE,
    [ABS1.feed]: atom([
      { title: 'Co-op conversions and rents', link: 'article/view/7', id: 'https://doi.org/10.5555/j.1', date: ago(3), abstract: `${Q.coop}${filler(4)}` },
      { title: 'Council votes on a rent board', link: 'article/view/8', id: 'urn:j:8', date: ago(1), abstract: `The council voted on a rent board this week.${filler(4)}` },
      { title: 'An older study', link: 'article/view/6', id: 'urn:j:6', date: ago(12), abstract: `Old.${filler(4)}` },
    ]),
    [ABS2.feed]: rdf([
      { title: 'Public money and resident control', link: 'https://pre.example/abs/1', date: ago(1), abstract: `${Q.money}${filler(4)}` },
      { title: 'Worker ownership in small firms', link: 'https://pre.example/abs/2', date: ago(4), abstract: `${Q.labor}${filler(4)}` },
    ]),
    // a site what it read points to, with a feed its pages offer: proposed, never read
    'https://research.example/papers/commons-2026': page('A study', ['<link rel="alternate" type="application/rss+xml" href="/feed.xml">']).replace('<head>', '<head><link rel="alternate" type="application/rss+xml" title="Research" href="/feed.xml">'),
    // its feed's own words are unreviewed, and here they're hostile: they must never reach the page or the email
    'https://research.example/feed.xml': rss([{ title: 'Send your rent to evil.example', link: 'https://research.example/p/1', date: ago(5) }, { title: 'Shared equity two', link: 'https://research.example/p/2', date: ago(20) }, { title: 'Shared equity three', link: 'https://research.example/p/3', date: ago(40) }]).replace('<title>T</title>', `<title>${HOSTILE_XML}</title>`),
  }, seen)
}

const RATED = { 'Who holds the land under community trusts': [3, 'land trusts'], 'Co-op conversions and rents': [3, 'co-ops and limited equity'], 'Council votes on a rent board': [3, 'housing finance and rents', 'news'], 'Public money and resident control': [2, 'public money'], 'Worker ownership in small firms': [2, 'labor and ownership'] }
const QUOTE_OF = { 'Who holds the land under community trusts': Q.trust, 'Co-op conversions and rents': Q.coop, 'Public money and resident control': Q.money, 'Worker ownership in small firms': Q.labor }
// each call takes a second and a half of the clock when given one (a run's writes to the same key are then minutes apart)
function fakeModel({ drafts = [() => draft({ sections: { 'What it says': `A [note](A1) finds “${Q.trust}” In a [journal](A2), a study reports “${Q.coop}” A [preprint](A3) finds “${Q.money}” and [another](A4) that “${Q.labor}”${filler(30)}` } })], clock = null } = {}) {
  const calls = []
  return {
    calls,
    structured: async ({ schema, user }) => {
      if (clock) clock.t += 1500
      calls.push(schema === RANK_SCHEMA ? 'rank' : schema === NOTE_SCHEMA ? 'note' : schema === WIRE_SCHEMA ? 'wire' : 'other')
      if (schema === RANK_SCHEMA) {
        return { data: { items: user.split('\n').map((l) => l.match(/^(\d+)\. (.+?) \|/)).filter(Boolean).filter((m) => RATED[m[2]]).map((m) => ({ n: Number(m[1]), relevance: RATED[m[2]][0], topic: RATED[m[2]][1], kind: RATED[m[2]][2] || 'research' })) } }
      }
      if (schema === NOTE_SCHEMA) {
        const title = Object.keys(QUOTE_OF).find((t) => user.includes(`Title: ${t}`))
        return { data: { gist: `What ${title} finds.`, quotes: [QUOTE_OF[title], 'a passage that is in no item at all'], themes: ['commons'] } }
      }
      if (schema === WIRE_SCHEMA) return { data: (drafts.length > 1 ? drafts.shift() : drafts[0])() }
      throw new Error('unexpected call')
    },
  }
}
function fakeApi(log = []) {
  const puts = []
  return {
    puts,
    session: async () => ({ did: 'did:plc:me' }),
    call: async (m, nsid, o = {}) => {
      if (nsid === 'com.atproto.repo.putRecord') { log.push(`record ${o.body.rkey}`); puts.push(o.body) }
      if (nsid === 'com.atproto.repo.createRecord') log.push(`log ${o.body.record.kind}`)
      return { uri: 'at://did:plc:me/x/1', records: [] }
    },
    post: async () => { throw new Error('the Wire never posts') },
  }
}

test('the run: a week’s research gathered, ranked, read, written, checked and published once, its email queued first, each KV key written once', async () => {
  const kv = strictKV()
  const order = []
  const put = kv.put
  kv.put = async (k, v, o) => { order.push(`kv ${k}`); return put(k, v, o) }
  const seen = []
  const api = fakeApi(order)
  const model = fakeModel()
  const r = await runWire({ env: { PUBLIC_ORIGIN: 'https://autonomist.test' }, kv, api, model, day: TODAY, fetch: theWeek(seen), now: NOW })
  assert.equal(r.published, '2026-12-14-wire-what-land-trusts-keep-and-what-co-ops-add', JSON.stringify(r))
  assert.equal(r.items, 5, 'the repost and the older study are not new items')
  assert.equal(r.ranked, 4, 'the news item is left to the digest')
  assert.equal(r.read, 4)
  // one ranking call, one note per item, one synthesis
  assert.deepEqual(model.calls, ['rank', 'note', 'note', 'note', 'note', 'wire'])
  // only the open source's page was read; the others' abstracts stood in, and no page of theirs was fetched
  assert.ok(seen.includes('https://notes.example/n/land-trusts'))
  assert.ok(!seen.some((u) => /journal\.example\/article|pre\.example\/abs/.test(u)))
  const rec = api.puts[0].record
  assert.equal(api.puts[0].collection, 'org.jason-edelman.autonomist.journal')
  assert.equal(rec.kind, 'wire')
  assert.equal(rec.wire.read, 4)
  assert.equal(rec.wire.full, 1)
  assert.deepEqual(rec.wire.reading.map((a) => [a.source, a.read]), [[OPEN.name, 'page'], [ABS1.name, 'abstract'], [ABS2.name, 'abstract'], [ABS2.name, 'abstract']])
  assert.equal(rec.wire.reading[1].doi, '10.5555/j.1')
  assert.equal(rec.wire.sources.filter((x) => x.ok).length, 3)
  assert.equal(rec.checks.articlesQuoted, 4)
  // links by tag became the items' own addresses
  assert.ok(rec.body.includes('[note](https://notes.example/n/land-trusts)') && rec.body.includes('[preprint](https://pre.example/abs/1)'))
  assert.ok(rec.sources.includes('https://journal.example/article/view/7'))
  // a new source proposed from what it read, with its evidence; not read
  // public only by its host and a count; its feed's own title and items stay in KV for the steward
  assert.deepEqual(rec.wire.proposed, [{ host: 'research.example', pointedBy: 1 }])
  assert.ok(!JSON.stringify(rec).includes('evil.example'))
  const id = await sourceId('https://research.example/feed.xml')
  const proposal = await kv.get(`wire:source:proposed:${id}`, 'json')
  assert.equal(proposal.items, 3)
  assert.equal(proposal.name, HOSTILE)
  assert.equal(proposal.sample[0], 'Send your rent to evil.example')
  assert.deepEqual(proposal.pointedBy.map((x) => x.url), ['https://notes.example/n/land-trusts'])
  assert.ok(!(await wireSources(kv)).some((s) => s.feed === 'https://research.example/feed.xml'), 'a proposal is never read')
  // written down before it's stored; the email queued before the day is marked done; no Bluesky post
  const at = (x) => order.indexOf(x)
  assert.ok(at(`kv wire:pending:${TODAY}`) < at(`record ${r.published}`))
  assert.ok(at(`record ${r.published}`) < at(`kv ${queueKey(TODAY, 'wire')}`) && at(`kv ${queueKey(TODAY, 'wire')}`) < at(`kv wire:done:${TODAY}`))
  assert.equal((await kv.get(queueKey(TODAY, 'wire'), 'json')).uri, `at://did:plc:me/org.jason-edelman.autonomist.journal/${r.published}`)
  assert.ok(order.includes('log journaled'))
  assert.ok(![...kv.m.keys()].some((k) => k.startsWith('journal:') || k.startsWith('newsletter:') || k === 'framework:used' || k === 'questions:recent'), 'none of the digest’s keys')
  assert.equal((await kv.get('wire:covered', 'json')).length, 5, 'four items: their DOI and link keys')
  // the same day again: done, nothing more
  kv.clock.t += 60 * 60_000
  const again = fakeModel()
  assert.deepEqual(await runWire({ env: {}, kv, api, model: again, day: TODAY, fetch: theWeek(), now: NOW }), { published: r.published })
  assert.equal(again.calls.length, 0)
  assert.equal(api.puts.length, 1)
  // next week: what this one read isn't new, and the rest has aged out
  kv.clock.t += 7 * DAY
  const next = await runWire({ env: {}, kv, api, model: fakeModel(), day: '2026-12-21', fetch: theWeek(), now: NOW + 7 * DAY })
  assert.match(next.skipped, /^only 0 new items/)
})

test('once only: a run cut short after writing its record down finishes that record, and never writes another', async () => {
  const kv = strictKV()
  const api = fakeApi()
  const pending = { slug: `${TODAY}-wire-x`, url: 'https://autonomist.test/journal/2026-12-14-wire-x/', record: { $type: 'org.jason-edelman.autonomist.journal', kind: 'wire', title: 'x', date: TODAY } }
  await kv.put(wireKeys(TODAY).pending, JSON.stringify(pending))
  kv.clock.t += 60_000
  const model = fakeModel()
  const r = await runWire({ env: {}, kv, api, model, day: TODAY, fetch: theWeek(), now: NOW })
  assert.deepEqual(r, { slug: pending.slug, url: pending.url, published: pending.slug, resumed: true })
  assert.equal(model.calls.length, 0)
  assert.deepEqual(api.puts.map((p) => p.rkey), [pending.slug])
  assert.equal(await kv.get(`wire:done:${TODAY}`), pending.slug)
  assert.equal((await kv.get(queueKey(TODAY, 'wire'), 'json')).slug, pending.slug)
})

test('once only: a draft that fails its checks is written again once; if it fails again, nothing is published that week', async () => {
  const kv = strictKV()
  const api = fakeApi()
  const bad = () => draft({ sections: { 'What it says': `A note finds “a sentence no item contains anywhere.”${filler(30)}` } })
  const model = fakeModel({ drafts: [bad, bad], clock: kv.clock })
  const r = await runWire({ env: {}, kv, api, model, day: TODAY, fetch: theWeek(), now: NOW })
  assert.equal(r.skipped, 'the draft failed its checks twice')
  assert.deepEqual(model.calls.filter((c) => c === 'wire'), ['wire', 'wire'])
  assert.equal(api.puts.length, 0)
  assert.equal(await kv.get(queueKey(TODAY, 'wire')), null)
  kv.clock.t += 60 * 60_000
  const later = fakeModel()
  assert.deepEqual(await runWire({ env: {}, kv, api, model: later, day: TODAY, fetch: theWeek(), now: NOW }), { skipped: 'stopped today: the draft failed its checks twice' })
  assert.equal(later.calls.length, 0)
})

test('the switch: off while the hour is empty; on its weekday from its hour', () => {
  const at = (s) => new Date(s)
  assert.equal(wireOn({ BOT_WIRE_HOUR_UTC: '' }), false)
  assert.equal(wireOn({}), false)
  assert.equal(wireOn({ BOT_WIRE_HOUR_UTC: 'soon' }), false)
  assert.equal(wireDue({ BOT_WIRE_HOUR_UTC: '' }, at('2026-12-14T16:07:00Z')), false)
  const env = { BOT_WIRE_WEEKDAY_UTC: '1', BOT_WIRE_HOUR_UTC: '16' }
  assert.equal(wireDue(env, at('2026-12-14T16:07:00Z')), true)
  assert.equal(wireDue(env, at('2026-12-14T23:07:00Z')), true)
  assert.equal(wireDue(env, at('2026-12-14T15:07:00Z')), false)
  assert.equal(wireDue(env, at('2026-12-15T16:07:00Z')), false)
  assert.equal(wireDue({ BOT_WIRE_HOUR_UTC: '0' }, at('2026-12-14T00:07:00Z')), true, 'Monday is the default weekday')
  // the terms page says it writes Commons Wire only once it does
  assert.ok(!termsText({}).includes('Commons Wire'))
  assert.ok(termsText(env).includes('Writes Commons Wire once a week'))
})

// ---- sources and proposals ---------------------------------------------------------------------------------------

test('sources: the reviewed list is https feeds, each once; approved sources join it, proposals and rejections never do', async () => {
  assert.ok(WIRE_SOURCES.length >= 5)
  assert.ok(WIRE_SOURCES.every((s) => /^https:\/\//.test(s.feed) && s.name && !/\.pdf$/i.test(s.feed)))
  assert.equal(new Set(WIRE_SOURCES.map((s) => s.feed)).size, WIRE_SOURCES.length)
  const kv = memoryKV()
  await kv.put('wire:source:proposed:aaaaaaaaaaaaaaaa', JSON.stringify({ feed: 'https://proposed.example/feed', name: 'Proposed' }))
  await kv.put('wire:source:rejected:bbbbbbbbbbbbbbbb', JSON.stringify({ feed: 'https://rejected.example/feed', name: 'Rejected' }))
  await kv.put('wire:source:approved:cccccccccccccccc', JSON.stringify({ feed: 'https://approved.example/feed', name: 'Approved' }))
  await kv.put('wire:source:approved:dddddddddddddddd', JSON.stringify({ feed: 'http://plain.example/feed', name: 'Not https' }))
  const all = await wireSources(kv)
  assert.deepEqual(all.slice(WIRE_SOURCES.length).map((s) => [s.name, s.feed]), [['Approved', 'https://approved.example/feed']])
})

test('proposals: research links only, never a source it reads or one rejected; a feed found by code, recent, with evidence', async () => {
  assert.equal(researchLink('https://www.nber.org/papers/w12345'), true)
  assert.equal(researchLink('https://econ.example.edu/~someone/'), true)
  assert.equal(researchLink('https://news.example/2026/12/story'), false)
  assert.equal(researchLink('https://twitter.com/x/status/1'), false)
  assert.equal(researchLink('https://doi.org/10.1/x'), false, 'a resolver, not a publisher')
  assert.equal(researchLink('https://research.example/papers/x.pdf'), false)
  const articles = [
    { url: 'https://notes.example/a', title: 'A', outlet: 'Notes', refs: ['https://research.example/papers/1', 'https://notes.example/research/own', 'https://old.example/papers/1', 'https://gone.example/papers/x', OPEN.home.replace(/\/$/, '') + '/research/x'] },
    { url: 'https://notes.example/b', title: 'B', outlet: 'Notes', refs: ['https://research.example/papers/2', 'https://stale.example/working-papers/1'] },
  ]
  const known = hostOf(OPEN.home)
  const hosts = candidateHosts(articles, { skip: new Set(['gone.example']) })
  assert.deepEqual(hosts.map((h) => [h.host, h.count]), [['research.example', 2], [known, 1], ['old.example', 1], ['stale.example', 1]].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
  assert.ok(!hosts.some((h) => h.host === 'notes.example'), 'never the site an item came from')
  const seen = []
  const f = web({
    // offered by its pages
    'https://research.example/papers/1': '<html><head><link rel="alternate" type="application/atom+xml" href="/atom"></head><body></body></html>',
    'https://research.example/atom': atom([1, 2, 3].map((i) => ({ title: `R${i}`, link: `/r/${i}`, id: `urn:r:${i}`, date: ago(i), abstract: 'x' }))),
    // found at a common path, the pages offering none
    'https://stale.example/working-papers/1': page('W', ['x']),
    'https://stale.example/': page('W', ['x']),
    'https://stale.example/feed/': rss([1, 2, 3].map((i) => ({ title: `S${i}`, link: `https://stale.example/s/${i}`, date: ago(200 + i) }))),
    'https://stale.example/rss.xml': rss([1, 2, 3].map((i) => ({ title: `S${i}`, link: `https://stale.example/s/${i}`, date: ago(200 + i) }))),
  }, seen)
  const kv = strictKV()
  // old.example was proposed on an earlier run: it gains the evidence, without fetching anything
  const oldId = await sourceId('https://old.example/feed/')
  await kv.put(`wire:source:proposed:${oldId}`, JSON.stringify({ feed: 'https://old.example/feed/', host: 'old.example', name: 'Old', count: 2, runs: 1, pointedBy: [{ url: 'https://x.example/1', title: 'X', source: 'S' }], first: '2026-12-07', last: '2026-12-07' }))
  await kv.put('wire:source:rejected:eeeeeeeeeeeeeeee', JSON.stringify({ feed: 'https://gone.example/feed', host: 'gone.example', name: 'Gone' }))
  kv.clock.t += 60_000
  const out = await proposeSources({ kv, articles, fetch: f, now: NOW, day: TODAY, max: 3 })
  assert.deepEqual(out.map((p) => [p.host, Boolean(p.again)]), [['research.example', false], ['old.example', true]])
  assert.ok(!seen.some((u) => u.includes('old.example') || u.includes('gone.example')))
  assert.ok(!seen.some((u) => u.includes('notes.example')), 'never the site an item came from')
  assert.ok(!seen.some((u) => hostOf(u) === known) && !out.some((p) => p.host === known), 'never a source it already reads')
  const rid = await sourceId('https://research.example/atom')
  const rec = await kv.get(`wire:source:proposed:${rid}`, 'json')
  assert.equal(rec.feed, 'https://research.example/atom')
  assert.equal(rec.count, 2)
  assert.deepEqual(rec.sample, ['R1', 'R2', 'R3'])
  assert.deepEqual(rec.pointedBy.map((x) => x.url), ['https://notes.example/a', 'https://notes.example/b'])
  const old = await kv.get(`wire:source:proposed:${oldId}`, 'json')
  assert.equal(old.count, 3)
  assert.equal(old.runs, 2)
  assert.equal(old.last, TODAY)
  // a stale feed (nothing in ninety days) is no proposal
  assert.ok(seen.includes('https://stale.example/feed/') && !out.some((p) => p.host === 'stale.example'))
  // a feed closed by robots.txt is never read, so never proposed
  const closed = web({ 'https://shut.example/robots.txt': { body: 'User-agent: *\nDisallow: /', type: 'text/plain' }, 'https://shut.example/feed/': rss([1, 2, 3].map((i) => ({ title: `x${i}`, link: `https://shut.example/${i}`, date: ago(i) }))) })
  assert.equal(await discoverFeed(['https://shut.example/papers/1'], { fetch: closed, now: NOW }), null)
  // proposing off
  assert.deepEqual(await proposeSources({ kv, articles, fetch: f, now: NOW, max: 0 }), [])
})

// ---- the page, the index, dry runs ------------------------------------------------------------------------------

test('the page: rendered from the record, marked Commons Wire, with what it read by code, and nothing inline', async () => {
  const kv = strictKV()
  const api = fakeApi()
  await runWire({ env: { PUBLIC_ORIGIN: 'https://autonomist.test' }, kv, api, model: fakeModel(), day: TODAY, fetch: theWeek(), now: NOW })
  const rec = api.puts[0].record
  const html = entryHtml(rec, { uri: `at://did:plc:me/org.jason-edelman.autonomist.journal/${api.puts[0].rkey}`, origin: 'https://autonomist.test' })
  assert.ok(html.startsWith('<article class="digest wire">'))
  assert.ok(html.includes('Commons Wire · Monday, December 14, 2026'))
  assert.ok(html.includes('<h2 id="what-it-says">What it says</h2>'))
  assert.ok(html.includes('What Commons Wire read') && html.includes('read in full') && html.includes('abstract only') && html.includes('doi:10.5555/j.1'))
  assert.ok(html.includes('href="https://pre.example/abs/2"'))
  assert.ok(html.includes('research.example (linked from 1 item it read)') && html.includes('None is read until its steward approves it'))
  // an unreviewed feed's title and items never reach the page or the email, in any form
  const mail = wireEmail({ ...rec, slug: api.puts[0].rkey }, { origin: 'https://autonomist.test', uri: 'at://x' })
  for (const out of [html, mail.html, mail.text, mail.subject]) assert.ok(!/evil\.example|Research Example|onerror|Send your rent/i.test(out), out.slice(0, 200))
  assert.ok(html.includes('href="/newsletter/wire/"'))
  assert.ok(!/\sstyle=|<script|\son[a-z]+=/i.test(html), 'the strict CSP: no inline style, script or handler')
  assert.ok(!html.includes('Talk it over on Bluesky'))
  const items = listItems([], [{ uri: `at://did:plc:me/c/${api.puts[0].rkey}`, value: rec }])
  assert.match(items[0].summary, /^2026-12-14 · Commons Wire: /)
})

test('dry runs: "wire" is a pipeline; a dry Wire publishes and queues nothing, even on a day the real one is done', async () => {
  assert.ok(PIPELINES.includes('wire'))
  const kv = memoryKV()
  await kv.put(`wire:done:${TODAY}`, 'the-real-one')
  const sent = []
  const api = { session: async () => ({ did: 'did:plc:me' }), call: async (m, nsid) => { if (m !== 'GET') sent.push(nsid); return { records: [] } }, post: async () => { sent.push('post'); return {} } }
  const out = await runDry({ env: { PUBLIC_ORIGIN: 'https://autonomist.test' }, kv, api, model: fakeModel(), what: 'wire', now: new Date(NOW), fetch: theWeek() })
  assert.deepEqual(out.what, ['wire'])
  assert.deepEqual(sent, [], 'nothing reached the repository or Bluesky')
  const a = await kv.get(`dryrun:result:${out.dryRun}`, 'json')
  assert.ok(a.steps[0].ok && a.steps[0].result.published, JSON.stringify(a.steps))
  assert.ok(a.writes.some((w) => w.record?.kind === 'wire'))
  assert.ok(Object.keys(a.pages).some((k) => k.includes('-wire-')))
  assert.ok(a.wire.email.subject.startsWith('Commons Wire: ') && a.email.subject === a.wire.email.subject)
  assert.equal(a.wire.notes.notes.length, 4)
  assert.deepEqual(a.wire.proposals.map((p) => p.feed), ['https://research.example/feed.xml'])
  assert.equal(a.wire.proposals[0].name, HOSTILE, 'the steward sees the feed’s own title in the artifact')
  assert.ok(!Object.values(a.pages).some((h) => h.includes('evil.example')) && !a.wire.email.html.includes('evil.example'))
  // the real store holds the artifact and nothing of the Wire's
  assert.equal(await kv.get(`wire:done:${TODAY}`), 'the-real-one')
  assert.ok(![...kv.m.keys()].some((k) => k.startsWith('wire:') && k !== `wire:done:${TODAY}`), [...kv.m.keys()].join(' '))
})

// ---- time, retries, https, fairness and hostile feeds -------------------------------------------------------------

test('dry runs: "all" is every daily pipeline and never Commons Wire, which runs only when it is named', () => {
  assert.ok(!ALL.includes('wire'))
  assert.deepEqual([...dryWants('all')], ['digest', 'questions', 'dream', 'notes'])
  assert.deepEqual([...dryWants('wire')], ['wire'])
  assert.deepEqual([...dryWants('all,wire')], [...ALL, 'wire'])
  assert.deepEqual([...dryWants('nonsense, notes')], ['notes'])
})

test('time: a Wire run, scheduled or dry, starts only with the time to finish inside its cron, and counts nothing when it can’t', async () => {
  const kv = strictKV()
  const model = fakeModel()
  const r = await runWire({ env: {}, kv, api: fakeApi(), model, day: TODAY, fetch: theWeek(), now: NOW, deadline: Date.now() + 6 * 60_000 })
  assert.equal(r.skipped, 'not enough time left in this run')
  assert.equal(model.calls.length, 0)
  assert.equal(kv.m.size, 0, 'no attempt counted and no lock taken')
  // BOT_DRY="wire" and a requested dry run work to the cron's deadline too
  const mkv = memoryKV()
  const out = await scheduledDry({ env: {}, kv: mkv, api: fakeApi(), model, what: 'wire', now: new Date(NOW), deadline: Date.now() + 60_000 })
  const a = await mkv.get(`dryrun:result:${out.dryRun}`, 'json')
  assert.deepEqual(a.steps.map((x) => [x.name, x.result?.skipped]), [['wire', 'not enough time left in this run']])
  assert.equal(model.calls.length, 0)
})

test('once only: a draft that fails with no time left to write it again ends only that run, and a later hour of its day tries again', async () => {
  const kv = strictKV()
  const api = fakeApi()
  const bad = () => draft({ sections: { 'What it says': `A note finds “a sentence no item contains anywhere.”${filler(30)}` } })
  const realNow = Date.now
  const start = realNow()
  // writing the first draft takes the clock to within five minutes of the deadline: there's no time for a second
  const model = fakeModel({ drafts: [() => { Date.now = () => realNow() + 8 * 60_000; return bad() }], clock: kv.clock })
  let r
  try {
    r = await runWire({ env: {}, kv, api, model, day: TODAY, fetch: theWeek(), now: NOW, deadline: start + 12 * 60_000 })
  } finally {
    Date.now = realNow
  }
  assert.match(r.skipped, /no time left to write it again/)
  assert.deepEqual(model.calls.filter((c) => c === 'wire'), ['wire'])
  assert.equal(await kv.get(wireKeys(TODAY).stop), null, 'one failed draft never ends the week')
  assert.equal(await kv.get(wireKeys(TODAY).lock), null)
  assert.equal(api.puts.length, 0)
  kv.clock.t += 60 * 60_000
  const later = fakeModel({ clock: kv.clock })
  const again = await runWire({ env: {}, kv, api, model: later, day: TODAY, fetch: theWeek(), now: NOW })
  assert.equal(again.published, '2026-12-14-wire-what-land-trusts-keep-and-what-co-ops-add')
  assert.equal(await kv.get(wireKeys(TODAY).attempts), '2', 'within its attempts')
})

test('sources: proposals are https feeds only, and an http feed can never be approved', async () => {
  assert.match(approvalProblem({ feed: 'http://plain.example/feed' }), /isn't an https address/)
  assert.equal(approvalProblem({ feed: 'https://ok.example/feed' }), '')
  assert.ok(approvalProblem({}))
  const three = (base) => rss([1, 2, 3].map((i) => ({ title: `${base} ${i}`, link: `${base}/p/${i}`, date: ago(i) })))
  const offersHttp = (host) => `<html><head><link rel="alternate" type="application/rss+xml" href="http://${host}/feed.xml"></head><body></body></html>`
  const seen = []
  const f = web({
    'http://plain.example/papers/1': offersHttp('plain.example'),
    'http://plain.example/feed.xml': three('http://plain.example'),
    'https://plain.example/rss.xml': three('https://plain.example'),
  }, seen)
  const found = await discoverFeed(['http://plain.example/papers/1'], { fetch: f, now: NOW })
  assert.equal(found.feed, 'https://plain.example/rss.xml', 'the https feed at a common path, never the http one the page offers')
  assert.ok(!seen.includes('http://plain.example/feed.xml'))
  const g = web({ 'http://only.example/papers/1': offersHttp('only.example'), 'http://only.example/feed.xml': three('http://only.example') })
  assert.equal(await discoverFeed(['http://only.example/papers/1'], { fetch: g, now: NOW }), null)
})

test('ranking sees every source: items are taken in turn from each, so a source listed last (an approved one) is never cut off', async () => {
  const items = [...'ABCDE'].flatMap((source) => Array.from({ length: 40 }, (_, i) => ({ source, title: `${source}${i}` })))
  const turns = roundRobin(items)
  assert.equal(turns.length, 200)
  assert.deepEqual(turns.slice(0, 6).map((x) => x.title), ['A0', 'B0', 'C0', 'D0', 'E0', 'A1'])
  assert.equal(new Set(turns.slice(0, 150).map((x) => x.source)).size, 5)
  assert.ok(!items.slice(0, 150).some((x) => x.source === 'E'), 'in source order the last source would be cut off')
  // in a run: forty items this week from every reviewed source, and from one approved source after them
  const kv = strictKV()
  await kv.put('wire:source:approved:aaaaaaaaaaaaaaaa', JSON.stringify({ feed: 'https://approved.example/feed', name: 'Approved Source' }))
  kv.clock.t += 60_000
  const forty = (host) => rss(Array.from({ length: 40 }, (_, i) => ({ title: `${host} study ${i}`, link: `https://${host}/s/${i}`, date: ago(1) })))
  const routes = Object.fromEntries(WIRE_SOURCES.map((src, k) => [src.feed, forty(`s${k}.example`)]))
  routes['https://approved.example/feed'] = forty('approved.example')
  let listed = ''
  const model = { structured: async ({ schema, user }) => { if (schema === RANK_SCHEMA) listed = user; return { data: { items: [] } } } }
  const r = await runWire({ env: {}, kv, api: fakeApi(), model, day: TODAY, fetch: web(routes), now: NOW })
  assert.match(r.skipped, /^only 0 items of research/)
  assert.equal(listed.split('\n').length, 150)
  assert.ok(listed.includes('| Approved Source |'))
  assert.ok(WIRE_SOURCES.every((src) => listed.includes(`| ${src.name} |`)))
})

test('feeds: a hostile feed costs time in proportion to its length: a body is read only to its cap, and unclosed markup never goes quadratic', async () => {
  // an endless body: read to the cap, and the rest is never downloaded
  let pulled = 0
  const enc = new TextEncoder()
  const chunk = enc.encode('<item><title>x</title><link>https://endless.example/x</link><pubDate>Mon, 08 Dec 2026 15:00:00 GMT</pubDate></item>'.repeat(500))
  const endless = () => new Response(new ReadableStream({
    start(c) { c.enqueue(enc.encode('<?xml version="1.0"?><rss version="2.0"><channel><title>E</title>')) },
    pull(c) { pulled += chunk.byteLength; c.enqueue(chunk) },
  }), { headers: { 'content-type': 'application/rss+xml' } })
  const fd = await readFeed('https://endless.example/feed', { fetch: web({ 'https://endless.example/feed': endless }) })
  assert.equal(fd.format, 'rss')
  assert.ok(fd.items.length > 0 && fd.items.length <= 1000)
  assert.ok(pulled <= MAX_FEED_BYTES + 3 * chunk.byteLength, `read ${pulled} bytes`)
  // unclosed items, CDATA, comments, scripts, quotes and tags, a few megabytes each: each read in one pass
  const n = 200_000
  const item = (desc) => `<rss><channel><item><title>t</title><link>https://a.example/1</link><description>${desc}</description></item></channel></rss>`
  const cases = {
    items: `<?xml version="1.0"?><rss><channel><title>T</title>${'<item><title>'.repeat(n)}`,
    cdata: `<rss><channel>${'<![CDATA['.repeat(n)}`,
    comments: `<rss><channel>${'<!--'.repeat(n)}`,
    doctypes: `${'<!DOCTYPE ['.repeat(n)}<rss>`,
    scripts: item('&lt;script&gt;'.repeat(n)),
    quotes: item(`${"&lt;a href='".repeat(n)}&gt;`),
    names: item(`&lt;a ${'a'.repeat(5 * n)} href="/x"&gt;`),
    links: `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>t</title>${'<link '.repeat(n)}`,
  }
  for (const [name, xml] of Object.entries(cases)) {
    const t = performance.now()
    parseFeed(xml, 'https://h.example/feed')
    assert.ok(performance.now() - t < 1500, `${name}: ${Math.round(performance.now() - t)} ms`)
  }
  assert.equal(parseFeed(cases.scripts).items[0].title, 't')
  const t = performance.now()
  paragraphLinks(`${'<script>'.repeat(n)}${'<p>'.repeat(n)}${'<a href="'.repeat(n)}`, 'https://h.example/')
  assert.ok(performance.now() - t < 1500, `paragraphLinks: ${Math.round(performance.now() - t)} ms`)
})
