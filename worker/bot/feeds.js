// Research feeds, for Commons Wire (wire.js; Jason, 2026-12-15: "Commons-wire specifically should get rolled into
// autonomist as an additional publication focused on the academic and economic side"). A small reader for RSS 2.0,
// Atom and RDF (RSS 1.0), with no dependency, with CDATA set aside first so nothing inside one is read as markup or
// decoded twice. Each item keeps its title, link (absolute), abstract or description (as plain text), date and DOI, and
// the links its description carries (for proposing new sources).
// Feeds and pages are fetched only through fetchReadable: robots.txt and Content-Signal on every hop.
//
// A feed can be anyone's: the run finds new ones by itself (wire-sources.js). So a body is read only up to
// MAX_FEED_BYTES (the rest is never downloaded), and the markup is scanned in one pass with indexOf, never with a
// pattern that searches to the end of the text again for each unclosed tag, comment or CDATA section: a malformed or
// hostile feed costs time in proportion to its length, and nothing more.
import { fetchReadable, decodeEntities } from '../journal-core.js'

export const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/rdf+xml;q=0.9, application/xml;q=0.8, text/xml;q=0.8, */*;q=0.1'
// Liberty Street Economics' feed carries every post in full: about 3 MB (2026-12-15)
export const MAX_FEED_BYTES = 6_000_000
// items read from one feed at most (a run keeps far fewer: wire.js takes the week's, forty a source)
const MAX_ITEMS = 1000
const ABSTRACT_CHARS = 4000

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// lowercase for case-insensitive searching that keeps every index where it was (String.toLowerCase can change length)
const lowerAscii = (s) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase())

/**
 * CDATA set aside (as \u0000n\u0000), comments, processing instructions and the doctype dropped, in one pass. Whatever
 * follows one that's never closed is dropped with it.
 */
function shield(xml) {
  const src = String(xml), cdata = [], out = []
  let i = 0
  const skip = (open, close) => { const end = src.indexOf(close, i + open.length); return end < 0 ? -1 : end + close.length }
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) { out.push(src.slice(i)); break }
    out.push(src.slice(i, lt))
    i = lt
    let next
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9)
      if (end >= 0) out.push(`\u0000${cdata.push(src.slice(i + 9, end)) - 1}\u0000`)
      next = end < 0 ? -1 : end + 3
    } else if (src.startsWith('<!--', i)) next = skip('<!--', '-->')
    else if (src.startsWith('<?', i)) next = skip('<?', '?>')
    else if (src.slice(i, i + 9).toUpperCase() === '<!DOCTYPE') {
      // an internal subset ([...]) may hold a '>' of its own
      const gt = src.indexOf('>', i)
      const br = gt < 0 ? -1 : src.slice(i, gt).indexOf('[')
      if (gt < 0) next = -1
      else if (br < 0) next = gt + 1
      else {
        const sub = src.indexOf(']', i + br)
        const end = sub < 0 ? -1 : src.indexOf('>', sub)
        next = end < 0 ? -1 : end + 1
      }
    } else { out.push('<'); next = i + 1 }
    if (next < 0) break
    i = next
  }
  return { s: out.join(''), cdata }
}

/**
 * The open tags named one of `names` in `s`, in order: { name, at, end (just past the '>'), attrs (the tag's text),
 * self (closed with '/>') }. One pass: it stops at a '<' with no '>' after it, as there's none for any later tag either.
 */
function* openTags(s, names) {
  const re = new RegExp(`<(${names.map(reEsc).join('|')})(?=[\\s/>])`, 'gi')
  let m
  while ((m = re.exec(s))) {
    const gt = s.indexOf('>', re.lastIndex)
    if (gt < 0) return
    const text = s.slice(re.lastIndex, gt)
    const self = text.endsWith('/')
    yield { name: m[1].toLowerCase(), at: m.index, end: gt + 1, attrs: self ? text.slice(0, -1) : text, self }
    re.lastIndex = gt + 1
  }
}

/**
 * The elements named one of `names` in `s`, in order and not nested in each other: { name, attrs, inner, at, end }.
 * Each runs to the first closing tag of its own name, as a lazy pattern would. A name with no closing tag after one
 * open is never searched for again (none can close later), so unclosed tags cost one search each name, not one each.
 */
function* elements(s, names, low = lowerAscii(s)) {
  const re = new RegExp(`<(${names.map(reEsc).join('|')})(?=[\\s/>])`, 'gi')
  const unclosed = new Set()
  let m
  while ((m = re.exec(s))) {
    const name = m[1].toLowerCase()
    const gt = s.indexOf('>', re.lastIndex)
    if (gt < 0) return
    const text = s.slice(re.lastIndex, gt)
    re.lastIndex = gt + 1
    if (text.endsWith('/')) { yield { name, attrs: text.slice(0, -1), inner: '', at: m.index, end: gt + 1 }; continue }
    if (unclosed.has(name)) continue
    // the closing tag: '</name', optional space, '>'
    let close = gt + 1, closeEnd = -1
    while ((close = low.indexOf(`</${name}`, close)) >= 0) {
      let j = close + name.length + 2
      while (j < s.length && /\s/.test(s[j])) j++
      if (s[j] === '>') { closeEnd = j + 1; break }
      close = j
    }
    if (closeEnd < 0) { unclosed.add(name); continue }
    yield { name, attrs: text, inner: s.slice(gt + 1, close), at: m.index, end: closeEnd }
    re.lastIndex = closeEnd
  }
}

/**
 * Plain text from markup: comments, scripts, styles and other non-text blocks out, every tag a space, HTML entities
 * decoded, spaces collapsed (and none left before a stop). In one pass, as the rest of this reader.
 */
const NON_TEXT = ['script', 'style', 'noscript', 'template', 'svg']
function plain(markup) {
  const src = String(markup || '')
  if (!src.includes('<')) return decodeEntities(src).replace(/\s+/g, ' ').replace(/ ([.,;:!?)])/g, '$1').trim()
  const low = lowerAscii(src), out = [], unclosed = new Set()
  let i = 0
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) { out.push(src.slice(i)); break }
    out.push(src.slice(i, lt))
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      if (end < 0) break
      out.push(' '); i = end + 3; continue
    }
    const gt = src.indexOf('>', lt)
    // no '>' after this '<': nothing after it is a tag, so the rest is text
    if (gt < 0) { out.push(src.slice(lt)); break }
    out.push(' ')
    i = gt + 1
    const name = NON_TEXT.find((n) => low.startsWith(n, lt + 1) && /[\s/>]/.test(src[lt + 1 + n.length] || ''))
    if (name && !unclosed.has(name) && !src.slice(lt, gt).endsWith('/')) {
      const close = low.indexOf(`</${name}`, i)
      if (close < 0) unclosed.add(name)
      else { const g = src.indexOf('>', close); i = g < 0 ? src.length : g + 1 }
    }
  }
  return decodeEntities(out.join('')).replace(/\s+/g, ' ').replace(/ ([.,;:!?)])/g, '$1').trim()
}

/** An element's markup as written: XML entities decoded outside CDATA, CDATA as it is. May still be HTML. */
function raw(inner, cdata) {
  return String(inner || '').split(/\u0000(\d+)\u0000/).map((part, i) => (i % 2 ? cdata[Number(part)] ?? '' : decodeEntities(part))).join('')
}

/** A tag's attributes (name="value" or name='value'), names lowercased, values decoded; read left to right, once. */
export function attrsOf(tag) {
  const s = String(tag || ''), out = {}
  const isName = (c) => /[\w:.-]/.test(c)
  let i = 0
  while (i < s.length) {
    while (i < s.length && !isName(s[i])) i++
    const from = i
    while (i < s.length && isName(s[i])) i++
    if (i === from) break
    const name = s.slice(from, i)
    let j = i
    while (/\s/.test(s[j] || '')) j++
    if (s[j] !== '=') continue
    j++
    while (/\s/.test(s[j] || '')) j++
    const q = s[j]
    if (q !== '"' && q !== "'") { i = j; continue }
    const end = s.indexOf(q, j + 1)
    // an unclosed quote: nothing after it is an attribute
    if (end < 0) break
    out[name.toLowerCase()] = decodeEntities(s.slice(j + 1, end))
    i = end + 1
  }
  return out
}

/** The first element with one of these qualified names, in that order of preference: { attrs, inner } or null. */
function element(s, names, low = lowerAscii(s)) {
  for (const n of names) {
    for (const e of elements(s, [n], low)) return { attrs: attrsOf(e.attrs), inner: e.inner }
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
  for (const t of openTags(String(html || ''), ['a'])) {
    const u = absolute(attrsOf(t.attrs).href, base)
    if (u) out.add(u)
  }
  return [...out]
}

/** The links inside an article page's paragraphs (what it cites), not its navigation. */
export function paragraphLinks(html, base) {
  const src = String(html || ''), low = lowerAscii(src)
  const kept = []
  let at = 0
  for (const e of elements(src, ['script', 'style', 'noscript', 'template', 'svg', 'nav', 'header', 'footer', 'aside', 'form'], low)) {
    kept.push(src.slice(at, e.at), ' ')
    at = e.end
  }
  kept.push(src.slice(at))
  const body = kept.join('')
  return [...new Set([...elements(body, ['p'])].flatMap((e) => linksIn(e.inner, base)))]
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
  const itemNames = atom ? ['entry', 'atom:entry'] : ['item', 'rss:item']
  const low = lowerAscii(s)
  const first = s.search(atom ? /<(?:atom:)?entry[\s>]/i : /<(?:rss:)?item[\s>]/i)
  const head = first >= 0 ? s.slice(0, first) : s
  const headLow = low.slice(0, head.length)
  const feedTag = atom ? attrsOf(openTags(head, ['feed', 'atom:feed']).next().value?.attrs) : {}
  const atomLinks = (block) => [...openTags(block, ['link', 'atom:link'])].map((t) => attrsOf(t.attrs))
  const alternate = (links) => (links.find((l) => (!l.rel || l.rel === 'alternate') && (!l.type || /html/i.test(l.type))) || links.find((l) => !l.rel || l.rel === 'alternate'))?.href || ''
  const feedBase = absolute(feedTag['xml:base'] || '', url) || url
  const feedLink = atom ? absolute(alternate(atomLinks(head)), feedBase) : absolute(plain(raw(element(head, ['link', 'rss:link'], headLow)?.inner, cdata)), url)
  const title = plain(raw(element(head, atom ? ['title', 'atom:title'] : ['title', 'rss:title', 'dc:title'], headLow)?.inner, cdata))
  const items = []
  for (const e of elements(s, itemNames, low)) {
    if (items.length >= MAX_ITEMS) break
    const tag = attrsOf(e.attrs), block = e.inner
    const blockLow = lowerAscii(block)
    const base = absolute(tag['xml:base'] || '', feedBase) || (atom ? feedBase : feedLink || url)
    const text = (names) => { const el = element(block, names, blockLow); return el ? raw(el.inner, cdata) : '' }
    let link = ''
    if (atom) link = alternate(atomLinks(block))
    else {
      link = plain(text(['link', 'rss:link']))
      const guid = element(block, ['guid'], blockLow)
      if (!link && guid && guid.attrs.ispermalink !== 'false') link = plain(raw(guid.inner, cdata))
      if (!link) link = tag['rdf:about'] || alternate(atomLinks(block))
    }
    link = absolute(link, base)
    // the abstract: a description or summary; a post's full content only when there's nothing shorter
    const summary = atom ? text(['summary', 'atom:summary']) : text(['description', 'rss:description', 'dc:description'])
    const content = atom ? text(['content', 'atom:content']) : text(['content:encoded'])
    const desc = plain(summary).length >= 80 || !content ? summary : content
    const date = isoDate(plain(text(atom ? ['published', 'updated', 'dc:date'] : ['pubDate', 'dc:date', 'prism:publicationDate', 'published', 'updated', 'prism:coverDate'])).slice(0, 100))
    const t = plain(text(atom ? ['title', 'atom:title'] : ['title', 'rss:title', 'dc:title']))
    if (!t && !link) continue
    items.push({
      title: t.slice(0, 400),
      link,
      abstract: tidyAbstract(plain(desc)),
      date,
      doi: doiOf(plain(text(['prism:doi', 'arxiv:DOI', 'dc:identifier'])).slice(0, 2000), link, plain(text(['guid', 'id', 'atom:id'])).slice(0, 2000)),
      refs: linksIn(`${summary}\n${content}`, link || base).slice(0, 40),
    })
  }
  return { format, title: title.slice(0, 200), link: feedLink, items }
}

/**
 * A body's first `max` bytes, read from its stream and never more: the rest of the body is cancelled, not downloaded.
 */
export async function readCapped(res, max = MAX_FEED_BYTES) {
  if (!res.body?.getReader) return new Uint8Array(await res.arrayBuffer()).subarray(0, max)
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (size < max) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.byteLength
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  const bytes = new Uint8Array(Math.min(size, max))
  let at = 0
  for (const c of chunks) {
    if (at >= bytes.length) break
    const n = Math.min(c.byteLength, bytes.length - at)
    bytes.set(c.subarray(0, n), at)
    at += n
  }
  return bytes
}

/** A feed's text, in the character set its header or its XML declaration names (UTF-8 otherwise). */
async function feedText(res) {
  const bytes = await readCapped(res, MAX_FEED_BYTES)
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
  for (const t of openTags(String(html || ''), ['link'])) {
    const a = attrsOf(t.attrs)
    if (!/(^|\s)alternate(\s|$)/i.test(a.rel || '') || !/application\/(rss|atom|rdf)\+xml/i.test(a.type || '')) continue
    const u = absolute(a.href, base)
    if (u && !out.includes(u)) out.push(u)
  }
  return out
}

// where sites commonly put a feed when their pages don't say
export const COMMON_FEED_PATHS = ['/feed/', '/rss.xml', '/atom.xml', '/feed.xml', '/index.xml', '/rss']
