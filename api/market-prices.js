import { rawConditions, printingLabel, tcgProductId } from '../public/data.js';

const chartHost = 'https://www.pricecharting.com';
const tcgHost = 'https://api.tcgplayer.com';
const validId = /^[a-z0-9][a-z0-9.-]{0,44}$/i;
const dollars = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const normalized = text => String(text ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');

async function json(url, signal, options) {
  const response = await fetch(url, { ...options, signal, redirect: 'error' });
  if (!response.ok) throw new Error('Price source request failed');
  return response.json();
}

let token;
let tokenRequest;
async function tcgToken(signal) {
  if (token?.expires > Date.now()) return token.value;
  if (!tokenRequest) {
    tokenRequest = json(tcgHost + '/token', signal, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: process.env.TCGPLAYER_PUBLIC_KEY,
        client_secret: process.env.TCGPLAYER_PRIVATE_KEY
      })
    }).then(data => {
      if (typeof data.access_token !== 'string' || !data.access_token) throw new Error('TCGplayer authentication failed');
      token = { value: data.access_token, expires: Date.now() + Math.max(0, Number(data.expires_in) - 60) * 1000 };
      return token.value;
    }).finally(() => { tokenRequest = null; });
  }
  return tokenRequest;
}

async function tcgConditions(product, signal) {
  if (!product) return { status: 'no-match' };
  const authorization = 'Bearer ' + await tcgToken(signal);
  const lookup = async path => {
    const data = await json(tcgHost + '/v1.39.0/' + path, signal, { headers: { authorization, accept: 'application/json' } });
    if (!data.success || !Array.isArray(data.results)) throw new Error('Invalid TCGplayer response');
    return data.results;
  };
  const [skuResults, printings] = await Promise.all([
    lookup('catalog/products/' + product + '/skus'),
    lookup('catalog/categories/3/printings')
  ]);
  const skuList = skuResults.filter(sku => String(sku.productId) === String(product) && sku.languageId === 1 &&
    rawConditions[sku.conditionId - 1] && Number.isSafeInteger(sku.skuId) && sku.skuId > 0);
  if (!skuList.length) return { status: 'no-match' };
  const names = new Map(printings.filter(row => typeof row.name === 'string' && row.name)
    .map(row => [row.printingId, printingLabel(row.name)]));
  const prices = await lookup('pricing/sku/' + skuList.map(sku => sku.skuId).join(','));
  const priced = new Map(prices.map(price => [price.skuId, price.marketPrice]));
  const rows = skuList.flatMap(sku => {
    const amount = priced.get(sku.skuId);
    const printing = names.get(sku.printingId);
    return printing && dollars(amount) ? [{ printing, condition: rawConditions[sku.conditionId - 1], amount, currency: 'USD' }] : [];
  });
  return rows.length ? { status: 'ready', rows } : { status: 'no-match' };
}

const gradeFields = {
  'PSA 10': 'manual-only-price', 'BGS 10': 'bgs-10-price', 'CGC 10': 'condition-17-price',
  'SGC 10': 'condition-18-price', 'TAG 10': 'condition-21-price', 'ACE 10': 'condition-22-price'
};

async function priceCharting(card, grade, signal) {
  if (!card.set?.name || !card.localId) return { status: 'no-match' };
  const set = card.set.id === 'sv03.5' ? 'Scarlet & Violet 151' : card.set.name;
  const product = tcgProductId(card);
  const field = grade ? gradeFields[grade] : 'loose-price';
  if (!field) return { status: 'grade-unavailable' };
  const request = async (path, params) => {
    const data = await json(chartHost + '/api/' + path + '?' +
      new URLSearchParams({ ...params, t: process.env.PRICECHARTING_API_TOKEN }), signal);
    if (data.status !== 'success') throw new Error('PriceCharting request failed');
    return data;
  };
  const target = product => {
    const name = product['product-name']?.match(/^(.*?)\s+#\s*([\w-]+)\s*$/);
    return name && normalized(name[1]) === normalized(card.name) &&
      normalized(name[2]).replace(/^0+(?=\d)/, '') === normalized(card.localId).replace(/^0+(?=\d)/, '') &&
      normalized(product['console-name']) === 'pokemon' + normalized(set);
  };
  const search = await request('products', { q: [card.name, '#' + card.localId, 'Pokemon', set].join(' ') });
  const matches = (search.products ?? []).filter(target);
  const exact = product ? matches.filter(row => String(row['tcg-id']) === String(product)) : [];
  const match = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;
  if (!match || !/^\d+$/.test(match.id)) return { status: 'no-match' };
  const result = await request('product', { id: match.id });
  if (!target(result) || (result['tcg-id'] && product && String(result['tcg-id']) !== String(product))) return { status: 'no-match' };
  const cents = result[field];
  return dollars(cents) ? { status: 'ready', price: {
    amount: cents / 100, currency: 'USD', label: grade || 'Ungraded'
  } } : { status: 'no-match' };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { id, grade = '' } = req.query;
  if (typeof id !== 'string' || !validId.test(id) || typeof grade !== 'string' || grade.length > 20) {
    return res.status(400).json({ error: 'Valid card details required' });
  }
  const tcgEnabled = !grade && process.env.TCGPLAYER_PUBLIC_KEY && process.env.TCGPLAYER_PRIVATE_KEY;
  const chartEnabled = !!process.env.PRICECHARTING_API_TOKEN;
  const disabled = { status: 'not-configured' };
  if (!tcgEnabled && !chartEnabled) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ tcg: disabled, pc: disabled });
  }
  const signal = AbortSignal.timeout(8000);
  try {
    const card = await json('https://api.tcgdex.net/v2/en/cards/' + encodeURIComponent(id), signal);
    if (card.id?.toLowerCase() !== id.toLowerCase()) throw new Error('Unknown card');
    const unavailable = { status: 'unavailable' };
    const [tcg, pc] = await Promise.all([
      tcgEnabled ? tcgConditions(tcgProductId(card), signal).catch(() => unavailable) : disabled,
      chartEnabled ? priceCharting(card, grade, signal).catch(() => unavailable) : disabled
    ]);
    res.setHeader('Cache-Control', tcg.status === 'unavailable' || pc.status === 'unavailable' ?
      'no-store' : 'public, max-age=0, s-maxage=900');
    return res.json({ tcg, pc });
  } catch {
    return res.status(502).json({ error: 'Card pricing lookup unavailable' });
  }
}
