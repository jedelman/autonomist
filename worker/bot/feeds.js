// Research feeds, for Commons Wire (wire.js; Jason, 2026-12-15: "Commons-wire specifically should get rolled into
// autonomist as an additional publication focused on the academic and economic side"). A small reader for RSS 2.0,
// Atom and RDF (RSS 1.0), with no dependency: regular expressions over the feed's text, with CDATA set aside first so
// nothing inside one is read as markup or decoded twice. Each item keeps its title, link (absolute), abstract or
// description (as plain text), date and DOI, and the links its description carries (for proposing new sources).
// Feeds and pages are fetched only through fetchReadable: robots.txt and Content-Signal on every hop.
import { fetchReadable, decodeEntities, htmlToText } from '../journal-core.js'

export const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/rdf+xml;q=0.9, application/xml;q=0.8, text/xml;q=0.8, */*;q=0.1'
// Liberty Street Economics' feed carries every post in full: about 3 MB (2026-12-15)
const MAX_FEED_BYTES = 6_000_000
const ABSTRACT_CHARS = 4000

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** CDATA set aside (as \u0000n\u0000), comments, processing instructions and the doctype dropped. */
function shield(xml) {
  const cdata = []
  const s = String(xml)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c) => `\u0000${cdata.push(c) - 1}\u0000`)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '')
  return { s, cdata }
}

/** An element's markup as written: XML entities decoded outside CDATA, CDATA as it is. May still be HTML. */
function raw(inner, cdata) {
  return String(inner || '').split(/\u0000(\d+)\u0000/).map((part, i) => (i % 2 ? cdata[Number(part)] ?? '' : decodeEntities(part))).join('')
}

/** Plain text from an element's markup: tags out, HTML entities decoded, spaces collapsed (and none left before a stop). */
const plain = (markup) => htmlToText(markup).replace(/\s+/g, ' ').replace(/ ([.,;:!?)])/g, '$1').trim()

export function attrsOf(tag) {
  const out = {}
  for (const m of String(tag || '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? '')
  return out
}

/** The first element with one of these qualified names: { attrs, inner } or null. */
function element(s, names) {
  for (const n of names) {
    const m = s.match(new RegExp(`<${reEsc(n)}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${reEsc(n)}\\s*>)`, 'i'))
    if (m) return { attrs: attrsOf(m[1]), inner: m[2] ?? '' }
  }
  return null
}

function absolute(u, base) {
  try {
    const url = new URL(String(u || '').trim(), base || undefined)
    return /^https?:$/.test(url.protocol) ? url.toString() : ''
  } catch { return '' }
}

function isoDate(s) {
  const t = Date.parse(String(s || '').trim())
  return Number.isFinite(t) ? new Date(t).toISOString() : ''
}

const DOI = /\b(10\.\d{4,9}\/[^\s"'<>?#]+)/i
/** A DOI in any of these strings, lowercased, without trailing punctuation; '' if none. */
export function doiOf(...strings) {
  for (const s of strings) {
    const m = String(s || '').match(DOI)
    if (m) return m[1].replace(/[.,;:)\]]+$/, '').toLowerCase()
  }
  return ''
}

/** Every link (a href) in some HTML, made absolute; http(s) only, each once. */
export function linksIn(html, base) {
  const out = new Set()
  for (const m of String(html || '').matchAll(/<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const u = absolute(decodeEntities(m[1] ?? m[2] ?? ''), base)
    if (u) out.add(u)
  }
  return [...out]
}

/** The links inside an article page's paragraphs (what it cites), not its navigation. */
export function paragraphLinks(html, base) {
  const body = String(html || '').replace(/<(script|style|noscript|template|svg|nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ')
  return [...new Set([...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].flatMap((m) => linksIn(m[1], base)))]
}

// arXiv's descriptions open with a line of its own ("arXiv:2512.01234v1 Announce Type: new Abstract: ...")
const tidyAbstract = (t) => t.replace(/^arXiv:\S+\s+Announce Type:\s*\S+\s*/i, '').replace(/^Abstract:?\s+/i, '').slice(0, ABSTRACT_CHARS)

/**
 * A feed's items: { format, title, link, items: [{ title, link, abstract, date, doi, refs }] }. `url` is where the
 * feed was read, for relative links. Unknown formats give no items.
 */
export function parseFeed(xml, url = '') {
  const { s, cdata } = shield(xml)
  const atom = /<(?:atom:)?feed[\s>]/i.test(s) && /<(?:atom:)?entry[\s>]/i.test(s)
  const rdf = !atom && /<rdf:RDF[\s>]/i.test(s)
  const rss = !atom && !rdf && /<rss[\s>]/i.test(s)
  const format = atom ? 'atom' : rdf ? 'rdf' : rss ? 'rss' : 'unknown'
  if (format === 'unknown') return { format, title: '', link: '', items: [] }
  const itemRe = atom ? /<((?:atom:)?entry)(\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi : /<((?:rss:)?item)(\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi
  const first = s.search(atom ? /<(?:atom:)?entry[\s>]/i : /<(?:rss:)?item[\s>]/i)
  const head = first >= 0 ? s.slice(0, first) : s
  const feedTag = atom ? attrsOf(head.match(/<(?:atom:)?feed(\s[^>]*)?>/i)?.[1]) : {}
  const atomLinks = (block) => [...block.matchAll(/<(?:atom:)?link(\s[^>]*?)\/?>/gi)].map((m) => attrsOf(m[1]))
  const alternate = (links) => (links.find((l) => (!l.rel || l.rel === 'alternate') && (!l.type || /html/i.test(l.type))) || links.find((l) => !l.rel || l.rel === 'alternate'))?.href || ''
  const feedBase = absolute(feedTag['xml:base'] || '', url) || url
  const feedLink = atom ? absolute(alternate(atomLinks(head)), feedBase) : absolute(plain(raw(element(head, ['link', 'rss:link'])?.inner, cdata)), url)
  const title = plain(raw(element(head, atom ? ['title', 'atom:title'] : ['title', 'rss:title', 'dc:title'])?.inner, cdata))
  const items = []
  for (const m of s.matchAll(itemRe)) {
    const tag = attrsOf(m[2]), block = m[3]
    const base = absolute(tag['xml:base'] || '', feedBase) || (atom ? feedBase : feedLink || url)
    const text = (names) => { const e = element(block, names); return e ? raw(e.inner, cdata) : '' }
    let link = ''
    if (atom) link = alternate(atomLinks(block))
    else {
      link = plain(text(['link', 'rss:link']))
      const guid = element(block, ['guid'])
      if (!link && guid && guid.attrs.ispermalink !== 'false') link = plain(raw(guid.inner, cdata))
      if (!link) link = tag['rdf:about'] || alternate(atomLinks(block))
    }
    link = absolute(link, base)
    // the abstract: a description or summary; a post's full content only when there's nothing shorter
    const summary = atom ? text(['summary', 'atom:summary']) : text(['description', 'rss:description', 'dc:description'])
    const content = atom ? text(['content', 'atom:content']) : text(['content:encoded'])
    const desc = plain(summary).length >= 80 || !content ? summary : content
    const date = isoDate(plain(text(atom ? ['published', 'updated', 'dc:date'] : ['pubDate', 'dc:date', 'prism:publicationDate', 'published', 'updated', 'prism:coverDate'])))
    const t = plain(text(atom ? ['title', 'atom:title'] : ['title', 'rss:title', 'dc:title']))
    if (!t && !link) continue
    items.push({
      title: t.slice(0, 400),
      link,
      abstract: tidyAbstract(plain(desc)),
      date,
      doi: doiOf(plain(text(['prism:doi', 'arxiv:DOI', 'dc:identifier'])), link, plain(text(['guid', 'id', 'atom:id']))),
      refs: linksIn(`${summary}\n${content}`, link || base).slice(0, 40),
    })
  }
  return { format, title: title.slice(0, 200), link: feedLink, items }
}

/** A feed's text, in the character set its header or its XML declaration names (UTF-8 otherwise). */
async function feedText(res) {
  const bytes = new Uint8Array(await res.arrayBuffer()).subarray(0, MAX_FEED_BYTES)
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 512))
  const declared = (res.headers.get('content-type') || '').match(/charset=["']?([\w.:-]+)/i)?.[1] || head.match(/<\?xml[^>]+encoding=["']([\w.:-]+)/i)?.[1] || 'utf-8'
  let decoder
  try { decoder = new TextDecoder(declared.toLowerCase()) } catch { decoder = new TextDecoder('utf-8') }
  return decoder.decode(bytes)
}

/** Reads a feed where autonomist may (robots.txt and Content-Signal on every hop): the parsed feed and where it was read. */
export async function readFeed(url, { fetch: f = fetch, cache = new Map() } = {}) {
  const { res, url: at } = await fetchReadable(url, { fetch: f, cache, accept: FEED_ACCEPT })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { url: at, ...parseFeed(await feedText(res), at) }
}

/** The feeds a page offers (link rel="alternate" with an RSS, Atom or RDF type), absolute. */
export function feedLinks(html, base) {
  const out = []
  for (const m of String(html || '').matchAll(/<link\s([^>]*)>/gi)) {
    const a = attrsOf(m[1])
    if (!/(^|\s)alternate(\s|$)/i.test(a.rel || '') || !/application\/(rss|atom|rdf)\+xml/i.test(a.type || '')) continue
    const u = absolute(a.href, base)
    if (u && !out.includes(u)) out.push(u)
  }
  return out
}

// where sites commonly put a feed when their pages don't say
export const COMMON_FEED_PATHS = ['/feed/', '/rss.xml', '/atom.xml', '/feed.xml', '/index.xml', '/rss']
