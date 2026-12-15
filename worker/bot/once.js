// Once only, for every publication: the daily digest's machinery (digest.js, 2026-11-25), shared since Commons Wire
// (wire.js, 2026-12-15). A publication's record is written down (`keys.pending`) before it's stored, and stored under
// its slug (the same rkey, so storing it again changes nothing); then its period is marked done (`keys.done`). A run cut
// short in between finishes that same record on a later run rather than writing a second one. Each key is written
// once a run (Workers KV takes one write a second per key).
//
// keys: { done, pending, lock, attempts, stop? }. `stop`, when set, ends the period early: nothing more is tried.

/**
 * The start of a run: { done } (already published, with any leftover pending record cleared), { resumed } (a pending
 * record finished by `finish`), { skipped } (a run in progress, a stop, or too many attempts), or { go: true } (the
 * attempt counted and the lock taken).
 */
export async function startOnce({ kv, keys, finish, attempts = 3, ttl = 3 * 86400, period = 'today' }) {
  const done = await kv.get(keys.done)
  if (done) {
    // storeOnce deletes the pending record moments after writing it, which KV refuses (one write a second per key),
    // so it's cleared here, on a later run, once the period is done
    if (await kv.get(keys.pending)) await kv.delete(keys.pending).catch(() => {})
    return { done }
  }
  const pending = await kv.get(keys.pending, 'json')
  if (pending) return { resumed: await finish(pending) }
  if (await kv.get(keys.lock)) return { skipped: 'a run is in progress' }
  if (keys.stop && (await kv.get(keys.stop))) return { skipped: `stopped ${period}: ${await kv.get(keys.stop)}` }
  const n = Number((await kv.get(keys.attempts)) || 0)
  if (n >= attempts) return { skipped: `${['no', 'one', 'two', 'three', 'four', 'five'][attempts] || attempts} attempts ${period}` }
  await kv.put(keys.attempts, String(n + 1), { expirationTtl: ttl })
  await kv.put(keys.lock, '1', { expirationTtl: 1800 })
  return { go: true }
}

/** Writes a record down before it's stored, so a run cut short after this finishes it instead of writing another. */
export async function writePending({ kv, keys, pending, ttl = 3 * 86400 }) {
  await kv.put(keys.pending, JSON.stringify(pending), { expirationTtl: ttl })
}

/**
 * Stores a pending record (idempotent: the same rkey) and marks the period done. `before` runs between storing and
 * marking done (what must not be lost if the run is killed there, such as queuing the email); `after` runs once it's
 * done.
 */
export async function storeOnce({ kv, api, collection, keys, pending, ttl = 3 * 86400, before = async () => {}, after = async () => {} }) {
  const s = await api.session()
  await api.call('POST', 'com.atproto.repo.putRecord', { body: { repo: s.did, collection, rkey: pending.slug, record: pending.record } })
  await before(s)
  await kv.put(keys.done, pending.slug, { expirationTtl: ttl })
  await after(s)
  await kv.delete(keys.pending).catch(() => {})
  return { slug: pending.slug, url: pending.url, published: pending.slug }
}
