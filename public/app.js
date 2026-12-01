import { catalog, sample, parseQuery, collectorNumber, identityText, artUrl, marketSources, printingLabel, rawConditions, tcgPrices, withRequestTimeout } from './data.js';
import { readCard, rankByArtwork } from './recognition.js';
import { cardFrames } from './card-frame.js';
import { adjustCorner, bounds, canvasFrom, decodePhoto, guideCorners, rectifyPhoto, rotatePhoto, scanAsset, validCorners } from './photo-tools.js';
import { updateWalkthrough } from './walkthrough.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const format = (amount, currency = 'SGD') => new Intl.NumberFormat('en-SG', { style: 'currency', currency, currencyDisplay: 'code' }).format(amount);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem('cardspot:' + key)) ?? fallback; }
  catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem('cardspot:' + key, JSON.stringify(value)); return true; }
  catch { return false; }
}
async function json(url, signal) {
  if (!signal) return withRequestTimeout(10000, signal => json(url, signal));
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}

let lang = 'en';
let kind = 'raw';
let grade = { company: 'PSA', score: '10' };
let card = sample;
let example = true;
let notes = read('notes', {});
let sales = read('sales', {});
let collection = read('collection', []);
let rates = read('rates', {});
let pending = {};
let searchControl;
let selectedPhoto;
let photoRevision = 0;
let stream;
let ocrScript;
const quotes = new Map();
const marketQuotes = new Map();

function status(selector, message) {
  const element = $(selector);
  element.textContent = message;
  element.hidden = !message;
}
function clearSearch() {
  searchControl?.abort();
  $('#retry-photo').disabled = false;
  $('#matches').hidden = true;
  status('#search-status', '');
}
const pages = ['how-it-works', 'scan', 'collection'];
function tabs(tab, updateLocation = true) {
  const changed = $('#' + tab).hidden;
  for (const key of pages) $('#' + key).hidden = key !== tab;
  for (const button of $$('[data-tab]')) {
    const active = button.dataset.tab === tab;
    button.setAttribute('aria-pressed', active);
    button.classList.toggle('active', active);
  }
  if (updateLocation && location.hash !== '#' + tab) history.pushState(null, '', '#' + tab);
  if (tab === 'collection') renderCollection();
  if (changed) window.scrollTo(0, 0);
  if (tab === 'how-it-works') updateWalkthrough();
}
for (const button of $$('[data-tab]')) button.onclick = () => tabs(button.dataset.tab);
for (const button of $$('[data-launch]')) button.onclick = () => {
  const tab = button.dataset.launch;
  tabs(tab);
  $('[data-tab="' + tab + '"]').focus({ preventScroll: true });
};

function openLinkedPage() {
  const tab = location.hash.slice(1);
  tabs(pages.includes(tab) ? tab : 'how-it-works', false);
}
window.addEventListener('hashchange', openLinkedPage);
openLinkedPage();

function setLang(value) {
  if (lang === value) return;
  lang = value;
  photoRevision++;
  card = null;
  example = false;
  clearSearch();
  status('#scan-status', '');
  $('#query').placeholder = lang === 'ja' ? 'e.g. リザードンex 201/165' : 'e.g. Charizard ex 199/165';
  for (const button of $$('[data-lang]')) button.setAttribute('aria-pressed', button.dataset.lang === lang);
  renderResult();
}
function setKind(value) {
  kind = value;
  for (const button of $$('[data-kind]')) button.setAttribute('aria-pressed', button.dataset.kind === kind);
  $('#raw-scanners').hidden = kind === 'slab';
  $('#slab-scanners').hidden = kind !== 'slab';
  renderResult();
}
for (const button of $$('[data-lang]')) button.onclick = () => setLang(button.dataset.lang);
for (const button of $$('[data-kind]')) button.onclick = () => setKind(button.dataset.kind);

function image(card, alt = '', css = '') {
  const url = artUrl(card);
  return url ? '<img class="' + css + '" src="' + escape(url) + '" alt="' + escape(alt) + '">' : '';
}

function rateFor(currency) {
  if (currency === 'SGD') return { rate: 1 };
  if (rates[currency]?.rate && Date.now() - rates[currency].checked < 86400000) return rates[currency];
  if (!pending[currency]) {
    pending[currency] = json('https://api.frankfurter.dev/v2/rate/' + currency + '/SGD').then(rate => {
      if (!Number.isFinite(rate.rate) || rate.rate <= 0) throw new Error('Invalid exchange rate');
      rates[currency] = { ...rate, checked: Date.now() };
      write('rates', rates);
    }).catch(() => {}).finally(() => {
      pending[currency] = null;
      refreshValues();
    });
  }
  return rates[currency];
}
function priceMarkup(price) {
  const quote = rates[price.currency];
  const sgd = price.currency === 'SGD' ? price.amount : quote?.rate ? price.amount * quote.rate : null;
  return '<b>' + (sgd !== null ? escape(format(sgd)) : pending[price.currency] ? 'Converting to SGD…' : 'SGD rate unavailable') + '</b>' +
    (price.currency === 'SGD' ? '' : '<div class="meta">' + escape(format(price.amount, price.currency)) +
     (quote?.date ? ' · FX ' + escape(quote.date) : '') + '</div>');
}
function refreshValues() {
  for (const element of $$('[data-amount]')) {
    element.innerHTML = priceMarkup({ amount: Number(element.dataset.amount), currency: element.dataset.currency });
  }
}
function priceNode(price) {
  rateFor(price.currency);
  return '<div data-amount="' + price.amount + '" data-currency="' + escape(price.currency) + '">' + priceMarkup(price) + '</div>';
}
function itemKey() {
  return [lang, card.id, kind, kind === 'slab' ? grade.company + ' ' + grade.score : ''].join('|');
}
function options(values, current) {
  return values.map(value => '<option' + (value === current ? ' selected' : '') + '>' + escape(value) + '</option>').join('');
}
function currentQuotes() {
  if (lang === 'en') {
    const key = itemKey();
    if (!marketQuotes.has(key)) {
      const query = new URLSearchParams({ id: card.id });
      if (kind === 'slab') query.set('grade', grade.company + ' ' + grade.score);
      marketQuotes.set(key, { loading: true });
      json('./api/market-prices?' + query).then(result => {
        marketQuotes.set(key, result);
      }).catch(() => {
        const failed = { status: 'unavailable' };
        marketQuotes.set(key, { tcg: failed, pc: failed });
      }).finally(() => { if (card && itemKey() === key) renderResult(); });
    }
    return marketQuotes.get(key);
  }
  if (lang !== 'ja' || kind !== 'raw' || !card.set?.id || !collectorNumber(card).includes('/')) return null;
  if (!quotes.has(card.id)) {
    const id = card.id;
    const query = new URLSearchParams({ name: card.name, set: card.set.id, number: collectorNumber(card) });
    quotes.set(id, { loading: true });
    json('./api/japanese-prices?' + query).then(result => {
      quotes.set(id, result);
    }).catch(() => {
      quotes.set(id, { yyt: { unavailable: true }, snkr: { unavailable: true } });
    }).finally(() => { if (card?.id === id && lang === 'ja' && kind === 'raw') renderResult(); });
  }
  return quotes.get(card.id);
}
function tcgPriceDetails({ variants, updated }, live, key) {
  const rows = live?.tcg?.rows ?? [];
  const entries = sales[key]?.tcg ?? [];
  const printings = new Map(variants.map(variant => [variant.label, variant.market]));
  for (const { printing } of [...rows, ...entries]) {
    if (printing && !printings.has(printingLabel(printing))) printings.set(printingLabel(printing), null);
  }
  if (!printings.size) printings.set('', null);
  const blank = '<span class="meta">—</span>';
  const markup = [...printings].map(([label, market]) => {
    const priced = rows.filter(row => row.printing === label);
    const saved = entries.filter(sale => (sale.printing ? printingLabel(sale.printing) : '') === label)
      .reverse().sort((a, b) => b.date.localeCompare(a.date));
    const table = rawConditions.map(condition => {
      const price = priced.find(row => row.condition === condition);
      const sale = saved.find(row => row.condition === condition);
      return '<tr><th scope="row">' + condition + '</th><td>' + (price ? priceNode(price) : blank) +
        '</td><td>' + (sale ? priceNode(sale) + '<time class="meta" datetime="' + escape(sale.date) + '">' +
          escape(sale.date) + '</time>' : blank) + '</td></tr>';
    }).join('');
    return '<section class="printing-prices"><h4>' + escape(label || 'Card condition') + '</h4>' +
      '<table class="condition-prices" aria-label="' + escape(label ? label + ' condition prices' : 'Condition prices') +
      '"><thead><tr><th scope="col">Condition</th><th scope="col">Market price</th><th scope="col">Last saved sale</th></tr></thead><tbody>' +
      table + '</tbody></table>' +
      (market && !priced.length ? '<div class="printing-market"><span class="meta">Printing market price · condition unspecified' +
        (updated ? ' · ' + escape(updated) : '') + '</span>' + priceNode(market) + '</div>' : '') + '</section>';
  }).join('');
  const availability = live?.loading ? 'Checking condition prices…' :
    live?.tcg?.status === 'unavailable' ? 'Condition prices are temporarily unavailable.' :
    live?.tcg?.status === 'ready' ? 'Market prices are from TCGplayer. Saved sales are your records.' :
    'Condition market prices are unavailable in CardSpot. Open TCGplayer for its latest sales.';
  return { details: '<div class="price-details">' + markup + '<p class="meta price-note">' + availability + '</p></div>',
    variants: [...printings.keys()].filter(Boolean).map(label => ({ label })) };
}

function soldComparisons(source, key, variants) {
  const entries = sales[key]?.[source.id] ?? [];
  const rows = entries.map((sale, index) => ({ sale, index })).sort((a, b) =>
    b.sale.date.localeCompare(a.sale.date) || b.index - a.index);
  const list = rows.length ? '<ul class="sale-list">' + rows.map(({ sale, index }) =>
    '<li><div><strong>' + escape(sale.condition) + '</strong><div class="meta">' +
    escape([sale.printing || (source.id === 'tcg' ? 'Printing unspecified' : ''), sale.date].filter(Boolean).join(' · ')) + '</div></div>' + priceNode(sale) +
    '<button class="outline" type="button" data-remove-sale="' + source.id + '" data-sale-index="' + index +
    '" aria-label="Remove ' + escape(source.name + ' sale from ' + sale.date) + '">Remove</button></li>'
  ).join('') + '</ul>' : '';
  const printings = [...new Set(variants.map(variant => variant.label))];
  const conditions = source.id === 'pc' ? ['Ungraded (condition unspecified)', ...rawConditions] : rawConditions;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore', dateStyle: 'short' }).format(new Date());
  return '<div class="sale-comparisons">' +
    (list ? '<h4>Saved sales</h4>' + list : '') +
    '<details class="manual"><summary>Record a completed ' + escape(source.name) + ' sale</summary>' +
    '<form class="sale-form" data-sale="' + source.id + '">' +
    (kind === 'raw' ? '<label>Condition<select name="condition">' + options(conditions, conditions[0]) + '</select></label>' : '') +
    (source.id === 'tcg' && printings.length
      ? '<label>Printing<select name="printing">' + options(printings, printings[0]) + '</select></label>' : '') +
    '<label>Sale date<input type="date" name="date" max="' + today + '" required></label>' +
    '<label>Sale price<input type="number" name="amount" min="0.01" max="10000000" step="0.01" inputmode="decimal" required></label>' +
    '<label>Original currency<select name="currency">' + options(['USD', 'JPY', 'SGD'], 'USD') + '</select></label>' +
    '<button class="outline">Save sale</button></form></details></div>';
}

function sourceRow(source, key, live) {
  const savedPrice = notes[key]?.[source.id];
  const quote = live?.[source.id];
  const tcg = source.id === 'tcg' ? tcgPriceDetails(tcgPrices(card), live, key) : null;
  const details = tcg?.details ?? '';
  const manual = savedPrice ? { ...savedPrice, label: 'Manual entry' } : null;
  const price = source.id === 'pc' ? quote?.price ?? manual : manual ?? quote?.price;
  const checking = live?.loading && ['tcg', 'pc', 'yyt', 'snkr'].includes(source.id);
  const value = price ? '<div><span class="meta">' + escape(price.label) + '</span>' + priceNode(price) + '</div>' :
    '<span class="meta">' + (checking ? 'Checking…' :
      quote?.unavailable || quote?.status === 'unavailable' ? 'Source unavailable' :
      quote?.status === 'grade-unavailable' ? 'Open guide for this grade' :
      quote?.status === 'not-configured' ? 'Live pricing requires licensed API access' :
      quote ? 'No exact price found' : 'Open source for pricing') + '</span>';
  return '<div class="source"><div><strong>' + escape(source.name) + '</strong><div class="meta">' + escape(source.note) +
    '</div><a target="_blank" rel="noopener noreferrer" href="' + escape(quote?.price?.url || source.url) + '">' +
    escape(source.linkText || 'Open ' + source.name) + '</a>' +
    (source.lookup ? '<button type="button" class="copy quiet" data-lookup="' + escape(source.lookup) + '">Copy search</button>' : '') +
    '</div>' + (price || !details ? '<div class="value">' + value + '</div>' : '') + '</div>' + details +
    (source.id === 'tcg' || source.id === 'pc' ? soldComparisons(source, key, tcg?.variants ?? []) : '') +
    '<details class="manual"><summary>' + (savedPrice ? 'Edit' : 'Enter') + ' ' + escape(source.name) + ' price</summary>' +
    '<form data-note="' + source.id + '"><input type="number" min="0.01" max="10000000" step="0.01" inputmode="decimal" required aria-label="' + escape(source.name) + ' price" placeholder="Amount" value="' + (savedPrice?.amount ?? '') + '">' +
    '<select aria-label="Original currency">' + options(['USD', 'JPY', 'SGD'], savedPrice?.currency || (lang === 'ja' && kind === 'raw' ? 'JPY' : 'USD')) +
    '</select><button class="outline">Save price</button></form>' +
    (savedPrice ? '<button class="outline remove-note" data-remove-note="' + source.id + '">Remove price</button>' : '') + '</details>';
}

function renderResult() {
  const view = $('#result');
  $('#result-label').textContent = example ? 'Example card' : card ? 'Selected card' : 'No card selected';
  if (!card) {
    view.innerHTML = '<p class="meta">Scan a photo or search the catalog to compare prices.</p>';
    return;
  }
  const key = itemKey();
  const gradeLabel = grade.company + ' ' + grade.score;
  const live = currentQuotes();
  const sources = marketSources(card, lang, kind, gradeLabel);
  const gradePickers = kind === 'slab' ? '<div class="grade-row"><label for="company">Grader</label><select id="company">' +
    options(['PSA','CGC','BGS','SGC','TAG','ACE','Other'], grade.company) + '</select><label for="score">Grade</label><select id="score">' +
    options(['10','9.5','9','8.5','8','7.5','7','6.5','6','5.5','5','4.5','4','3.5','3','2.5','2','1.5','1','Authentic'], grade.score) + '</select></div>' : '';
  view.innerHTML = '<div class="identity">' + image(card, card.name, 'art') + '<div><h3>' + escape(card.name) + '</h3><p class="meta">' +
    escape(identityText(card, lang)) + '</p><p class="meta">' + escape(kind === 'slab' ? gradeLabel : 'Raw card') + '</p></div></div>' +
    '<div class="result-body"><h3>' + (kind === 'slab' ? 'Graded comps' : 'Raw prices') + '</h3>' + gradePickers +
    sources.map(source => sourceRow(source, key, live)).join('') + '<p class="status" id="note-status" role="status" hidden></p>' +
    '<button class="primary" id="save">' + (collection.some(item => item.key === key) ? 'Saved in collection' : 'Save to collection') + '</button>' +
    '<p class="status" id="save-status" role="status" hidden></p></div>';
  if (kind === 'slab') {
    $('#company').onchange = event => { grade.company = event.target.value; renderResult(); $('#company').focus(); };
    $('#score').onchange = event => { grade.score = event.target.value; renderResult(); $('#score').focus(); };
  }
  for (const button of $$('[data-lookup]')) button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.lookup);
      button.textContent = 'Copied';
    } catch {
      status('#note-status', 'Copy this search: ' + button.dataset.lookup);
    }
  };
  for (const form of $$('[data-note]')) form.onsubmit = event => {
    event.preventDefault();
    const amount = form.querySelector('input').valueAsNumber;
    const currency = form.querySelector('select').value;
    if (!Number.isFinite(amount) || amount <= 0) return;
    const next = { ...notes, [key]: { ...notes[key], [form.dataset.note]: { amount, currency } } };
    if (!write('notes', next)) return status('#note-status', 'This browser could not save the price.');
    notes = next;
    renderResult();
    status('#note-status', 'Price saved.');
  };
  for (const form of $$('[data-sale]')) form.onsubmit = event => {
    event.preventDefault();
    const source = form.dataset.sale;
    const { amount, date, currency, condition, printing } = form.elements;
    const sale = {
      amount: amount.valueAsNumber, date: date.value, currency: currency.value,
      condition: condition?.value || gradeLabel, printing: printing?.value || ''
    };
    const next = {
      ...sales,
      [key]: { ...sales[key], [source]: [...(sales[key]?.[source] ?? []), sale] }
    };
    if (!write('sales', next)) return status('#note-status', 'This browser could not save the sale.');
    sales = next;
    renderResult();
    $(`[data-sale="${source}"]`).previousElementSibling.focus();
    status('#note-status', 'Sale saved.');
  };
  for (const button of $$('[data-remove-sale]')) button.onclick = () => {
    const source = button.dataset.removeSale;
    const index = Number(button.dataset.saleIndex);
    const next = {
      ...sales,
      [key]: { ...sales[key], [source]: sales[key][source].filter((_, i) => i !== index) }
    };
    if (!write('sales', next)) return status('#note-status', 'This browser could not remove the sale.');
    sales = next;
    renderResult();
    $(`[data-sale="${source}"]`).previousElementSibling.focus();
    status('#note-status', 'Sale removed.');
  };
  for (const button of $$('[data-remove-note]')) button.onclick = () => {
    const current = { ...notes[key] };
    delete current[button.dataset.removeNote];
    const next = { ...notes, [key]: current };
    if (!write('notes', next)) return status('#note-status', 'This browser could not remove the price.');
    notes = next;
    renderResult();
    status('#note-status', 'Price removed.');
  };
  $('#save').onclick = () => {
    if (collection.some(item => item.key === key)) {
      tabs('collection');
      return;
    }
    const next = [{ key, card, lang, kind, grade: { ...grade } }, ...collection];
    if (!write('collection', next)) return status('#save-status', 'This browser could not save the card.');
    collection = next;
    $('#save').textContent = 'Saved in collection';
    status('#save-status', 'Card saved in this browser.');
  };
}

function renderCollection() {
  $('#collection-count').textContent = collection.length + (collection.length === 1 ? ' card' : ' cards');
  const list = $('#saved');
  list.innerHTML = collection.length ? collection.map(item => '<article class="saved-row"><div class="saved-art">' + image(item.card) + '</div>' +
    '<div class="saved-card-info"><h3>' + escape(item.card.name) + '</h3><p class="meta">' + escape(identityText(item.card, item.lang)) + ' · ' +
    escape(item.kind === 'slab' ? item.grade.company + ' ' + item.grade.score : 'Raw') + '</p></div>' +
    '<div class="saved-actions"><button class="outline" data-open="' + escape(item.key) + '">Open</button>' +
    '<button class="outline" data-remove="' + escape(item.key) + '">Remove</button></div></article>').join('')
    : '<p class="meta">Saved cards will appear here.</p>';
  for (const button of $$('[data-open]')) button.onclick = () => {
    const item = collection.find(entry => entry.key === button.dataset.open);
    setLang(item.lang);
    grade = { ...item.grade };
    card = item.card;
    example = false;
    clearSearch();
    setKind(item.kind);
    tabs('scan');
    $('#result-title').scrollIntoView({ block: 'center' });
    refreshCard(card, lang);
  };
  for (const button of $$('[data-remove]')) button.onclick = () => {
    const next = collection.filter(item => item.key !== button.dataset.remove);
    if (!write('collection', next)) return;
    collection = next;
    renderCollection();
    renderResult();
  };
}

async function refreshCard(selected, language) {
  try {
    const details = await json(catalog + '/' + language + '/cards/' + encodeURIComponent(selected.id));
    if (card === selected && lang === language) {
      card = details;
      renderResult();
    }
  } catch { /* The selected card remains visible with its original details. */ }
}

async function catalogMatches(parsed, language, signal, limit) {
  const params = new URLSearchParams({ 'pagination:itemsPerPage': String(limit) });
  if (parsed.name) params.set('name', parsed.name);
  if (parsed.number) {
    const plain = parsed.number.replace(/^0+(?=\d)/, '');
    const numbers = parsed.number.includes('|') ? parsed.number : [...new Set([parsed.number, plain, plain.padStart(3, '0'), '0' + plain])].join('|');
    params.set('localId', 'eq:' + numbers);
  }
  const matches = await json(catalog + '/' + language + '/cards?' + params, signal);
  return Array.isArray(matches) ? matches.filter(match => match.image) : [];
}

function showCandidates(matches, likely = false) {
  const candidates = matches.slice(0, 30);
  status('#search-status', likely ? 'Likely artwork match. Confirm its printing below.' :
    candidates.length === 1 ? '1 candidate. Confirm the printing below.' :
      (matches.length > 30 ? 'First 30 candidates. Add the name to narrow the search.' : candidates.length + ' candidates. Check the artwork and set.'));
  $('#candidates').replaceChildren();
  for (const [i, { match, language }] of candidates.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'candidate';
    button.innerHTML = image(match) + '<span><strong>' + escape(match.name) + '</strong><br><span class="meta">' +
      escape(identityText(match, language)) + (likely && i === 0 ? ' · Likely match' : '') + '</span></span>';
    button.onclick = () => {
      setLang(language);
      card = match;
      example = false;
      $('#matches').hidden = true;
      status('#search-status', '');
      renderResult();
      if (matchMedia('(max-width: 760px)').matches) $('#result-title').scrollIntoView({ block: 'center' });
      refreshCard(match, language);
    };
    $('#candidates').append(button);
  }
  $('#matches').hidden = false;
}

const katakanaWord = /^[\p{Script=Katakana}ー]{4,}$/u;

function kanaPrefixes(word) {
  const prefix = word.slice(0, 2);
  const [first, second] = prefix.normalize('NFD').replace(/\p{M}/gu, '');
  const alternatives = [prefix];
  // Reflections can hide the marks that distinguish カ from ガ or ハ from パ.
  for (const mark of ['\u3099', '\u309a']) {
    alternatives.push((first + mark + second).normalize('NFC'), (first + second + mark).normalize('NFC'));
  }
  alternatives.push(first + second);
  return [...new Set(alternatives)].filter(value => !/\p{M}/u.test(value));
}

async function findCatalogCandidates(parsed, language, signal, words = []) {
  const queries = [];
  if (parsed.number || parsed.name) {
    queries.push(catalogMatches(parsed, language, signal, parsed.number ? 100 : 30));
  }
  if (words.length) {
    if (language === 'en' && words.some(word => /^mew$/i.test(word))) {
      queries.push(catalogMatches({ name: 'Mew', number: 'B|G|R' }, language, signal, 20));
    }
    const names = language === 'en'
      ? [...words.map(word => word + ' ex'), ...words]
      : [words[0] + 'ex', ...words, ...words.slice(0, 2)
        .filter(word => katakanaWord.test(word)).flatMap(kanaPrefixes)];
    queries.push(...[...new Set(names)].map(name => catalogMatches({ name }, language, signal, 100)));
  }
  const lists = await Promise.allSettled(queries);
  const results = lists.flatMap(list => list.status === 'fulfilled' ? list.value : []);
  if (!results.length && lists.some(list => list.status === 'rejected')) throw new Error('Catalog request failed');
  if (!results.length && parsed.number && parsed.name) {
    return catalogMatches({ ...parsed, name: '' }, language, signal, 100);
  }
  return [...new Map(results.map(match => [match.id, match])).values()];
}

async function search(raw) {
  clearSearch();
  const parsed = parseQuery(raw);
  if (!parsed.number && !parsed.name) return;
  const control = new AbortController();
  searchControl = control;
  const language = lang;
  status('#search-status', 'Searching the card catalog…');
  try {
    const matches = await withRequestTimeout(11000, signal => findCatalogCandidates(parsed, language, signal), control.signal);
    if (control.signal.aborted) return;
    if (!matches.length) {
      status('#search-status', 'No matches. Try the collector number alone or a shorter name.');
      return;
    }
    showCandidates(matches.map(match => ({ match, language })));
  } catch {
    if (!control.signal.aborted) status('#search-status', 'The catalog did not respond. Try your search again.');
  }
}

function nameEvidence(name, words) {
  const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const foldKana = text => text.normalize('NFD').replace(/[\p{M}ー]/gu, '');
  const title = normalize(name.replace(/\s+-\s+.*$/, '')).replace(/(?:vmax|vstar|gx|ex)$/, '');
  return words.reduce((best, word, index) => {
    const token = normalize(word);
    if (!token) return best;
    if (title === token) return Math.max(best, 17 - 2 * index);
    if (katakanaWord.test(token) && foldKana(title) === foldKana(token)) return Math.max(best, 15 - 2 * index);
    if (katakanaWord.test(token) && title.startsWith(token.slice(0, 2))) return Math.max(best, 7);
    return token.length >= 3 && title.includes(token) ? Math.max(best, 5) : best;
  }, 0);
}

async function findPhotoCandidates(found, canvases, slab, control) {
  const { number, set, languageHint } = found;
  const normalizeNumber = number => number.toUpperCase().replace(/^0+(?=\d)/, '');
  const matches = await withRequestTimeout(11000, async signal => {
    const lists = await Promise.allSettled(['en', 'ja'].map(async language => {
      const words = found.words[language];
      const exact = number && set ? json(catalog + '/' + language + '/cards/' + encodeURIComponent(set + '-' + number), signal)
        .catch(() => null) : null;
      const [lookup, named] = await Promise.allSettled([exact, findCatalogCandidates({ number }, language, signal, words)]);
      const printing = lookup.value;
      if (!printing?.image && named.status === 'rejected') throw named.reason;
      const cards = [...new Map([...(printing?.image ? [printing] : []), ...(named.value ?? [])]
        .map(match => [match.id, match])).values()];
      return cards.map(match => ({
        match, language,
        evidence: nameEvidence(match.name, words) +
          (number && normalizeNumber(match.localId) === normalizeNumber(number) ? 12 : 0) +
          (found.denominator && match.set?.cardCount?.official === Number(found.denominator) ? 5 : 0) +
          (set && match.id.toLowerCase().startsWith(set + '-') ? 24 : 0) +
          (languageHint === language ? 10 : 0)
      }));
    }));
    const candidates = lists.flatMap(list => list.status === 'fulfilled' ? list.value : []);
    if (!candidates.length && lists.some(list => list.status === 'rejected')) throw new Error('Catalog request failed');
    return candidates.sort((a, b) => b.evidence - a.evidence);
  }, control.signal);
  if (!matches.length || control.signal.aborted) return null;
  return rankByArtwork(matches, canvases, slab, control.signal);
}
$('#search-form').onsubmit = event => {
  event.preventDefault();
  photoRevision++;
  status('#scan-status', '');
  card = null;
  example = false;
  renderResult();
  search($('#query').value);
};

function getOcr() {
  if (!ocrScript) {
    ocrScript = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = scanAsset('tesseract.min.js');
      const failed = () => {
        clearTimeout(timeout);
        script.remove();
        reject(new Error('OCR unavailable'));
      };
      const timeout = setTimeout(failed, 20000);
      script.onload = () => {
        clearTimeout(timeout);
        if (window.Tesseract?.createWorker) resolve(window.Tesseract);
        else failed();
      };
      script.onerror = failed;
      document.head.append(script);
    }).catch(error => {
      ocrScript = null;
      throw error;
    });
  }
  return ocrScript;
}

function drawPhoto(target, source, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  target.width = Math.max(1, Math.round(source.width * scale));
  target.height = Math.max(1, Math.round(source.height * scale));
  target.getContext('2d').drawImage(source, 0, 0, target.width, target.height);
}

async function openPhoto(file) {
  if (!file) return;
  const revision = ++photoRevision;
  clearSearch();
  card = null;
  example = false;
  renderResult();
  selectedPhoto = null;
  $('#photo-preview').hidden = true;
  $('#photo-actions').hidden = true;
  $('#viewfinder').hidden = false;
  $('#capture-label').textContent = 'Frame one card';
  $('#capture-hint').textContent = 'English and Japanese are detected automatically.';
  status('#scan-status', 'Opening your photo…');
  let source;
  try {
    source = await decodePhoto(file);
  } catch {
    if (revision === photoRevision) {
      status('#scan-status', 'This photo could not be opened. Try Take photo or upload a JPG or PNG.');
    }
    return;
  }
  if (revision === photoRevision) selectPhoto(source);
}

function selectPhoto(source, corners = null) {
  selectedPhoto = { source, corners, adjusted: null };
  $('#photo-preview').hidden = false;
  $('#viewfinder').hidden = true;
  $('#photo-actions').hidden = false;
  $('#capture-label').textContent = 'Card photo';
  $('#capture-hint').textContent = 'Adjust the corners or rotate the photo if the scan misses.';
  scanPhoto();
}

async function scanPhoto() {
  if (!selectedPhoto) return;
  const { source, corners, adjusted } = selectedPhoto;
  const revision = ++photoRevision;
  const slab = kind === 'slab';
  clearSearch();
  const control = new AbortController();
  searchControl = control;
  $('#retry-photo').disabled = true;
  card = null;
  example = false;
  renderResult();
  status('#scan-status', 'Preparing the scanner…');
  drawPhoto($('#photo-preview'), adjusted ?? source, 480);
  let worker;
  let finished = false;
  let timeout;
  const stopped = new Promise(resolve => control.signal.addEventListener('abort', resolve, { once: true }));
  try {
    const tesseract = await Promise.race([getOcr(), stopped]);
    if (control.signal.aborted) return;
    const canvases = adjusted ? [adjusted] : cardFrames(source, slab);
    if (!adjusted && corners && validCorners(corners)) {
      canvases.splice(canvases.length - 1, 0, rectifyPhoto(source, corners, slab, .045));
    }
    let failOcr;
    const ocrFailure = new Promise((_, reject) => {
      failOcr = reason => reject(new Error(String(reason)));
    });
    timeout = setTimeout(() => failOcr('OCR timed out'), 45000);
    const startup = tesseract.createWorker(slab ? ['eng', 'jpn'] : ['jpn', 'eng'], tesseract.OEM.LSTM_ONLY, {
      workerPath: scanAsset('worker.min.js'),
      corePath: scanAsset(''),
      langPath: scanAsset('').slice(0, -1),
      workerBlobURL: false,
      errorHandler: failOcr
    }).then(instance => {
      if (finished || control.signal.aborted) return instance.terminate();
      worker = instance;
    });
    await Promise.race([startup, ocrFailure, stopped]);
    clearTimeout(timeout);
    if (control.signal.aborted) return;

    let fallback;
    let catalogFailed = false;
    for (const [index, canvas] of canvases.entries()) {
      status('#scan-status', index ? 'Checking another view of the photo…' : 'Reading the card name and collector number…');
      status('#search-status', '');
      timeout = setTimeout(() => failOcr('OCR timed out'), 30000);
      const found = await Promise.race([readCard(worker, canvas, slab), ocrFailure, stopped]);
      clearTimeout(timeout);
      if (control.signal.aborted) return;
      const query = $('#query');
      if (!index && found.number && (!query.value || query.value === query.dataset.photoNumber)) {
        const number = found.denominator ? found.number + '/' + found.denominator : found.number;
        query.value = number;
        query.dataset.photoNumber = number;
      }
      status('#search-status', 'Checking English and Japanese card catalogs…');
      const ranked = await findPhotoCandidates(found, canvases, slab, control).catch(() => {
        catalogFailed = true;
        return null;
      });
      if (revision !== photoRevision || control.signal.aborted) return;
      if (ranked?.plausible) {
        if (found.grade) grade = found.grade;
        showCandidates(ranked.candidates, ranked.likely);
        return status('#scan-status', 'Photo scanned. Confirm the card and its language below.' +
          (slab ? (found.grade ? ' Check the grader and grade against the label.' :
            ' Set the grader and grade using the slab label.') : ''));
      }
      if (ranked?.suggest && (!fallback || ranked.score < fallback.score)) fallback = { ...ranked, grade: found.grade };
    }
    if (fallback) {
      if (fallback.grade) grade = fallback.grade;
      showCandidates(fallback.candidates);
      return status('#scan-status', 'Check the suggested cards below. If none match, adjust the photo and scan again.');
    }
    status('#search-status', '');
    if (catalogFailed) return status('#scan-status', 'The card catalogs did not respond. Use Retry scan to check the same photo again.');
    status('#scan-status', 'No card match. Adjust the photo to the card’s corners, retake it in even light, or look up the name or number.');
  } catch {
    if (revision === photoRevision && !control.signal.aborted) {
      status('#search-status', '');
      status('#scan-status', worker ? 'The scanner could not finish. Try adjusting the photo or searching by name or number.' :
        'The scanner could not start. Use Retry scan or look up the card by name or number.');
    }
  } finally {
    finished = true;
    clearTimeout(timeout);
    if (revision === photoRevision) $('#retry-photo').disabled = false;
    if (worker) await worker.terminate().catch(() => {});
  }
}

for (const id of ['camera', 'upload']) $('#' + id).onchange = event => {
  openPhoto(event.target.files[0]);
  event.target.value = '';
};
$('#upload-button').onclick = () => $('#upload').click();
$('#lookup-button').onclick = () => {
  const query = $('#query');
  query.focus({ preventScroll: true });
  query.scrollIntoView({ block: 'center' });
};
const cameraButton = $('#camera-button');
const cameraDialog = $('#camera-dialog');
const cameraVideo = $('#camera-video');
const captureButton = $('#capture-button');
const cameraGuide = $('#camera-guide');
let cameraRequest = 0;

cameraButton.onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia || !cameraDialog.showModal) return $('#camera').click();
  if (cameraDialog.open) return;
  const request = ++cameraRequest;
  captureButton.disabled = true;
  cameraGuide.classList.toggle('slab', kind === 'slab');
  cameraDialog.showModal();
  status('#camera-status', 'Allow camera access to see the live preview.');
  try {
    const opened = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false
    });
    if (request !== cameraRequest || !cameraDialog.open) {
      opened.getTracks().forEach(track => track.stop());
      return;
    }
    stream = opened;
    cameraVideo.srcObject = stream;
    await cameraVideo.play();
  } catch {
    if (request !== cameraRequest || !cameraDialog.open) return;
    stopCamera();
    status('#camera-status', 'Live camera unavailable. Use phone camera below or upload a photo.');
  }
};

function stopCamera() {
  cameraRequest++;
  stream?.getTracks().forEach(track => track.stop());
  cameraVideo.srcObject = null;
  stream = null;
  captureButton.disabled = true;
}
function dismissCamera() {
  stopCamera();
  cameraDialog.close();
}
cameraVideo.onplaying = () => {
  if (!cameraDialog.open || !stream) return;
  captureButton.disabled = false;
  status('#camera-status', '');
};
$('#close-camera').onclick = dismissCamera;
cameraDialog.onclose = () => {
  if (!cameraDialog.open) stopCamera();
};
$('#native-camera').onclick = () => {
  dismissCamera();
  $('#camera').click();
};
captureButton.onclick = () => {
  if (!cameraDialog.open || !cameraVideo.videoWidth ||
      cameraVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
  const corners = guideCorners(cameraVideo, cameraGuide);
  const frame = canvasFrom(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight);
  dismissCamera();
  selectPhoto(frame, corners);
};

const adjustDialog = $('#adjust-dialog');
const cropImage = $('#crop-image');
const handles = $$('.crop-handle');
let cropSource;
let cropPoints;

function drawPoints() {
  $('#crop-outline').setAttribute('points', cropPoints.map(([x, y]) => x * 100 + ',' + y * 100).join(' '));
  handles.forEach((handle, index) => {
    const [x, y] = cropPoints[index];
    handle.style.left = x * 100 + '%';
    handle.style.top = y * 100 + '%';
  });
}

$('#adjust-photo').onclick = () => {
  if (!selectedPhoto) return;
  cropSource = selectedPhoto.source;
  cropPoints = selectedPhoto.corners ?? bounds(.1, .07, .9, .93);
  drawPhoto(cropImage, cropSource, 850);
  drawPoints();
  adjustDialog.showModal();
};
$('#close-adjust').onclick = () => adjustDialog.close();
$('#rotate-photo').onclick = () => {
  cropSource = rotatePhoto(cropSource);
  cropPoints = [cropPoints[3], ...cropPoints.slice(0, 3)].map(([x, y]) => [1 - y, x]);
  drawPhoto(cropImage, cropSource, 850);
  drawPoints();
};
for (const [index, handle] of handles.entries()) {
  handle.onpointerdown = event => handle.setPointerCapture(event.pointerId);
  handle.onpointermove = event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const box = cropImage.getBoundingClientRect();
    cropPoints = adjustCorner(cropPoints, index, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
    drawPoints();
  };
  handle.onkeydown = event => {
    const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!Object.hasOwn(offsets, event.key)) return;
    event.preventDefault();
    const [dx, dy] = offsets[event.key];
    const step = event.shiftKey ? .04 : .01;
    const [x, y] = cropPoints[index];
    cropPoints = adjustCorner(cropPoints, index, x + dx * step, y + dy * step);
    drawPoints();
  };
}
$('#scan-crop').onclick = () => {
  const adjusted = rectifyPhoto(cropSource, cropPoints, kind === 'slab');
  selectedPhoto = { source: cropSource, corners: cropPoints, adjusted };
  adjustDialog.close();
  scanPhoto();
};
$('#retry-photo').onclick = scanPhoto;
const drop = $('#drop');
drop.ondragover = event => { event.preventDefault(); drop.classList.add('drag'); };
drop.ondragleave = () => drop.classList.remove('drag');
drop.ondrop = event => { event.preventDefault(); drop.classList.remove('drag'); openPhoto(event.dataTransfer.files[0]); };

renderResult();
refreshCard(sample, 'en');
