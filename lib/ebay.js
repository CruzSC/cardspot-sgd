import { collectorNumber, ebayKeywords } from '../public/data.js';

const host = 'https://api.ebay.com';
const category = '183454';
const scopes = new Map();
const missing = { status: 'no-match' };
const unavailable = { status: 'unavailable' };

export const ebayConfigured = () => Boolean(process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET);

async function ebayToken(scope) {
  const saved = scopes.get(scope);
  if (saved?.pending || saved?.expires > Date.now()) return saved.promise;
  const credentials = Buffer.from(process.env.EBAY_CLIENT_ID + ':' + process.env.EBAY_CLIENT_SECRET).toString('base64');
  const entry = { pending: true };
  entry.promise = fetch(host + '/identity/v1/oauth2/token', {
    method: 'POST', signal: AbortSignal.timeout(3500), redirect: 'error',
    headers: { authorization: 'Basic ' + credentials, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' + scope })
  }).then(async response => {
    if (!response.ok) throw new Error('eBay credentials or scope unavailable');
    const data = await response.json();
    if (typeof data.access_token !== 'string' || !data.access_token) throw new Error('Missing eBay token');
    entry.expires = Date.now() + Math.max(0, Number(data.expires_in) - 60) * 1000;
    entry.pending = false;
    return data.access_token;
  }).catch(error => {
    scopes.delete(scope);
    throw error;
  });
  scopes.set(scope, entry);
  return entry.promise;
}

const compact = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const cardNumberKey = text => text.toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, '$1');
const graderPattern = /\b(PSA|CGC|BGS|SGC|TAG|ACE|ARS)\s*(\d{1,2}(?:\.5)?|Authentic)\b/i;

function listingPrice(item, card, lang, grade, sold) {
  const title = String(item.title ?? '').normalize('NFKC');
  if (!title || /\b(?:lot of|bundle|reprint|proxy|replica|digital|jumbo)\b/i.test(title)) return null;
  const [number, total] = collectorNumber(card).split('/');
  const printed = [...title.matchAll(/\b([a-z]*\d+|[bgr])\s*\/\s*([a-z]*\d+|rgb|[a-z]+-p)\b/gi)];
  if (!total || !printed.some(([, n, d]) => cardNumberKey(n) === cardNumberKey(number) && cardNumberKey(d) === cardNumberKey(total))) return null;
  const foreign = /\b(?:Korean|Chinese|French|German|Spanish|Italian|Portuguese)\b/i.test(title);
  const japanese = /\b(?:Japanese|JPN|JP|Japan)\b|[\p{Script=Katakana}\p{Script=Hiragana}]/iu.test(title);
  if (foreign || (lang === 'ja' ? !japanese : japanese || !compact(title).includes(compact(card.name)))) return null;
  const grading = title.match(graderPattern);
  const condition = typeof item.condition === 'string' ? item.condition : '';
  if (grade ? (!grading || (grading[1].toUpperCase() + ' ' + grading[2]).toLowerCase() !== grade.toLowerCase()) :
    (grading || /\bgraded\b/i.test(condition.replace(/\bungraded\b/gi, '')))) return null;
  if (grade && /\b(?:Pristine|Black Label)\b/i.test(title)) return null;
  const price = sold ? item.lastSoldPrice : item.price;
  const amount = Number(price?.value);
  const date = sold && Number.isFinite(Date.parse(item.lastSoldDate)) ? item.lastSoldDate : '';
  if (!(amount > 0 && Number.isFinite(amount)) || !/^[A-Z]{3}$/.test(price?.currency ?? '') ||
    (sold && !date) || !/^https:\/\/(?:www\.)?ebay\.com\/itm\/(?:[^/?#]+\/)?\d+(?:[?#].*)?$/.test(item.itemWebUrl ?? '')) return null;
  const label = [sold ? 'Recent completed sale' : 'Active asking price', grade || condition || 'Ungraded', date.slice(0, 10)].filter(Boolean).join(' · ');
  return { amount, currency: price.currency, label, url: item.itemWebUrl, title, date };
}

export async function ebayListings(card, lang, grade, signal) {
  if (!ebayConfigured()) return { status: 'not-configured' };
  const lookup = async sold => {
    const token = await ebayToken(sold ? '/buy.marketplace.insights' : '');
    const keywords = ebayKeywords(card, lang, grade).slice(0, 100);
    const q = sold ? keywords.replace(/\s+/g, ',') : keywords;
    const query = new URLSearchParams({ q, category_ids: category, limit: '30' });
    const path = sold ? '/buy/marketplace_insights/v1_beta/item_sales/search' : '/buy/browse/v1/item_summary/search';
    if (!sold) query.set('filter', 'buyingOptions:{FIXED_PRICE}');
    const response = await fetch(host + path + '?' + query, {
      signal, redirect: 'error', headers: { authorization: 'Bearer ' + token, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' }
    });
    if (!response.ok) throw new Error('eBay listings unavailable');
    const data = await response.json();
    return (sold ? data.itemSales ?? [] : data.itemSummaries ?? [])
      .map(item => listingPrice(item, card, lang, grade, sold)).filter(Boolean);
  };
  const [active, sold] = await Promise.allSettled([
    lookup(false),
    process.env.EBAY_MARKETPLACE_INSIGHTS === '1' ? lookup(true) : []
  ]);
  const price = sold.value?.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
  const listings = active.value?.slice(0, 3) ?? [];
  if (price || listings.length) return { status: 'ready', price, listings };
  return active.status === 'rejected' ? unavailable : missing;
}
