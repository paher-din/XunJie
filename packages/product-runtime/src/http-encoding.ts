export function acceptsGzip(header = '') {
  let wildcard = false;
  for (const token of header.split(',')) {
    const [encoding, quality = '1'] = token.trim().toLowerCase().split(/\s*;\s*q\s*=\s*/);
    const accepted = Number(quality) > 0 && Number(quality) <= 1;
    if (encoding === 'gzip') return accepted;
    if (encoding === '*') wildcard = accepted;
  }
  return wildcard;
}
