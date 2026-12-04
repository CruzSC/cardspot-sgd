import { catalog, sample, parseQuery, collectorNumber, identityText, artUrl, marketSources, withRequestTimeout } from './data.js';
import { detectSlab, readCard, rankByArtwork } from './recognition.js';
import { cardFrames } from './card-frame.js';
import { adjustCorner, bounds, canvasFrom, decodePhoto, guideCorners, rectifyPhoto, rotatePhoto, scanAsset, validCorners } from './photo-tools.js';
import { updateWalkthrough } from './walkthrough.js';
import { graders, scores, gradeTiers, parseCertQuery, gradedQuery, slabCardLabel, scanSlabCode, verificationUrl, certificateSalesUrl, canUseCertificate } from './slab.js';
import { currencies, defaultCurrency, validCurrency, validRate } from './currency.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const format = (amount, currency) => new Intl.NumberFormat(undefined, {
  style: 'currency', currency, currencyDisplay: currency === 'JPY' ? 'narrowSymbol' : 'code'
}).format(amount);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

async function json(url, signal) {
  if (!signal) return withRequestTimeout(10000, signal => json(url, signal));
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}

let lang = 'en';
let scanMode = 'auto';
let kind = 'raw';
let grade = { company: '', score: '' };
let slabCert = null;
let reviewedCert = null;
let compScope = 'all';
let card = sample;
let example = true;
const rates = new Map();
const currencySelect = $('#currency');
let displayCurrency = defaultCurrency(navigator.languages ?? [navigator.language]);
try {
  const saved = localStorage.getItem('cardspot.currency');
  if (currencies.includes(saved)) displayCurrency = saved;
} catch { /* Currency remains usable when storage is blocked. */ }
currencySelect.innerHTML = options(currencies, displayCurrency);
currencySelect.onchange = () => {
  displayCurrency = currencySelect.value;
  try { localStorage.setItem('cardspot.currency', displayCurrency); } catch { /* Keep the choice for this visit. */ }
  refreshValues();
};
let searchControl;
let selectedPhoto;
let photoRevision = 0;
let stream;
let ocrScript;
const quotes = new Map();
const marketQuotes = new Map();
const quoteLifetime = 60_000;
const unavailableMarket = { sold: { status: 'unavailable' }, active: { status: 'unavailable' } };

function status(selector, message) {
  const element = $(selector);
  element.textContent = message;
  element.hidden = !message;
}
function clearSearch() {
  searchControl?.abort();
  $('#retry-photo').disabled = false;
  $('#matches').hidden = true;
  $('#other-matches').hidden = true;
  $('#other-matches').setAttribute('aria-expanded', 'false');
  status('#search-status', '');
}
const pages = ['how-it-works', 'scan'];
function tabs(tab, updateLocation = true) {
  const changed = $('#' + tab).hidden;
  for (const key of pages) $('#' + key).hidden = key !== tab;
  for (const button of $$('[data-tab]')) {
    const active = button.dataset.tab === tab;
    button.setAttribute('aria-pressed', active);
    button.classList.toggle('active', active);
  }
  if (updateLocation && location.hash !== '#' + tab) history.pushState(null, '', '#' + tab);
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
  if (tab === 'collection') {
    history.replaceState(null, '', '#scan');
    return tabs('scan', false);
  }
  tabs(pages.includes(tab) ? tab : 'how-it-works', false);
}
window.addEventListener('hashchange', openLinkedPage);
openLinkedPage();

function setLang(value) {
  if (lang === value) return;
  updateLanguage(value);
  photoRevision++;
  card = null;
  example = false;
  clearSearch();
  status('#scan-status', '');
  renderResult();
}
function updateLanguage(value) {
  lang = value;
  updateSearchHint();
  for (const button of $$('[data-lang]')) button.setAttribute('aria-pressed', button.dataset.lang === lang);
}
function setScanMode(value) {
  if (scanMode === value) return;
  const rescan = selectedPhoto?.revision === photoRevision;
  scanMode = value;
  if (value !== 'auto') kind = value;
  photoRevision++;
  clearSearch();
  status('#scan-status', '');
  resetSlab();
  updateSearchHint();
  for (const button of $$('[data-kind]')) button.setAttribute('aria-pressed', button.dataset.kind === scanMode);
  if (rescan) return scanPhoto();
  renderResult();
}

function updateSearchHint() {
  $('#query-label').textContent = kind === 'slab' ? 'Find a graded card' : 'Search by card name or number';
  $('#query').placeholder = kind === 'slab' ? 'e.g. Umbreon VMAX 215/203 PSA 10' :
    lang === 'ja' ? 'e.g. リザードンex 201/165' : 'e.g. ' + sample.name + ' ' + collectorNumber(sample);
}
for (const button of $$('[data-lang]')) button.onclick = () => setLang(button.dataset.lang);
for (const button of $$('[data-kind]')) button.onclick = () => setScanMode(button.dataset.kind);

function image(card, alt = '', css = '') {
  const url = artUrl(card);
  return url ? '<img class="' + css + '" src="' + escape(url) + '" alt="' + escape(alt) + '">' : '';
}

function rateFor(currency) {
  const target = displayCurrency;
  if (currency === target) return null;
  const key = currency + '/' + target;
  const previous = rates.get(key);
  if (previous?.loading || previous?.expires > Date.now()) return previous;
  const entry = { loading: true };
  rates.set(key, entry);
  json('https://api.frankfurter.dev/v2/rate/' + key).then(data => {
    if (!validRate(data, currency, target)) throw new Error('Invalid exchange rate');
    Object.assign(entry, data, { expires: Date.now() + 86_400_000 });
  }).catch(() => {
    entry.expires = Date.now() + 60_000;
  }).finally(() => {
    entry.loading = false;
    if (displayCurrency === target) refreshValues();
  });
  return entry;
}
function priceMarkup(price) {
  const quote = rateFor(price.currency);
  const converted = price.amount * quote?.rate;
  const reference = Number.isFinite(converted)
    ? '≈ ' + format(converted, displayCurrency) + ' · FX ' + quote.date
    : quote && !quote.loading ? displayCurrency + ' conversion unavailable' : '';
  return '<b>' + escape(format(price.amount, price.currency)) + '</b>' +
    (reference ? '<div class="meta">' + escape(reference) + '</div>' : '');
}
function refreshValues() {
  for (const element of $$('[data-amount]')) {
    element.innerHTML = priceMarkup({ amount: Number(element.dataset.amount), currency: element.dataset.currency });
  }
}
function priceNode(price) {
  return '<div data-amount="' + price.amount + '" data-currency="' + escape(price.currency) + '">' + priceMarkup(price) + '</div>';
}
function compGrade() {
  if (kind !== 'slab') return '';
  if (compScope === 'exact' && grade.company && grade.score) return slabGradeLabel();
  return compScope === 'grader' && grade.company ? grade.company : 'Graded';
}
function slabGradeLabel() {
  return [grade.company, grade.score, grade.score === '10' ? grade.tier : ''].filter(Boolean).join(' ');
}
function itemKey() {
  return [lang, card.id, kind, compGrade()].join('|');
}
function options(values, current) {
  return values.map(value => '<option' + (value === current ? ' selected' : '') + '>' + escape(value) + '</option>').join('');
}
function currentQuotes() {
  const key = itemKey();
  const expired = entry => !entry || (!entry.loading && entry.expires <= Date.now());
  if (expired(marketQuotes.get(key))) {
    const query = new URLSearchParams({ id: card.id, lang });
    if (kind === 'slab') query.set('grade', compGrade());
    const entry = { loading: true };
    marketQuotes.set(key, entry);
    json('./api/market-prices?' + query).catch(() => ({ ebay: unavailableMarket })).then(result => {
      Object.assign(entry, result, { loading: false, expires: Date.now() + quoteLifetime });
      if (card && itemKey() === key && marketQuotes.get(key) === entry) renderResult();
    });
  }
  const market = marketQuotes.get(key);
  if (lang !== 'ja' || kind !== 'raw' || !card.set?.id || !collectorNumber(card).includes('/')) return market;
  if (expired(quotes.get(key))) {
    const query = new URLSearchParams({ name: card.name, set: card.set.id, number: collectorNumber(card) });
    const entry = { loading: true };
    quotes.set(key, entry);
    json('./api/japanese-prices?' + query).catch(() => ({ yyt: unavailableMarket })).then(result => {
      Object.assign(entry, result, { loading: false, expires: Date.now() + quoteLifetime });
      if (card && itemKey() === key && quotes.get(key) === entry) renderResult();
    });
  }
  const local = quotes.get(key);
  return { ...market, yyt: local.yyt, loadingLocal: local.loading };
}
$('#refresh-prices').onclick = () => {
  if (!card || $('#refresh-prices').getAttribute('aria-disabled') === 'true') return;
  marketQuotes.delete(itemKey());
  quotes.delete(itemKey());
  renderResult();
};

function marketGroup(heading, quote, checking, sold) {
  const items = Array.isArray(quote?.items) ? quote.items.filter(item => validCurrency(item?.currency) &&
    Number.isFinite(item.amount) && item.amount > 0 && (!sold || Number.isFinite(Date.parse(item.date)))) : [];
  const message = checking ? 'Checking…' : quote?.status === 'no-match' ? 'No matching records found' :
    quote?.status === 'unavailable' ? 'Source temporarily unavailable' : 'Available on the source website';
  return '<section class="market-group"><h4>' + heading + '</h4>' +
    (items.length ? '<ul class="market-listings">' + items.map((item, index) => {
      const date = sold ? ' · ' + new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
        .format(new Date(item.date)) : '';
      return '<li><div><strong>' + (sold ? (index ? 'Earlier sale' : 'Last sold') : 'Asking price') + '</strong>' +
        '<div class="meta">' + escape(item.label + date) + '</div>' +
        (item.title || !sold ? '<a target="_blank" rel="noopener noreferrer" href="' + escape(item.url) + '">' +
          escape(item.title || 'View listing') + '</a>' : '') +
        '</div>' + priceNode(item) + '</li>';
    }).join('') + '</ul>' : '<p class="meta">' + message + '</p>') + '</section>';
}

function sourceRow(source, live) {
  const quote = live?.[source.id];
  const hasSales = ['ebay', 'tcg', 'snkr'].includes(source.id);
  const checking = source.id === 'ebay' ? live?.loading : source.id === 'yyt' && live?.loadingLocal;
  const activeUrl = quote?.activeUrl || source.activeUrl;
  return '<section class="market-source" aria-label="' + escape(source.name) + '"><div class="source"><div><h4>' +
    escape(source.name) + '</h4><div class="meta">' + escape(source.note) +
    '</div><a target="_blank" rel="noopener noreferrer" href="' + escape(quote?.url || source.url) + '">' +
    escape(source.linkText || 'Open ' + source.name) + '</a>' +
    (activeUrl ? '<br><a target="_blank" rel="noopener noreferrer" href="' + escape(activeUrl) + '">Browse active listings</a>' : '') +
    (source.lookup ? '<button type="button" class="copy quiet" data-lookup="' + escape(source.lookup) + '">Copy search</button>' : '') +
    '</div></div>' +
    (hasSales ? marketGroup('Completed sales', quote?.sold, checking, true) : '') +
    (hasSales || source.id === 'yyt' ? marketGroup(source.id === 'yyt' ? 'In-stock shop price' : 'Active listings',
      quote?.active, checking, false) : '') + '</section>';
}

function renderResult() {
  const view = $('#result');
  const refresh = $('#refresh-prices');
  const focused = view.contains(document.activeElement) ? document.activeElement.id : '';
  $('#result-label').textContent = example ? 'Example card' : card ? 'Selected card' : 'No card selected';
  refresh.hidden = !card;
  if (!card) {
    view.innerHTML = '<p class="meta">Scan a photo or search the catalog to compare prices.</p>';
    return;
  }
  const gradeLabel = grade.company
    ? (grade.score ? slabGradeLabel() : grade.company + ' · Grade unconfirmed')
    : 'Grader and grade unconfirmed';
  const live = currentQuotes();
  const checking = live.loading || live.loadingLocal;
  refresh.setAttribute('aria-disabled', String(Boolean(checking)));
  refresh.textContent = checking ? 'Checking prices…' : 'Refresh prices';
  const salesByCert = kind === 'slab' && canUseCertificate(slabCert) ? certificateSalesUrl(slabCert) : '';
  const sources = marketSources(card, lang, kind, compGrade()).map(source =>
    source.id === 'ladder' && salesByCert ? { ...source, url: salesByCert, linkText: 'Find sales for this certificate' } : source);
  const gradePickers = kind === 'slab' ? '<div class="grade-row"><label for="company">Grader</label><select id="company">' +
    '<option value="">Choose grader</option>' + options(graders, grade.company) + '</select><label for="score">Grade</label><select id="score">' +
    '<option value="">Choose grade</option>' + options(scores, grade.score) + '</select>' +
    (gradeTiers[grade.company] && grade.score === '10' ? '<label for="grade-tier">Label</label><select id="grade-tier">' +
      '<option value="">Standard</option>' + options([gradeTiers[grade.company]], grade.tier) + '</select>' : '') + '</div>' +
    '<div class="grade-row"><label for="comp-scope">Compare sales</label><select id="comp-scope">' +
    [['all', 'All graded copies', true], ['grader', 'Same grader', !!grade.company],
      ['exact', 'Same grader and grade', !!(grade.company && grade.score)]].map(([key, label, enabled]) =>
      '<option value="' + key + '"' + (key === compScope ? ' selected' : '') + (enabled ? '' : ' disabled') + '>' +
      label + '</option>').join('') + '</select></div>' : '';
  view.innerHTML = '<div class="identity">' + image(card, card.name, 'art') + '<div><h3>' + escape(card.name) + '</h3><p class="meta">' +
    escape(identityText(card, lang)) + '</p><p class="meta">' + escape(kind === 'slab' ? 'Graded slab · ' + gradeLabel : 'Raw card') + '</p></div></div>' +
    '<div class="result-body"><h3>' + (kind === 'slab' ? 'Graded prices and recent sales' : 'Prices and recent sales') + '</h3>' + gradePickers +
    sources.map(source => sourceRow(source, live)).join('') + '<p class="status" id="lookup-status" role="status" hidden></p></div>';
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  if (kind === 'slab') {
    for (const [id, field] of [['company', 'company'], ['score', 'score']]) {
      $('#' + id).onchange = event => {
        grade[field] = event.target.value;
        grade.tier = '';
        chooseCompScope();
        renderResult();
        $('#' + id).focus();
      };
    }
    $('#comp-scope').onchange = event => {
      compScope = event.target.value;
      renderResult();
      $('#comp-scope').focus();
    };
    if ($('#grade-tier')) $('#grade-tier').onchange = event => {
      grade.tier = event.target.value;
      chooseCompScope();
      renderResult();
      $('#grade-tier').focus();
    };
  }
  for (const button of $$('[data-lookup]')) button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.lookup);
      button.textContent = 'Copied';
    } catch {
      status('#lookup-status', 'Copy this search: ' + button.dataset.lookup);
    }
  };
}

function chooseCompScope() {
  compScope = grade.company ? (grade.score ? 'exact' : 'grader') : 'all';
}

function showSlabReadout() {
  const panel = $('#slab-readout');
  panel.hidden = kind !== 'slab' || !slabCert;
  if (panel.hidden) return;
  $('#slab-cert-number').textContent = (slabCert.company ? slabCert.company + ' ' : '') + 'cert ' + slabCert.number;
  const record = slabCert.record;
  const confirmed = canUseCertificate(slabCert);
  $('#slab-cert-source').textContent = record ? [record.name, record.localId ? '#' + record.localId.replace(/^#\s*/, '') : '',
    record.brand, record.grade].filter(Boolean).join(' · ') :
    slabCert.source === 'manual lookup' ? 'Open the certificate record to verify the label.' :
      slabCert.source === 'Label OCR' ? (confirmed ? 'Read from the slab label.' :
        'Check the scanned number if you want to open the certificate or look up sales by certificate.') : 'Read from the barcode.';
  const link = $('#verify-slab');
  const url = confirmed ? verificationUrl(slabCert) : '';
  link.hidden = !url;
  if (url) {
    link.href = url;
    link.textContent = 'Open ' + slabCert.company + ' certificate';
  }
  const sales = $('#slab-sales');
  const salesUrl = confirmed ? certificateSalesUrl(slabCert) : '';
  sales.hidden = !salesUrl;
  if (salesUrl) sales.href = salesUrl;
  $('#use-scanned-cert').hidden = confirmed || !slabCert.company;
  $('#review-cert').hidden = slabCert.source === 'manual lookup';
}
$('#use-scanned-cert').onclick = () => {
  if (!slabCert?.company) return;
  searchSlabCertificate(slabCert, Boolean(card), 'Label OCR');
};
$('#review-cert').onclick = () => {
  if (!slabCert) return;
  reviewedCert = slabCert;
  $('#certificate-lookup').open = true;
  $('#certificate-grader').value = slabCert.company || 'PSA';
  const input = $('#certificate-number');
  input.value = slabCert.number;
  input.focus();
};

function resetSlab() {
  slabCert = null;
  grade = { company: '', score: '' };
  compScope = 'all';
  showSlabReadout();
}

function applySlabIdentity(identity) {
  if (!identity) return;
  const cert = identity.cert;
  if (cert && (!slabCert || (!slabCert.verified &&
    (cert.number === slabCert.number || !canUseCertificate(slabCert))))) {
    const confirmed = cert.confirmed || (cert.number === slabCert?.number && slabCert.confirmed);
    slabCert = { ...cert, confirmed };
  }
  if (slabCert?.verified) return;
  const company = identity.company || grade.company;
  grade = { company, score: identity.score || (company === grade.company ? grade.score : ''),
    tier: identity.tier || (company === grade.company ? grade.tier : '') };
  chooseCompScope();
  showSlabReadout();
}

async function matchSlabCertificate(control, revision) {
  const cert = slabCert;
  if (cert?.company !== 'PSA' || !canUseCertificate(cert)) return false;
  const record = await withRequestTimeout(6500, signal =>
    json('./api/slab-cert?' + new URLSearchParams({ number: cert.number }), signal), control.signal).catch(() => null);
  if (control.signal.aborted || revision !== photoRevision || record?.status !== 'verified') return false;
  const score = record.grade.match(/\b(10|[1-9](?:\.5)?|Authentic)\b/i)?.[1] ?? '';
  grade = { company: 'PSA', score: /^authentic$/i.test(score) ? 'Authentic' : score };
  chooseCompScope();
  slabCert = { ...cert, verified: true, record };
  showSlabReadout();
  if (!record.name || !record.localId) return false;
  const label = slabCardLabel(record.brand + '\n#' + record.localId.replace(/^#\s*/, ''));
  if (await matchSlabLabel(label, control, revision, record.name)) return true;
  const parsed = parseQuery(record.localId.replace(/^#\s*/, ''));
  const matches = await withRequestTimeout(5000, signal =>
    findSlabCatalogMatches(parsed, record.name, label.language, signal), control.signal).catch(() => []);
  if (control.signal.aborted || revision !== photoRevision || !matches.length) return false;
  showCandidates(matches, false, matches.length === 1);
  if (matches.length > 1) {
    status('#scan-status', 'PSA found the certificate. Confirm the exact printing from these matches.');
    return true;
  }
  status('#scan-status', 'PSA certificate matched to a card. Check the printing in the result.');
  return true;
}

async function searchSlabCertificate(cert, preserveMatch = false, source = 'manual lookup') {
  photoRevision++;
  clearSearch();
  kind = 'slab';
  if (preserveMatch) slabCert = null;
  else {
    resetSlab();
    card = null;
  }
  example = false;
  updateSearchHint();
  renderResult();
  const control = new AbortController();
  searchControl = control;
  const revision = photoRevision;
  applySlabIdentity({ company: cert.company, cert: { ...cert, source, confirmed: true } });
  if (card) renderResult();
  if (cert.company === 'PSA') {
    status('#scan-status', 'Checking the PSA certificate…');
    if (await matchSlabCertificate(control, revision)) return;
  }
  if (control.signal.aborted || revision !== photoRevision) return;
  if (card) return status('#scan-status', 'Certificate links updated. Check the grader’s record against the selected card.');
  status('#scan-status', slabCert?.record ? 'Certificate record found. Search by the card name and number or scan the front to confirm the printing.' :
    'Open the certificate or the graded sales search below. To identify the card in CardSpot, scan the front or search by its name and number.');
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

const numberKey = value => String(value ?? '').toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, '$1');

async function catalogMatches(parsed, language, signal, limit) {
  const params = new URLSearchParams();
  if (limit) params.set('pagination:itemsPerPage', String(limit));
  if (parsed.name) params.set('name', parsed.name);
  if (parsed.number) {
    const plain = numberKey(parsed.number);
    const [prefix = '', digits = ''] = plain.match(/^([A-Z]*)(\d+)$/)?.slice(1) ?? [];
    const values = parsed.number.includes('|') ? parsed.number.split('|') :
      [...new Set(digits ? [parsed.number, plain, ...[2, 3, 4].map(width => prefix + digits.padStart(width, '0'))] : [plain])];
    params.set('localId', values.length === 1 ? values[0] : 'eq:' + values.join('|'));
  }
  const matches = await json(catalog + '/' + language + '/cards?' + params, signal);
  return Array.isArray(matches) ? matches.filter(match => match.id && match.name) : [];
}

function selectMatch({ match, language }) {
  updateLanguage(language);
  card = match;
  example = false;
  renderResult();
  const scan = $('#scan');
  if (!scan.hidden && matchMedia('(max-width: 760px)').matches) $('#result-title').scrollIntoView({ block: 'center' });
  refreshCard(match, language);
}

function showCandidates(matches, likely = false, auto = false) {
  const candidates = matches.slice(0, 30);
  status('#search-status', auto ? '' : likely ? 'Likely artwork match. Confirm its printing below.' :
    candidates.length === 1 ? '1 candidate. Confirm the printing below.' :
      (matches.length > 30 ? 'Showing the first 30 matches. Use the full card name and printed number to narrow the results.' : candidates.length + ' candidates. Check the artwork and set.'));
  $('#candidates').replaceChildren();
  for (const [i, { match, language }] of candidates.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'candidate';
    button.innerHTML = image(match) + '<span><strong>' + escape(match.name) + '</strong><br><span class="meta">' +
      escape(identityText(match, language)) + (likely && i === 0 ? ' · Likely match' : '') + '</span></span>';
    button.onclick = () => {
      clearSearch();
      selectMatch({ match, language });
    };
    $('#candidates').append(button);
  }
  $('#matches').hidden = auto;
  $('#other-matches').hidden = !auto || candidates.length < 2;
  $('#other-matches').setAttribute('aria-expanded', String(!auto));
  if (auto) selectMatch(candidates[0]);
}

$('#other-matches').onclick = () => {
  const panel = $('#matches');
  panel.hidden = !panel.hidden;
  $('#other-matches').setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) panel.scrollIntoView({ block: 'start' });
};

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
  const results = lists.flatMap(list => list.status === 'fulfilled' ? list.value.filter(match => match.image) : []);
  if (!results.length && lists.some(list => list.status === 'rejected')) throw new Error('Catalog request failed');
  return [...new Map(results.map(match => [match.id, match])).values()];
}

const nameKey = value => value.normalize('NFKC').toLowerCase()
  .replace(/\p{Script=Latin}/gu, letter => letter.normalize('NFD').replace(/\p{M}/gu, ''))
  .replace(/[^\p{L}\p{N}]/gu, '');

function lookupQuery(raw) {
  const input = raw.normalize('NFKC').trim();
  const language = /(?:^|\s)(Japanese|JPN|English|ENG)(?=\s|$)/i.exec(input)?.[1].toLowerCase();
  const preferred = language ? (language.startsWith('j') ? 'ja' : 'en') :
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(input) ? 'ja' : lang;
  const clean = input.replace(/(?:^|\s)(?:Japanese|JPN|English|ENG)(?=\s|$)/ig, ' ')
    .trim().replace(/\b(?:no|number)\.?(?=\s*#?\d)/ig, '').replace(/^#\s*/, '').trim();
  const direct = /^([a-z]+[0-9][a-z\d.]*|svp|swshp|xyp|smp)-([a-z]{0,5}\d{1,4}|[bgr])$/i.exec(clean);
  const context = { preferred, explicitLanguage: !!language };
  if (direct) return { ...context, name: '', number: direct[2], denominator: '', setId: direct[1] };
  const parsed = parseQuery(clean);
  if (parsed.number) return { ...context, ...parsed };
  const trailing = /^(.+?)\s+#?([A-Z]{0,5}\d{1,4})$/i.exec(clean);
  const leading = /^([A-Z]{0,5}\d{1,4})\s+(.+)$/i.exec(clean);
  if (trailing || leading) return { ...context, name: trailing?.[1] ?? leading[2], number: trailing?.[2] ?? leading[1], denominator: '' };
  return { ...context, ...parsed };
}

const setWords = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, ' ').trim();
const setCache = new Map();

async function catalogSets(language, signal) {
  const cached = setCache.get(language);
  if (cached?.expires > Date.now()) return cached.sets;
  const sets = await json(catalog + '/' + language + '/sets', signal);
  if (!Array.isArray(sets)) throw new Error('Catalog sets unavailable');
  setCache.set(language, { sets, expires: Date.now() + 300_000 });
  return sets;
}

function splitSet(name, sets) {
  const text = setWords(name);
  const aliases = sets.flatMap(set => [set.id, set.name, set.id === 'sv03.5' ? 'scarlet violet 151' : '']
    .filter(Boolean).map(alias => ({ set, alias: setWords(alias) })))
    .sort((a, b) => b.alias.length - a.alias.length);
  for (const { alias, set } of aliases) {
    if (text === alias) return { set, name: '' };
    if (text.startsWith(alias + ' ')) return { set, name: text.slice(alias.length + 1) };
    if (text.endsWith(' ' + alias)) return { set, name: text.slice(0, -alias.length - 1) };
  }
  return { name };
}

async function japaneseName(name, signal) {
  const match = /^([a-z][a-z .'-]*?)(?:[ -]?(vmax|vstar|break|gx|ex|v))?$/i.exec(name);
  if (!match) return '';
  const slug = setWords(match[1]).replace(/[ .]+/g, '-');
  if (!slug) return '';
  return withRequestTimeout(2500, async limited => {
    const species = await json('https://pokeapi.co/api/v2/pokemon-species/' + encodeURIComponent(slug), limited);
    const translated = species.names?.find(row => row.language.name === 'ja')?.name;
    return translated ? translated + (match[2] ?? '') : '';
  }, signal).catch(() => '');
}

async function findManualMatches({ name, number, denominator, setId }, language, signal) {
  const sets = await catalogSets(language, signal);
  const bySet = new Map(sets.map(set => [set.id.toLowerCase(), set]));
  const namedSet = setId ? { set: bySet.get(setId.toLowerCase()), name } : splitSet(name, sets);
  if (setId && !namedSet.set) return [];
  const originalName = namedSet.name;
  const translated = language === 'ja' && originalName ? await japaneseName(originalName, signal) : '';
  const titles = [...new Set([nameKey(originalName), nameKey(translated)].filter(Boolean))];
  name = translated || originalName;
  const anchor = (name.match(/[\p{L}\p{N}]+/gu) ?? []).sort((a, b) => b.length - a.length)[0];
  if (!number && !anchor && !namedSet.set) return [];
  const cards = namedSet.set ? (await json(catalog + '/' + language + '/sets/' + encodeURIComponent(namedSet.set.id), signal)).cards ?? [] :
    await catalogMatches(number ? { number } : { name: anchor }, language, signal);
  return cards.flatMap(match => {
    if ((number && numberKey(match.localId) !== numberKey(number)) ||
        (titles.length && !titles.some(title => nameKey(match.name).includes(title)))) return [];
    const set = match.set || namedSet.set || bySet.get(match.id.slice(0, -(String(match.localId).length + 1)).toLowerCase());
    const printing = set ? { ...match, set } : match;
    const printedTotal = collectorNumber(printing).split('/')[1];
    const gallery = /^(TG|GG)\d+$/i.exec(match.localId)?.[1];
    if (denominator && numberKey(printedTotal) !== numberKey(denominator) &&
        !(gallery && printedTotal && numberKey(gallery + printedTotal) === numberKey(denominator))) return [];
    return [printing];
  }).sort((a, b) => Number(titles.includes(nameKey(b.name))) - Number(titles.includes(nameKey(a.name))));
}

async function findSlabCatalogMatches(parsed, name, language, signal) {
  if (!parsed.number) return [];
  const languages = language ? [language] : ['en', 'ja'];
  const results = await Promise.allSettled(languages.map(async language =>
    (await findManualMatches({ ...parsed, name }, language, signal)).map(match => ({ match, language }))));
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

async function matchSlabLabel(label, control, revision, name = '') {
  if (!label?.number) return false;
  const languages = label.language ? [label.language] : ['en', 'ja'];
  const matches = await withRequestTimeout(4300, async signal => {
    const results = await Promise.allSettled(languages.map(async language => {
      const sets = await catalogSets(language, signal);
      const printedText = ' ' + setWords(label.text) + ' ';
      const named = sets.filter(set => {
        const alias = setWords(set.name);
        return alias.length >= 5 && printedText.includes(' ' + alias + ' ');
      }).sort((a, b) => b.name.length - a.name.length);
      const set = label.setId ? sets.find(set => set.id.toLowerCase() === label.setId.toLowerCase()) :
        named.length && (named.length === 1 || named[0].name.length > named[1].name.length) ? named[0] : null;
      if (!set) return [];
      return (await findManualMatches({ name, number: label.number, denominator: label.denominator, setId: set.id },
        language, signal)).map(match => ({ match, language }));
    }));
    return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  }, control.signal).catch(() => []);
  if (control.signal.aborted || revision !== photoRevision || matches.length !== 1) return false;
  showCandidates(matches, false, true);
  status('#scan-status', slabCert?.verified ? 'PSA certificate matched to a card. Check the printing in the result.' :
    (matches[0].language === 'ja' ? 'Japanese' : 'English') + ' slab matched from its label.' +
    (grade.company && grade.score ? '' : ' Check the grader and grade.'));
  return true;
}

async function search(raw) {
  clearSearch();
  const parsed = lookupQuery(raw);
  if (!parsed.number && !parsed.name) return;
  const control = new AbortController();
  searchControl = control;
  status('#search-status', 'Searching the card catalog…');
  try {
    const candidates = await withRequestTimeout(11000, async signal => {
      const alternate = parsed.preferred === 'ja' ? 'en' : 'ja';
      const languages = parsed.explicitLanguage ? [parsed.preferred] : [parsed.preferred, alternate];
      let failed = false;
      for (const language of languages) {
        try {
          const matches = await withRequestTimeout(languages.length === 1 ? 10500 : 5000,
            timed => findManualMatches(parsed, language, timed), signal);
          if (matches.length) return matches.map(match => ({ match, language }));
        } catch (error) {
          if (signal.aborted) throw error;
          failed = true;
        }
      }
      if (failed) throw new Error('Catalog search incomplete');
      return [];
    }, control.signal);
    if (control.signal.aborted) return;
    if (!candidates.length) {
      status('#search-status', 'No matches. Check the spelling and the full number printed on the card.');
      return;
    }
    showCandidates(candidates);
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
  const input = $('#query').value.trim();
  const cert = parseCertQuery(input);
  if (cert) return searchSlabCertificate(cert);
  photoRevision++;
  clearSearch();
  status('#scan-status', '');
  const result = gradedQuery(input);
  kind = result.company || scanMode === 'slab' ? 'slab' : 'raw';
  updateSearchHint();
  resetSlab();
  if (result.company) applySlabIdentity(result);
  card = null;
  example = false;
  renderResult();
  if (result.query) search(result.query);
  else status('#search-status', 'Add the printed card name or number to search for this grade.');
};
$('#certificate-grader').innerHTML = options(graders, 'PSA');
$('#certificate-form').onsubmit = event => {
  event.preventDefault();
  const preserveMatch = Boolean(card && reviewedCert && reviewedCert === slabCert);
  reviewedCert = null;
  searchSlabCertificate({ company: $('#certificate-grader').value, number: $('#certificate-number').value }, preserveMatch);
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
  resetSlab();
  renderResult();
  selectedPhoto = null;
  $('#photo-preview').hidden = true;
  $('#photo-actions').hidden = true;
  $('#viewfinder').hidden = false;
  $('#capture-label').textContent = 'Frame one card or slab';
  $('#capture-hint').textContent = 'Auto checks the card type and language.';
  if (file.size > 32 * 1024 * 1024) {
    status('#scan-status', 'Use a photo under 32 MB, or take a new photo.');
    return;
  }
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
  selectedPhoto = { source, corners, adjusted: false };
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
  selectedPhoto.revision = revision;
  const auto = scanMode === 'auto';
  let slab = scanMode === 'slab';
  kind = slab ? 'slab' : 'raw';
  clearSearch();
  const control = new AbortController();
  searchControl = control;
  $('#retry-photo').disabled = true;
  card = null;
  example = false;
  resetSlab();
  renderResult();
  status('#scan-status', 'Preparing the scanner…');
  drawPhoto($('#photo-preview'), source, 480);
  let worker;
  let finished = false;
  let timeout;
  const stopped = new Promise(resolve => control.signal.addEventListener('abort', resolve, { once: true }));
  try {
    const framesFor = isSlab => {
      if (adjusted) return [rectifyPhoto(source, corners, isSlab)];
      const frames = cardFrames(source, isSlab);
      if (corners && validCorners(corners)) {
        frames.splice(frames.length - 1, 0, rectifyPhoto(source, corners, isSlab, .045));
      }
      return frames;
    };
    const slabFrames = auto || slab ? framesFor(true) : null;
    let code = null;
    let triedCert = '';
    const showType = () => {
      $('#capture-label').textContent = slab ? ['Graded slab', slabGradeLabel()].filter(Boolean).join(' · ') : 'Raw card';
    };
    const matchCertificate = async () => {
      if (slabCert?.company !== 'PSA' || !canUseCertificate(slabCert) || slabCert.number === triedCert) return false;
      triedCert = slabCert.number;
      const matched = await matchSlabCertificate(control, revision);
      if (!control.signal.aborted) showType();
      return matched;
    };
    if (slabFrames) {
      status('#scan-status', auto ? 'Checking for a slab label or barcode…' : 'Reading the slab barcode…');
      code = await Promise.race([scanSlabCode(source, slabFrames[0]), stopped]);
      if (control.signal.aborted) return;
      if (code?.company) {
        slab = true;
        kind = 'slab';
        applySlabIdentity({ company: code.company, cert: code });
        showType();
        if (await matchCertificate()) return;
      }
    }
    const tesseract = await Promise.race([getOcr(), stopped]);
    if (control.signal.aborted) return;
    let failOcr;
    const ocrFailure = new Promise((_, reject) => {
      failOcr = reason => reject(new Error(String(reason)));
    });
    timeout = setTimeout(() => failOcr('OCR timed out'), 45000);
    const startup = tesseract.createWorker(auto || slab ? ['eng', 'jpn'] : ['jpn', 'eng'], tesseract.OEM.LSTM_ONLY, {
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

    if (auto && !slab) {
      timeout = setTimeout(() => failOcr('Slab detection timed out'), 25000);
      const label = await Promise.race([detectSlab(worker, source, slabFrames[0], code), ocrFailure, stopped]);
      clearTimeout(timeout);
      if (control.signal.aborted) return;
      if (label) {
        slab = true;
        kind = 'slab';
        applySlabIdentity(label);
        showType();
        if (await matchCertificate()) return;
      }
      if (control.signal.aborted) return;
    }
    updateSearchHint();
    showType();
    const canvases = slab ? slabFrames : framesFor(false);
    const photo = adjusted ? canvases[0] : source;
    if (adjusted) drawPhoto($('#photo-preview'), photo, 480);
    let fallback;
    let catalogFailed = false;
    for (const [index, canvas] of canvases.entries()) {
      status('#scan-status', index ? 'Checking another view of the photo…' : 'Reading the card name and collector number…');
      status('#search-status', '');
      timeout = setTimeout(() => failOcr('OCR timed out'), 30000);
      const found = await Promise.race([readCard(worker, canvas, slab, code, photo), ocrFailure, stopped]);
      clearTimeout(timeout);
      if (control.signal.aborted) return;
      if (slab) {
        applySlabIdentity(found.slabIdentity);
        showType();
        if (await matchCertificate()) return;
        if (control.signal.aborted) return;
        if (found.label?.number && (!found.denominator || numberKey(found.label.number) === numberKey(found.number))) {
          if (await matchSlabLabel(found.label, control, revision)) return;
          if (control.signal.aborted) return;
        }
      }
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
        if (!ranked.auto && ranked.language) updateLanguage(ranked.language);
        showCandidates(ranked.candidates, ranked.likely, ranked.auto);
        const language = ranked.candidates[0].language === 'ja' ? 'Japanese' : 'English';
        return status('#scan-status', (ranked.auto ? language + (slab ? ' slab matched.' : ' card matched.') + ' Check the printing in the result.' :
          'Photo scanned. Confirm the card and its language below.') +
          (slab ? (grade.company && grade.score ? ' Check the grader and grade against the label.' :
            ' Select the grader and grade after confirming the card.') : ''));
      }
      if (ranked?.suggest && (!fallback || ranked.score < fallback.score)) fallback = ranked;
    }
    if (fallback) {
      if (fallback.language) updateLanguage(fallback.language);
      showCandidates(fallback.candidates);
      return status('#scan-status', 'Check the suggested cards below. If none match, adjust the photo and scan again.');
    }
    status('#search-status', '');
    if (slab && (verificationUrl(slabCert) || certificateSalesUrl(slabCert))) {
      return status('#scan-status', 'Certificate read. Open the certificate or graded sales search below, or scan a clear photo of the front.');
    }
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

function prefersNativeCamera() {
  const agent = navigator.userAgent;
  return navigator.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/i.test(agent) ||
    (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1);
}

cameraButton.onclick = async () => {
  if (prefersNativeCamera() || !navigator.mediaDevices?.getUserMedia || !cameraDialog.showModal) return $('#camera').click();
  if (cameraDialog.open) return;
  const request = ++cameraRequest;
  captureButton.disabled = true;
  cameraGuide.classList.toggle('slab', scanMode !== 'raw');
  $('#camera-hint').textContent = scanMode !== 'raw'
    ? 'Fit the whole card or holder in the frame. If there is a slab label, keep it sharp.'
    : 'Keep all four corners inside the guide. Hold steady and tilt slightly if there’s glare.';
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
window.addEventListener('pagehide', () => {
  if (cameraDialog.open) dismissCamera();
});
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
  selectedPhoto = { source: cropSource, corners: cropPoints, adjusted: true };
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
