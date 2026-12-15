// Commons Wire's sources (wire.js). A reviewed list in code, plus the sources Jason approves from the run's own
// proposals (Jason, 2026-12-15: "Sources are valuable, but let's have the run identify new sources as part of its task.
// Then I can approve.").
//
// Every source was checked on 2026-12-15 as autonomist reads: the feed answers, robots.txt and Content-Signal allow it
// (`node scripts/journal-check.mjs --can <url>`), it parses, and its items carry dates. `pages: false` marks a source
// whose article pages are closed to autonomist: there the feed's abstract is the only text it reads. No PDFs.
//
// Each run proposes new sources, found by code: research publishers and journals that the items it read link to, their
// feeds found on their own pages (link rel="alternate") or at a common path, read under robots.txt and Content-Signal,
// parsed, and with recent items. A proposal is only a proposal (`wire:source:proposed:<id>`, as the agent's case studies
// are `proposal:` keys a person checks): nothing is read from it until a person approves it with
// `node scripts/wire-sources.mjs approve <id>` (`wire:source:approved:<id>`), and a rejected one
// (`wire:source:rejected:<id>`, its site too) is never proposed again.
import { sha256hex } from '../invites.js'
import { fetchReadable, pageText } from '../journal-core.js'
import { readFeed, feedLinks, COMMON_FEED_PATHS } from './feeds.js'

export const WIRE_SOURCES = [
  // commons governance: open access, the best fit found. Its article pages redirect to thecommonsjournal.org, whose
  // robots.txt disallows every agent but a list of named ones, so abstracts only.
  { name: 'International Journal of the Commons', home: 'https://thecommonsjournal.org/', feed: 'https://account.thecommonsjournal.org/index.php/up-j-ijc/gateway/plugin/WebFeedGatewayPlugin/atom', pages: false },
  // cooperative and public economics; every item has a DOI. Article pages answer 403: abstracts only.
  { name: 'Annals of Public and Cooperative Economics', home: 'https://onlinelibrary.wiley.com/journal/14678292', feed: 'https://onlinelibrary.wiley.com/feed/14678292/most-recent', pages: false },
  // open preprints in general economics. The feed carries only its latest announcement (one day's listings), and an
  // /abs page holds no more than the abstract (the paper is a PDF): abstracts only. Most items are off-topic; ranking sorts them.
  { name: 'arXiv General Economics', home: 'https://arxiv.org/list/econ.GN/new', feed: 'https://rss.arxiv.org/rss/econ.GN', pages: false },
  // the Federal Reserve Board's short research notes; pages readable in full
  { name: 'FEDS Notes', home: 'https://www.federalreserve.gov/econres/notes/feds-notes/default.htm', feed: 'https://www.federalreserve.gov/feeds/feds_notes.xml' },
  // the New York Fed's research posts on households, housing and risk; pages readable in full
  { name: 'Liberty Street Economics', home: 'https://libertystreeteconomics.newyorkfed.org/', feed: 'https://libertystreeteconomics.newyorkfed.org/feed/' },
  // housing supply, land use and affordability research (UC Berkeley); its feed also carries events, which ranking drops
  { name: 'Terner Center for Housing Innovation', home: 'https://ternercenter.berkeley.edu/', feed: 'https://ternercenter.berkeley.edu/feed/' },
  // research-based economics columns. Its robots.txt carries "Content-Signal: search=yes,ai-train=no,use=reference",
  // which autonomist's rule allows (it closes on ai-input=no). Column pages answer 403: abstracts only.
  { name: 'VoxEU (CEPR)', home: 'https://cepr.org/voxeu', feed: 'https://cepr.org/rss/vox-content', pages: false },
  // political-economy analysis; pages readable in full
  { name: 'Phenomenal World', home: 'https://phenomenalworld.org/', feed: 'https://phenomenalworld.org/feed/' },
  // economic policy research; pages readable in full
  { name: 'Roosevelt Institute', home: 'https://rooseveltinstitute.org/', feed: 'https://rooseveltinstitute.org/feed/' },
  // mission-oriented and public-value economics (UCL). Medium's pages answer 403, and its robots.txt disallows the
  // feed's own links (their "?source=" parameter): the feed's text only, which carries the post.
  { name: 'UCL Institute for Innovation and Public Purpose', home: 'https://medium.com/iipp-blog', feed: 'https://medium.com/feed/iipp-blog', pages: false },
  // practice research from the community land trust and shared-equity network: not academic, but the closest fit to
  // the limited-equity brief. Pages readable.
  { name: 'Grounded Solutions Network', home: 'https://groundedsolutions.org/', feed: 'https://groundedsolutions.org/feed/' },
]
// Checked and left out (2026-12-15):
// - Housing Policy Debate (tandfonline.com/feed/rss/rhpd20): the feed carries no abstract, only the volume and pages,
//   and article pages answer 403, so there's nothing to read but titles.
// - Journal of Co-operative Organization and Management, Journal of Housing Economics (rss.sciencedirect.com): the
//   feed host's robots.txt disallows every agent.
// - NBER new working papers (nber.org/rss/new.xml): robots.txt didn't answer, which counts as closed.
// - Lincoln Institute of Land Policy: /feed/ serves the home page, and no page offers a feed.
// - Urban Institute (/rss.xml, /feed) and Harvard's Joint Center for Housing Studies (/rss.xml): 404, and no feed offered.
// - Institute for Local Self-Reliance: the feed answers with no items.
// - Shelterforce: its feed address redirects to the home page.
// - Economic Policy Institute, P2P Foundation, cepr.net: stale feeds (newest items 2020 to 2024) or a closed robots.txt
//   (the earlier pass); International Center for Community Land Trusts (cltweb.org): ten items over seven months,
//   practice news. A run may still propose any of these if what it reads points there.
// - OpenAlex (api.openalex.org/works): a search API, not a feed; the Wire reads feeds only.

const PROPOSED = 'wire:source:proposed:'
const APPROVED = 'wire:source:approved:'
const REJECTED = 'wire:source:rejected:'

export const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' } }

/** A feed's id: the first 16 hex digits of its address's SHA-256 (fragment dropped). */
export async function sourceId(feed) {
  let u = String(feed || '').trim()
  try { const x = new URL(u); x.hash = ''; u = x.toString() } catch {}
  return (await sha256hex(u)).slice(0, 16)
}

async function readPrefix(kv, prefix, max = 200) {
  const out = []
  let cursor
  do {
    const page = await kv.list({ prefix, cursor })
    for (const k of page.keys) {
      if (out.length >= max) break
      const v = await kv.get(k.name, 'json').catch(() => null)
      if (v?.feed) out.push({ ...v, id: k.name.slice(prefix.length) })
    }
    cursor = page.list_complete || out.length >= max ? undefined : page.cursor
  } while (cursor)
  return out
}

export const proposedSources = (kv) => readPrefix(kv, PROPOSED)
export const approvedSources = (kv) => readPrefix(kv, APPROVED)
export const rejectedSources = (kv) => readPrefix(kv, REJECTED)

// The Wire reads https feeds only: a proposal is always one, and an approval of anything else is refused.
const HTTPS = /^https:\/\/[^/?#\s]+/i

/** Why a source can't be approved, in plain words, or '' if it can (scripts/wire-sources.mjs asks before approving). */
export function approvalProblem(source) {
  const feed = String(source?.feed || '')
  if (!feed) return 'It has no feed address.'
  if (!HTTPS.test(feed)) return `Its feed (${feed}) isn't an https address, and Commons Wire reads https feeds only.`
  return ''
}

/** What a run reads: the reviewed list, then every source a person approved. Proposals are never read. */
export async function wireSources(kv) {
  const approved = await approvedSources(kv).catch(() => [])
  const feeds = new Set(WIRE_SOURCES.map((s) => s.feed))
  return [...WIRE_SOURCES, ...approved.filter((a) => !approvalProblem(a) && !feeds.has(a.feed)).map((a) => ({ name: String(a.name || hostOf(a.feed)).slice(0, 120), home: a.home || '', feed: a.feed, approved: a.id }))]
}

// Links that point at no publisher of research: social media, search, reference works, identifier hubs and file hosts.
// doi.org is a resolver, not a publisher; the publisher behind a DOI shows up when an item links its own page.
const NOT_PUBLISHERS = /(^|\.)(bsky\.app|bsky\.social|twitter\.com|x\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|youtu\.be|tiktok\.com|threads\.net|mastodon\.social|reddit\.com|wikipedia\.org|wikimedia\.org|google\.com|goo\.gl|bit\.ly|t\.co|doi\.org|dx\.doi\.org|orcid\.org|creativecommons\.org|archive\.org|github\.com|amazon\.com|apple\.com|spotify\.com|substack\.com|eventbrite\.com|zoom\.us|mailchimp\.com|list-manage\.com|jason-edelman\.org)$/i
const RESEARCH_PATH = /\/(doi|articles?|journals?|papers?|working-?papers?|wp|research|publications?|reports?|briefs?|notes?|stud(y|ies)|data|analysis|economics?)(\/|$|-|\.)/i
const RESEARCH_HOST = /\.(edu|ac\.[a-z]{2}|gov|int)$|(^|\.)(nber\.org|ssrn\.com|repec\.org|oecd\.org|imf\.org|worldbank\.org|bis\.org|federalreserve\.gov)$/i

/** Whether a link looks like it leads to research (by its host or path): the run's only test before checking a feed. */
export function researchLink(url) {
  let u
  try { u = new URL(url) } catch { return false }
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  if (!/^https?:$/.test(u.protocol) || NOT_PUBLISHERS.test(host) || /\.pdf($|\?)/i.test(u.pathname)) return false
  return /\b10\.\d{4,9}\//.test(u.pathname) || RESEARCH_PATH.test(u.pathname) || RESEARCH_HOST.test(host)
}

/**
 * The sites the items read point to, by code: for each host, the items that link there (with how many) and a few of
 * the links. Hosts already read, approved or rejected are left out; so are the sources' own sites.
 */
export function candidateHosts(articles, { skip = new Set() } = {}) {
  const hosts = new Map()
  for (const a of articles || []) {
    const own = new Set([hostOf(a.url), hostOf(a.home || '')])
    for (const ref of a.refs || []) {
      const h = hostOf(ref)
      if (!h || own.has(h) || skip.has(h) || !researchLink(ref)) continue
      const e = hosts.get(h) || { host: h, items: new Map(), refs: [] }
      e.items.set(a.url, { title: String(a.title || '').slice(0, 200), url: a.url, source: String(a.outlet || '').slice(0, 120) })
      if (e.refs.length < 3 && !e.refs.includes(ref)) e.refs.push(ref)
      hosts.set(h, e)
    }
  }
  return [...hosts.values()].map((e) => ({ host: e.host, count: e.items.size, pointedBy: [...e.items.values()].slice(0, 5), refs: e.refs })).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host))
}

/**
 * A site's feed, found the way a reader's app finds one: the feeds a page links (rel="alternate"), first the page an
 * item linked and then the home page, then a few common paths. Every page and feed is read under robots.txt and
 * Content-Signal. Accepted only if it parses, has at least three items, and its newest is under `fresh` days old.
 */
export async function discoverFeed(refs, { fetch: f = fetch, cache = new Map(), now = Date.now(), fresh = 90, isKnown = () => false } = {}) {
  const tried = new Set()
  const check = async (feed) => {
    // https only, so whatever it proposes can be approved and read
    if (!HTTPS.test(feed) || tried.has(feed) || tried.size >= 6 || /comments\/feed|\/comments\b/i.test(feed) || isKnown(feed)) return null
    tried.add(feed)
    try {
      const fd = await readFeed(feed, { fetch: f, cache })
      const dates = fd.items.map((i) => Date.parse(i.date)).filter(Number.isFinite)
      const newest = dates.length ? Math.max(...dates) : 0
      if (fd.items.length < 3 || !newest || now - newest > fresh * 86400_000) return null
      return { feed, title: fd.title, items: fd.items.length, newest: new Date(newest).toISOString(), sample: fd.items.slice(0, 3).map((i) => i.title.slice(0, 160)) }
    } catch { return null }
  }
  const offered = async (url) => {
    try {
      const { res, url: at } = await fetchReadable(url, { fetch: f, cache })
      if (!res.ok || !/html/i.test(res.headers.get('content-type') || '')) return []
      return feedLinks(await pageText(res, 600_000), at)
    } catch { return [] }
  }
  // the home page and the common paths are guesses, so they're tried over https whatever the item linked
  let origin
  try { origin = `https://${new URL(refs[0]).host}` } catch { return null }
  for (const page of [refs[0], `${origin}/`]) {
    for (const feed of (await offered(page)).slice(0, 2)) {
      const ok = await check(feed)
      if (ok) return ok
    }
  }
  for (const path of COMMON_FEED_PATHS) {
    const ok = await check(`${origin}${path}`)
    if (ok) return ok
  }
  return null
}

/**
 * This run's proposals: up to `max` sites the items it read point to, each with a feed found and checked by code.
 * A site already proposed gains the new evidence without being fetched again. Returns what was proposed this run.
 * Nothing proposed is ever read until a person approves it.
 */
export async function proposeSources({ kv, articles, sources = WIRE_SOURCES, fetch: f = fetch, cache = new Map(), now = Date.now(), day = new Date(now).toISOString().slice(0, 10), max = 3, deadline = Infinity }) {
  if (max <= 0) return []
  const [approved, rejected, proposed] = await Promise.all([approvedSources(kv), rejectedSources(kv), proposedSources(kv)])
  const known = new Set([...sources, ...approved].flatMap((s) => [hostOf(s.feed), hostOf(s.home || '')]).filter(Boolean))
  const refused = new Set(rejected.flatMap((s) => [hostOf(s.feed), s.host, hostOf(s.home || '')]).filter(Boolean))
  const byHost = new Map(proposed.map((p) => [p.host || hostOf(p.feed), p]))
  const knownIds = new Set([...approved, ...rejected, ...proposed].map((s) => s.id))
  const out = []
  let fetched = 0
  for (const c of candidateHosts(articles, { skip: new Set([...known, ...refused]) })) {
    if (out.length >= max) break
    const was = byHost.get(c.host)
    if (was) {
      // seen before and still waiting for a person: more evidence, no fetching
      const pointedBy = [...new Map([...(was.pointedBy || []), ...c.pointedBy].map((x) => [x.url, x])).values()].slice(-5)
      const next = { ...was, count: Number(was.count || 0) + c.count, runs: Number(was.runs || 1) + 1, pointedBy, last: day }
      delete next.id
      await kv.put(`${PROPOSED}${was.id}`, JSON.stringify(next), { expirationTtl: 180 * 86400 })
      out.push({ id: was.id, ...next, again: true })
      continue
    }
    if (fetched >= max || Date.now() > deadline) continue
    fetched++
    const found = await discoverFeed(c.refs, { fetch: f, cache, now, isKnown: (feed) => known.has(hostOf(feed)) || refused.has(hostOf(feed)) })
    if (!found) continue
    const id = await sourceId(found.feed)
    if (knownIds.has(id)) continue
    const rec = { feed: found.feed, host: c.host, home: `https://${hostOf(found.feed) || c.host}/`, name: found.title || c.host, items: found.items, newest: found.newest, sample: found.sample, count: c.count, runs: 1, pointedBy: c.pointedBy, refs: c.refs, first: day, last: day }
    await kv.put(`${PROPOSED}${id}`, JSON.stringify(rec), { expirationTtl: 180 * 86400 })
    knownIds.add(id)
    out.push({ id, ...rec })
  }
  return out
}
