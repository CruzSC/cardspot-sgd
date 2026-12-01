import { catalog, sample, parseQuery, collectorNumber, identityText, artUrl, marketSources, rawConditions, tcgPrices, withRequestTimeout } from './data.js';
import { readCard, rankByArtwork } from './recognition.js';
import { cardFrames } from './card-frame.js';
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
let photoUrl;
let photoRevision = 0;
let stream;
let ocrScript;
const quotes = new Map();

function status(selector, message) {
  const element = $(selector);
  element.textContent = message;
  element.hidden = !message;
}
function clearSearch() {
  searchControl?.abort();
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
function tcgPriceDetails({ variants, updated }) {
  if (!variants.length) return '';
  return '<div class="price-details">' +
    variants.map(({ label, metrics }) => '<section class="printing-prices"><h4>' + escape(label) + '</h4>' +
      '<dl class="price-grid">' + metrics.map(price =>
        '<div' + (price.label === 'Market price' ? ' class="market-metric"' : '') + '><dt class="meta">' +
        escape(price.label) + '</dt><dd>' + priceNode(price) + '</dd></div>'
      ).join('') + '</dl></section>').join('') +
    '<p class="meta price-note">Market price summarizes recent sales. Listing prices are seller asking prices.' +
    (updated ? ' Feed updated ' + escape(updated) + '.' : '') + '</p></div>';
}

function soldComparisons(source, key, variants) {
  const entries = sales[key]?.[source.id] ?? [];
  const rows = entries.map((sale, index) => ({ sale, index })).sort((a, b) =>
    b.sale.date.localeCompare(a.sale.date) || b.index - a.index);
  const list = rows.length ? '<ul class="sale-list">' + rows.map(({ sale, index }) =>
    '<li><div><strong>' + escape(sale.condition) + '</strong><div class="meta">' +
    escape([sale.printing, sale.date].filter(Boolean).join(' · ')) + '</div></div>' + priceNode(sale) +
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
  const tcg = source.id === 'tcg' ? tcgPrices(card) : null;
  const details = tcg ? tcgPriceDetails(tcg) : '';
  const price = savedPrice ? { ...savedPrice, label: 'Manual entry' } : quote?.price;
  const value = price ? '<div><span class="meta">' + escape(price.label) + '</span>' + priceNode(price) + '</div>' :
    '<span class="meta">' + (live?.loading ? 'Checking…' :
      quote?.unavailable ? 'Source unavailable' : quote ? 'No exact price found' : tcg ? 'No feed prices available' : 'Open source for pricing') + '</span>';
  return '<div class="source"><div><strong>' + escape(source.name) + '</strong><div class="meta">' + escape(source.note) +
    '</div><a target="_blank" rel="noopener noreferrer" href="' + escape(quote?.price?.url || source.url) + '">' +
    escape(source.linkText || 'Open ' + source.name) + '</a>' +
    (source.lookup ? '<button type="button" class="copy quiet" data-lookup="' + escape(source.lookup) + '">Copy search</button>' : '') +
    '</div>' + (price || (!details && source.id !== 'pc') ? '<div class="value">' + value + '</div>' : '') + '</div>' + details +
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
        .filter(word => /^[\p{Script=Katakana}ー]{4,}$/u.test(word))
        .map(word => word.slice(0, 2))];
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
  const title = normalize(name.replace(/\s+-\s+.*$/, '')).replace(/(?:vmax|vstar|gx|ex)$/, '');
  return words.reduce((best, word, index) => {
    const token = normalize(word);
    if (!token) return best;
    if (title === token) return Math.max(best, 17 - 2 * index);
    if (/^[\p{Script=Katakana}ー]{4,}$/u.test(token) && title.startsWith(token.slice(0, 2))) return Math.max(best, 7);
    return token.length >= 3 && title.includes(token) ? Math.max(best, 5) : best;
  }, 0);
}

async function findPhotoCandidates(found, canvases, slab, control) {
  const { number, set, languageHint } = found;
  const normalizeNumber = number => number.toUpperCase().replace(/^0+(?=\d)/, '');
  const matches = await withRequestTimeout(11000, async signal => {
    const lists = await Promise.allSettled(['en', 'ja'].map(async language => {
      const words = found.words[language];
      const cards = await findCatalogCandidates({ number }, language, signal, words);
      return cards.map(match => ({
        match, language,
        evidence: nameEvidence(match.name, words) +
          (number && normalizeNumber(match.localId) === normalizeNumber(number) ? 12 : 0) +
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
      script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js';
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

function canvasFrom(element, width, height) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(element, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function scan(file) {
  if (!file) return;
  const revision = ++photoRevision;
  clearSearch();
  card = null;
  example = false;
  renderResult();
  const slab = kind === 'slab';
  const photo = $('#photo-preview');
  photo.hidden = true;
  $('#viewfinder').hidden = false;
  $('#capture-label').textContent = 'Frame one card';
  $('#capture-hint').textContent = 'English and Japanese are detected automatically.';
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = URL.createObjectURL(file);
  photo.src = photoUrl;
  status('#scan-status', 'Opening your photo…');
  try {
    await photo.decode();
  } catch {
    if (revision === photoRevision) {
      status('#scan-status', 'This photo could not be opened. Try a JPG or PNG.');
    }
    return;
  }
  if (revision !== photoRevision) return;

  photo.hidden = false;
  $('#viewfinder').hidden = true;
  $('#capture-label').textContent = 'Card photo selected';
  $('#capture-hint').textContent = 'Photo recognition runs in this browser';
  status('#scan-status', 'Reading your card. The first scan may take longer.');
  let worker;
  let finished = false;
  let timeout;
  try {
    const original = canvasFrom(photo, photo.naturalWidth, photo.naturalHeight);
    const canvases = cardFrames(original, slab);
    const tesseract = await getOcr();
    if (revision !== photoRevision) return;
    let failOcr;
    const ocrFailure = new Promise((_, reject) => {
      failOcr = reason => reject(new Error(String(reason)));
    });
    timeout = setTimeout(() => failOcr('OCR timed out'), 45000);
    const startup = tesseract.createWorker(['jpn', 'eng'], undefined, {
      errorHandler: failOcr
    }).then(instance => {
      if (finished) return instance.terminate();
      worker = instance;
    });
    await Promise.race([startup, ocrFailure]);
    clearTimeout(timeout);
    if (revision !== photoRevision) return;

    const control = new AbortController();
    searchControl = control;
    let fallback;
    let catalogFailed = false;
    for (const [index, canvas] of canvases.entries()) {
      if (index) status('#scan-status', 'Checking another view of the photo…');
      timeout = setTimeout(() => failOcr('OCR timed out'), 30000);
      const found = await Promise.race([readCard(worker, canvas, slab), ocrFailure]);
      clearTimeout(timeout);
      if (revision !== photoRevision) return;
      if (found.grade) grade = found.grade;
      if (found.number) $('#query').value = found.denominator ? found.number + '/' + found.denominator : found.number;
      status('#search-status', 'Checking English and Japanese card catalogs…');
      const ranked = await findPhotoCandidates(found, canvases, slab, control).catch(() => {
        catalogFailed = true;
        return null;
      });
      if (revision !== photoRevision || control.signal.aborted) return;
      if (ranked?.plausible) {
        showCandidates(ranked.candidates, ranked.likely);
        return status('#scan-status', 'Photo scanned. Confirm the card and its language below.' +
          (slab ? ' Check the grader and grade against the slab label.' : ''));
      }
      if (ranked?.suggest && (!fallback || ranked.score < fallback.score)) fallback = ranked;
    }
    if (fallback) {
      showCandidates(fallback.candidates);
      return status('#scan-status', 'Check the suggested cards below or try a closer photo.');
    }
    status('#search-status', '');
    if (catalogFailed) return status('#scan-status', 'The card catalogs did not respond. Try scanning again.');
    status('#scan-status', 'Could not identify this photo. Try a close, straight photo of one card, or enter its name or number.');
  } catch {
    if (revision === photoRevision) {
      status('#search-status', '');
      status('#scan-status', 'Photo recognition could not finish. Try again or search by name or number.');
    }
  } finally {
    finished = true;
    clearTimeout(timeout);
    if (worker) await worker.terminate().catch(() => {});
  }
}

for (const id of ['camera', 'upload']) $('#' + id).onchange = event => {
  scan(event.target.files[0]);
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
cameraButton.onclick = async () => {
  if (matchMedia('(pointer: coarse)').matches || !navigator.mediaDevices?.getUserMedia) return $('#camera').click();
  cameraButton.disabled = true;
  status('#scan-status', '');
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false
    });
    cameraVideo.srcObject = stream;
    cameraDialog.showModal();
    captureButton.disabled = cameraVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA;
  } catch {
    closeCamera();
    status('#scan-status', 'Camera unavailable. Upload a photo to scan.');
  }
};
function closeCamera() {
  stream?.getTracks().forEach(track => track.stop());
  cameraVideo.srcObject = null;
  stream = null;
  captureButton.disabled = true;
  cameraButton.disabled = false;
}
cameraVideo.onplaying = () => { captureButton.disabled = false; };
$('#close-camera').onclick = () => cameraDialog.close();
cameraDialog.onclose = closeCamera;
captureButton.onclick = () => {
  if (cameraVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
  const frame = canvasFrom(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight);
  frame.toBlob(photo => {
    if (photo) scan(photo);
    else status('#scan-status', 'Could not save the camera photo. Try taking it again.');
  }, 'image/jpeg', .92);
  cameraDialog.close();
};
const drop = $('#drop');
drop.ondragover = event => { event.preventDefault(); drop.classList.add('drag'); };
drop.ondragleave = () => drop.classList.remove('drag');
drop.ondrop = event => { event.preventDefault(); drop.classList.remove('drag'); scan(event.dataTransfer.files[0]); };

renderResult();
refreshCard(sample, 'en');
