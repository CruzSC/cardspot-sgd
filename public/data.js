export const catalog = 'https://api.tcgdex.net/v2';
export const sample = {
  id: 'sv03.5-199', name: 'Charizard ex', localId: '199', image: '',
  set: { name: '151', cardCount: { official: 165 } }
};

export async function withRequestTimeout(ms, request, parentSignal) {
  const control = new AbortController();
  const abort = () => control.abort();
  if (parentSignal?.aborted) abort();
  else parentSignal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, ms);
  try {
    return await request(control.signal);
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', abort);
  }
}

export function parseQuery(text) {
  const clean = text.trim().normalize('NFKC');
  const full = clean.match(/\b([BGR])\s*\/\s*(RGB)\b/i) || clean.match(/\b([A-Z]{0,5}\d{1,4})\s*\/\s*([A-Z]{0,5}\d{1,4}|[A-Z]{1,4}-P)\b/i);
  const number = full?.[1].toUpperCase() ?? (/^[A-Z]{0,5}\d{1,4}$/i.test(clean) ? clean : '');
  const name = full ? clean.replace(full[0], '').trim() : number ? '' : clean;
  return { number, denominator: full?.[2].toUpperCase() ?? '', name };
}

function cardSet(card) {
  return card.set?.name || card.id.slice(0, card.id.lastIndexOf('-')).toUpperCase();
}

export function collectorNumber(card) {
  if (/^[BGR]$/i.test(card.localId) && (/^(30th|m6a)-/i.test(card.id) || /rgb/i.test(card.rarity || ''))) {
    return card.localId.toUpperCase() + '/RGB';
  }
  return card.denominator || card.set?.cardCount?.official
    ? card.localId + '/' + (card.denominator || card.set.cardCount.official)
    : card.localId;
}

export function identityText(card, lang) {
  return [cardSet(card), collectorNumber(card), lang === 'ja' ? 'Japanese' : 'English'].join(' · ');
}

export function artUrl(card, quality = 'low') {
  if (card.id === sample.id) return './charizard.webp';
  let url;
  try { url = card.image && new URL(card.image); } catch { return ''; }
  return url?.hostname === 'assets.tcgdex.net' && url.protocol === 'https:' ? url.href + '/' + quality + '.webp' : '';
}

export function marketSources(card, lang, kind, grade) {
  const number = collectorNumber(card);
  const query = [card.name, cardSet(card), number].join(' ');
  const product = Object.values(card.pricing?.tcgplayer ?? {}).find(value => value?.productId)?.productId;
  if (kind === 'slab') {
    const gradedQuery = [query, grade, lang === 'ja' ? 'Japanese' : 'English'].filter(Boolean).join(' ');
    return [
      { id: 'ebay', name: 'eBay', note: 'Sold and completed listings', url: 'https://www.ebay.com/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=' + encodeURIComponent(gradedQuery) },
      { id: 'alt', name: 'Alt', note: 'Graded-card market data', url: 'https://alt.xyz/', lookup: gradedQuery },
      { id: 'ladder', name: 'Card Ladder', note: 'Sales history · Pro access may apply', url: 'https://app.cardladder.com/sales-history', lookup: gradedQuery }
    ];
  }
  if (lang === 'ja') {
    return [
      { id: 'yyt', name: 'YYT / Yuyutei', note: 'Japanese shop prices', url: 'https://yuyu-tei.jp/sell/poc/s/search?search_word=' + encodeURIComponent(number) },
      { id: 'snkr', name: 'SNKRDUNK', note: 'Japanese marketplace', url: 'https://snkrdunk.com/search?keywords=' + encodeURIComponent(card.name + ' ' + number) }
    ];
  }
  return [
    { id: 'tcg', name: 'TCGplayer', note: 'Market prices via TCGdex', url: product ? 'https://www.tcgplayer.com/product/' + product : 'https://www.tcgplayer.com/search/pokemon/product?q=' + encodeURIComponent(query) },
    { id: 'pc', name: 'PriceCharting', note: 'Sold-based price guide', url: 'https://www.pricecharting.com/search-products?type=prices&q=' + encodeURIComponent(query) }
  ];
}

export function tcgPrices(card) {
  return Object.entries(card.pricing?.tcgplayer ?? {}).flatMap(([variant, value]) => {
    if (!Number.isFinite(value?.marketPrice) || value.marketPrice <= 0) return [];
    const label = { holofoil: 'Holofoil', reverseHolofoil: 'Reverse holofoil', normal: 'Normal', firstEditionHolofoil: '1st edition holofoil' }[variant] || variant;
    return [{ label, amount: value.marketPrice, currency: card.pricing.tcgplayer.unit || 'USD' }];
  });
}
