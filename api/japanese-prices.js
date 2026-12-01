const normalize = value => value.normalize('NFKC').toLowerCase().replace(/\s/g, '');
const normalizedSet = value => normalize(value).replace(/^(sv|s|sm|xy|bw|m)0+(?=\d)/, '$1');
const noMatch = { status: 'no-match', items: [] };
const unavailable = { status: 'unavailable', items: [] };

async function request(url, signal) {
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok) throw new Error('Source unavailable');
  return response;
}

async function yuyutei(name, set, number, signal) {
  const url = 'https://yuyu-tei.jp/sell/poc/s/search?search_word=' + encodeURIComponent(number);
  const html = await (await request(url, signal)).text();
  for (const product of html.split(/class="card-product\s/).slice(1)) {
    const match = product.match(/href="(https:\/\/yuyu-tei\.jp\/sell\/poc\/card\/([a-z\d-]+)\/\d+)"/i);
    const alt = product.match(/<img\s[^>]*\balt="([^"]+)"[^>]*\bclass="card img-fluid"/i);
    const amount = Number(product.match(/<strong\sclass="d-block text-end[^"]*"\s*>\s*([\d,]+)\s*円/)?.[1].replace(/,/g, ''));
    if (!(match && alt && amount > 0)) continue;
    if (normalizedSet(match[2]) !== normalizedSet(set)) continue;
    if (!normalize(alt[1]).startsWith(normalize(number)) || !normalize(alt[1]).endsWith(normalize(name))) continue;
    if (product.slice(0, product.indexOf('">')).includes('sold-out')) continue;
    return { url: match[1], active: { status: 'ready', items: [
      { amount, currency: 'JPY', label: 'In stock', url: match[1] }
    ] } };
  }
  return { active: noMatch };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { name, set, number } = req.query;
  if (typeof name !== 'string' || !name || name.length > 100 || typeof set !== 'string' || !/^[a-z0-9.-]{1,20}$/i.test(set)
      || typeof number !== 'string' || !/^[A-Z0-9-]{1,12}\/[A-Z0-9-]{1,14}$/i.test(number)) {
    return res.status(400).json({ error: 'Card details required' });
  }
  try {
    const yyt = await yuyutei(name, set, number, AbortSignal.timeout(6500));
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
    return res.json({ yyt });
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ yyt: { active: unavailable } });
  }
}
