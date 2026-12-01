const normalize = value => value.normalize('NFKC').toLowerCase().replace(/\s/g, '');
const normalizedSet = value => normalize(value).replace(/^(sv|s|sm|xy|bw|m)0+(?=\d)/, '$1');

async function page(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(6500), redirect: 'error' });
  if (!response.ok) throw new Error('Source unavailable');
  return response.text();
}

async function yuyutei(name, set, number) {
  const url = 'https://yuyu-tei.jp/sell/poc/s/search?search_word=' + encodeURIComponent(number);
  const html = await page(url);
  for (const product of html.split(/class="card-product\s/).slice(1)) {
    const match = product.match(/href="(https:\/\/yuyu-tei\.jp\/sell\/poc\/card\/([a-z\d-]+)\/\d+)"/i);
    const alt = product.match(/<img\s[^>]*\balt="([^"]+)"[^>]*\bclass="card img-fluid"/i);
    const amount = Number(product.match(/<strong\sclass="d-block text-end[^"]*"\s*>\s*([\d,]+)\s*円/)?.[1].replace(/,/g, ''));
    if (!(match && alt && amount > 0)) continue;
    if (normalizedSet(match[2]) !== normalizedSet(set)) continue;
    if (!normalize(alt[1]).startsWith(normalize(number)) || !normalize(alt[1]).endsWith(normalize(name))) continue;
    const label = product.slice(0, product.indexOf('">')).includes('sold-out') ? 'Shop price · sold out' : 'Shop price';
    return { amount, currency: 'JPY', label, url: match[1] };
  }
  return null;
}

async function snkrdunk(name, set, number) {
  const url = 'https://snkrdunk.com/search?keywords=' + encodeURIComponent(set + ' ' + number);
  const html = await page(url);
  const listings = new Map();
  for (const match of html.matchAll(/<a\b([^>]*\baria-label="[^"]+"[^>]*)>/g)) {
    const attrs = match[1];
    const label = attrs.match(/aria-label="([^"]+)"/)?.[1];
    const product = attrs.match(/href="((?:https:\/\/snkrdunk\.com)?\/apparels\/\d+)"/)?.[1];
    if (!label || !product) continue;
    const id = label.match(/\[([^\s\]]+)\s+([^\]]+)\]/);
    if (!id || normalizedSet(id[1]) !== normalizedSet(set) || normalize(id[2]) !== normalize(number)) continue;
    const title = label.slice(0, id.index).trim();
    const titleName = title.replace(/^[A-D]\s*(?=[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}])/u, '');
    if (!normalize(titleName).startsWith(normalize(name)) || /PSA|CGC|BGS|ARS|英語版/i.test(label)) continue;
    const amount = Number(label.match(/[¥￥]\s*([\d,]+)\s*$/)?.[1].replace(/,/g, ''));
    const listingUrl = new URL(product, 'https://snkrdunk.com').href;
    if (amount > 0 && !listings.has(listingUrl)) {
      listings.set(listingUrl, { amount, currency: 'JPY', label: 'Active asking price',
        title, url: listingUrl });
    }
    if (listings.size === 3) break;
  }
  return [...listings.values()];
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { name, set, number } = req.query;
  if (typeof name !== 'string' || !name || name.length > 100 || typeof set !== 'string' || !/^[a-z0-9.-]{1,20}$/i.test(set)
      || typeof number !== 'string' || !/^[A-Z0-9-]{1,12}\/[A-Z0-9-]{1,14}$/i.test(number)) {
    return res.status(400).json({ error: 'Card details required' });
  }
  const [yyt, snkr] = await Promise.allSettled([yuyutei(name,set,number), snkrdunk(name,set,number)]);
  res.setHeader('Cache-Control', [yyt, snkr].every(result => result.status === 'fulfilled')
    ? 'public, max-age=0, s-maxage=600' : 'no-store');
  res.json({
    yyt: yyt.status === 'fulfilled' ? { price: yyt.value } : { status: 'unavailable' },
    snkr: snkr.status === 'fulfilled' ? { listings: snkr.value } : { status: 'unavailable' }
  });
}
