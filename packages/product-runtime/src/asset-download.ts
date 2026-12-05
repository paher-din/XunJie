export class InvalidAssetSource extends Error {}

function assetUrl(value: string, allowLoopback: boolean, base?: URL) {
  let url: URL;
  try { url = new URL(value, base); } catch { throw new InvalidAssetSource(); }
  const localHttp = allowLoopback && url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !localHttp)) throw new InvalidAssetSource();
  return url;
}

/** Release URLs can redirect to short-lived CDN URLs. Validate each hop and preserve the requested byte range. */
export async function fetchAsset(source: string, range: string | undefined, signal: AbortSignal, allowLoopback = false) {
  let url = assetUrl(source, allowLoopback);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetch(url, { redirect: 'manual', signal,
      headers: { 'accept-encoding': 'identity', ...(range ? { Range: range } : {}) } });
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
    await response.body?.cancel().catch(() => {});
    url = assetUrl(location, allowLoopback, url);
  }
  throw new InvalidAssetSource();
}
