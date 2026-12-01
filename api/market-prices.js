import { rawConditions, printingLabel, tcgProductId } from '../public/data.js';
import { ebayConfigured, ebayListings } from '../lib/ebay.js';

const tcgHost = 'https://api.tcgplayer.com';
const trackingHost = 'https://openapi.tcgtracking.com/v1';
const validId = /^[a-z0-9][a-z0-9.-]{0,44}$/i;
const dollars = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const asDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '';
const missing = { status: 'no-match' };
const disabled = { status: 'not-configured' };
const unavailable = { status: 'unavailable' };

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

const conditionCodes = new Map(['NM', 'LP', 'MP', 'HP', 'DMG'].map((code, index) => [code, rawConditions[index]]));

async function trackingConditions(product, signal) {
  if (!/^\d+$/.test(String(product))) return missing;
  const detail = await json(trackingHost + '/products/' + product, signal);
  if (!detail.success || String(detail.product_id) !== String(product) ||
      detail.product?.category_id !== 3 || !Number.isSafeInteger(detail.product.group_id)) return missing;

  // The set snapshot can be newer than the cached individual product response.
  const snapshot = await json(trackingHost + '/3/sets/' + detail.product.group_id + '/skus', signal);
  const skus = snapshot.products?.[product];
  const rows = Object.values(skus ?? {}).flatMap(sku => {
    const condition = conditionCodes.get(sku.cnd);
    return sku.lng === 'EN' && condition && typeof sku.var === 'string' && sku.var && dollars(sku.mkt)
      ? [{ printing: printingLabel(sku.var), condition, amount: sku.mkt, currency: 'USD' }] : [];
  });
  return rows.length ? { status: 'ready', rows, updated: asDate(snapshot.updated), provider: 'TCGTracking' } : missing;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { id, grade = '', lang = 'en', transactions } = req.query;
  if (typeof id !== 'string' || !validId.test(id) || typeof grade !== 'string' || grade.length > 20 || !['en', 'ja'].includes(lang)) {
    return res.status(400).json({ error: 'Valid card details required' });
  }
  const directTcg = process.env.TCGPLAYER_PUBLIC_KEY && process.env.TCGPLAYER_PRIVATE_KEY;
  if ((grade || lang === 'ja' || transactions === '1') && !ebayConfigured()) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ tcg: disabled, ebay: { sold: disabled, active: disabled } });
  }
  const signal = AbortSignal.timeout(8000);
  try {
    const card = await json('https://api.tcgdex.net/v2/' + lang + '/cards/' + encodeURIComponent(id), signal);
    if (card.id?.toLowerCase() !== id.toLowerCase()) throw new Error('Unknown card');
    const product = tcgProductId(card);
    const conditions = async () => {
      if (directTcg) {
        const direct = await tcgConditions(product, signal).catch(() => unavailable);
        if (direct.status === 'ready') return direct;
      }
      return trackingConditions(product, signal);
    };
    const [tcg, ebay] = await Promise.all([
      grade || lang !== 'en' || transactions === '1' ? disabled : conditions().catch(() => unavailable),
      ebayListings(card, lang, grade, signal).catch(() => ({ sold: unavailable, active: unavailable }))
    ]);
    res.setHeader('Cache-Control', [tcg, ebay.sold, ebay.active].some(source => source.status === 'unavailable') ?
      'no-store' : 'public, max-age=0, s-maxage=60');
    return res.json({ tcg, ebay });
  } catch {
    return res.status(502).json({ error: 'Card pricing lookup unavailable' });
  }
}
