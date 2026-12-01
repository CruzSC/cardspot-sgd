export const catalog = 'https://api.tcgdex.net/v2';
export const sample = {
  id: 'swsh7-215', name: 'Umbreon VMAX', localId: '215',
  set: { id: 'swsh7', name: 'Evolving Skies', cardCount: { official: 203 } },
  variants_detailed: [{ thirdParty: { tcgplayer: 246723 } }]
};
export const rawConditions = ['Near Mint', 'Lightly Played', 'Moderately Played', 'Heavily Played', 'Damaged'];

export function tcgProductId(card) {
  return Object.values(card.pricing?.tcgplayer ?? {}).find(value => value?.productId)?.productId ??
    card.variants_detailed?.find(variant => variant.thirdParty?.tcgplayer)?.thirdParty.tcgplayer;
}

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
  if (card.id === sample.id) return './umbreon-vmax.webp';
  let url;
  try { url = card.image && new URL(card.image); } catch { return ''; }
  return url?.hostname === 'assets.tcgdex.net' && url.protocol === 'https:' ? url.href + '/' + quality + '.webp' : '';
}

export function ebayKeywords(card, lang, grade = '') {
  const number = collectorNumber(card);
  const set = card.set?.id || card.id.slice(0, -(String(card.localId).length + 1));
  const englishSet = set.toLowerCase() === 'sv03.5' ? 'Scarlet & Violet 151' : cardSet(card);
  const query = lang === 'ja' ? ['Pokemon', 'Japanese', set, number] : [card.name, englishSet, number];
  return [...query, grade === 'Graded' ? '' : grade].filter(Boolean).join(' ');
}

export function marketSources(card, lang, kind, grade) {
  const number = collectorNumber(card);
  const query = [card.name, cardSet(card), number].join(' ');
  const product = tcgProductId(card);
  const ebayCard = ebayKeywords(card, lang, kind === 'slab' ? grade : '');
  const ebayQuery = [ebayCard, kind === 'slab' ? '' : '-PSA -CGC -BGS -SGC -TAG -slab',
    lang === 'en' ? '-Japanese -Korean -Chinese' : '-Korean -Chinese'].join(' ');
  const ebay = {
    id: 'ebay', name: 'eBay', note: 'Completed sales and current seller listings',
    linkText: 'Open eBay sold listings',
    activeUrl: 'https://www.ebay.com/sch/i.html?' + new URLSearchParams({
      _nkw: ebayQuery, _sacat: '183454', LH_ItemCondition: kind === 'slab' ? '2750' : '4000'
    }),
    url: 'https://www.ebay.com/sch/i.html?' + new URLSearchParams({
      _nkw: ebayQuery, _sacat: '183454', LH_ItemCondition: kind === 'slab' ? '2750' : '4000',
      LH_Sold: '1', LH_Complete: '1', _sop: '13'
    })
  };
  const snkr = { id: 'snkr', name: 'SNKRDUNK', note: 'Open the card to view sales history (売買履歴) and active listings (出品一覧)',
    linkText: 'Find this card on SNKRDUNK',
    url: 'https://snkrdunk.com/search?keywords=' + encodeURIComponent((card.set?.id || '') + ' ' + number) };
  if (kind === 'slab') {
    return [
      ...(lang === 'ja' ? [snkr] : []),
      ebay,
      { id: 'alt', name: 'Alt', note: 'Graded-card market data', url: 'https://alt.xyz/', lookup: ebayCard },
      { id: 'ladder', name: 'Card Ladder', note: 'Sales history · Pro access may apply', url: 'https://app.cardladder.com/sales-history', lookup: ebayCard }
    ];
  }
  if (lang === 'ja') {
    return [
      snkr,
      ebay,
      { id: 'yyt', name: 'YYT / Yuyutei', note: 'Japanese shop asking prices', url: 'https://yuyu-tei.jp/sell/poc/s/search?search_word=' + encodeURIComponent(number) }
    ];
  }
  return [
    { id: 'tcg', name: 'TCGplayer', note: 'Listings and completed sales by condition',
      linkText: product ? 'Open TCGplayer listings and sales' : 'Find this card on TCGplayer',
      url: product ? 'https://www.tcgplayer.com/product/' + product : 'https://www.tcgplayer.com/search/pokemon/product?q=' + encodeURIComponent(query) },
    ebay
  ];
}

export function tcgPrices(card) {
  const { unit, updated, ...prices } = card.pricing?.tcgplayer ?? {};
  const variants = Object.entries(prices).flatMap(([variant, values]) => {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return [];
    const amount = values.marketPrice;
    return [{ label: printingLabel(variant), market: amount > 0 && Number.isFinite(amount) ? { amount, currency: unit || 'USD' } : null }];
  });
  return { variants, updated: typeof updated === 'string' ? updated.slice(0, 10) : '' };
}

export function printingLabel(value) {
  const labels = {
    normal: 'Normal', holofoil: 'Holofoil', holo: 'Holofoil', reverseholo: 'Reverse Holofoil',
    reverseholofoil: 'Reverse Holofoil', firstedition: '1st Edition', '1stedition': '1st Edition',
    firsteditionholofoil: '1st Edition Holofoil', '1steditionholofoil': '1st Edition Holofoil',
    unlimited: 'Unlimited', unlimitedholofoil: 'Unlimited Holofoil'
  };
  const key = value.toLowerCase().replace(/[-_\s]/g, '');
  return Object.hasOwn(labels, key) ? labels[key] : value;
}
