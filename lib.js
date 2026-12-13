/**
 * Small helpers for the IMVU bot.
 * They live apart from index.js so they can be tested without logging in.
 */

/** Most requests one room may hold at a time. */
export const MAX_REQUESTS = 10;
/** How long one person must wait between requests, in milliseconds. */
export const REQUEST_COOLDOWN_MS = 30_000;

/**
 * Read a .env file into a plain object. Blank lines and lines that start with # are skipped.
 * Quotes around a value are removed. Lines without = are skipped.
 */
export function parseEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1);
    if (quoted) value = value.slice(1, -1);
    env[key] = value;
  }
  return env;
}

/** Milliseconds a person must still wait, 0 when they may request now. */
export const cooldownLeft = (lastAt, now) => Math.max(0, (lastAt ?? 0) + REQUEST_COOLDOWN_MS - now);

/**
 * Check a stream URL typed by a user.
 * Returns `{ url }` with the cleaned URL, or `{ error }` with a reply.
 */
export function streamUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('protocol');
    return { url: parsed.href };
  } catch {
    return { error: 'That is not a full http:// or https:// stream URL.' };
  }
}

/**
 * Keep only the settings the bot understands, so a hand-edited or old file cannot break it.
 * Shape: `{ greeting: {roomId: bool}, requestMods: {roomId: bool}, requests: {roomId: [{url, by}]} }`.
 */
export function cleanSettings(data) {
  const booleans = (value) => {
    const out = {};
    if (!value || typeof value !== 'object') return out;
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'boolean') out[key] = entry;
    }
    return out;
  };

  const requests = {};
  if (data?.requests && typeof data.requests === 'object') {
    for (const [roomId, items] of Object.entries(data.requests)) {
      if (!Array.isArray(items)) continue;
      const kept = items
        .filter((item) => typeof item?.url === 'string' && item.url !== '')
        .map((item) => ({ url: item.url, by: String(item.by ?? 'someone') }))
        .slice(0, MAX_REQUESTS);
      if (kept.length > 0) requests[roomId] = kept;
    }
  }

  return {
    greeting: booleans(data?.greeting),
    requestMods: booleans(data?.requestMods),
    requests
  };
}
