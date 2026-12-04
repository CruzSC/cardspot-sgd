import { scanAsset } from './photo-tools.js';

export const graders = ['PSA', 'CGC', 'BGS', 'SGC', 'TAG', 'ACE', 'ARS', 'Other'];
export const scores = ['10','9.5','9','8.5','8','7.5','7','6.5','6','5.5','5','4.5','4','3.5','3','2.5','2','1.5','1','Authentic'];
export const gradeTiers = { CGC: 'Pristine', BGS: 'Black Label' };
const certPattern = /^\d{6,12}$/;
const gradeScore = '(10|[1-9](?:\\.5)?|Authentic)';
const companies = '(PSA|CGC|BGS|SGC|TAG|ACE|ARS)';
const adjacentGrade = new RegExp('\\b' + companies + '\\s*[:.-]?\\s*' + gradeScore + '(?![\\d.])\\b', 'i');
const namedGrade = new RegExp('\\b(?:GEM\\s*(?:MINT|MT)|PRISTINE|BLACK\\s+LABEL|MINT|NM[- ]?MT|EX[- ]?MT|GRADE)[^\\p{L}\\p{N}]*' + gradeScore + '(?![\\d.])\\b', 'iu');
const psaUrl = 'https://www.psacard.com/cert/';
let decoder;

export function parseSlabCode(value) {
  value = value.normalize('NFKC').trim();
  if (certPattern.test(value)) return { number: value, company: '' };
  try {
    const url = new URL(value);
    const match = /^\/cert\/(\d{6,12})(?:\/psa)?\/?$/i.exec(url.pathname);
    if (url.protocol === 'https:' && ['psacard.com', 'www.psacard.com'].includes(url.hostname) && match) {
      return { number: match[1], company: 'PSA' };
    }
    const cgc = /^\/certlookup\/(\d{6,12})(?:\/[^/]*)?\/?$/i.exec(url.pathname);
    if (url.protocol === 'https:' && ['cgccards.com', 'www.cgccards.com'].includes(url.hostname) && cgc) {
      return { number: cgc[1], company: 'CGC' };
    }
  } catch { /* Some slab barcodes carry only the printed number. */ }
  return null;
}

export function parseCertQuery(value) {
  const input = value.normalize('NFKC').trim();
  const code = parseSlabCode(input);
  if (code?.company) return code;
  const prefixed = new RegExp('^' + companies + '(?:\\s+CERT(?:IFICATION)?(?:\\s+(?:NO\\.?|NUMBER))?)?\\s*#?\\s*(\\d{6,12})$', 'i').exec(input);
  return prefixed ? { company: prefixed[1].toUpperCase(), number: prefixed[2] } : null;
}

export function gradedQuery(value) {
  const input = value.normalize('NFKC').trim();
  const grades = new RegExp('\\b' + companies + '\\s*(?:(Pristine|Black\\s+Label|Gem\\s+(?:Mint|MT))\\s+)?' +
    gradeScore + '(?![\\d./-])\\b(?:\\s+(Pristine|Black\\s+Label|Gem\\s+(?:Mint|MT))\\b)?', 'i');
  const match = grades.exec(input);
  if (!match) return { query: input };
  const company = match[1].toUpperCase();
  const score = /^authentic$/i.test(match[3]) ? 'Authentic' : match[3];
  const tier = gradeTiers[company];
  return { query: input.replace(match[0], ' ').trim(), company, score,
    tier: tier && (match[2] || match[4])?.replace(/\s+/g, ' ').toLowerCase() === tier.toLowerCase() ? tier : '' };
}

export function slabCardLabel(text) {
  const label = text.normalize('NFKC');
  const numberLines = label.replace(/\bCERT(?:IFICATION)?(?:\s*(?:NO\.?|NUMBER))?\s*[:#-]?\s*\d{6,12}\b/gi, '');
  const full = numberLines.match(/\b([A-Z]{0,4}\d{1,4})\s*\/\s*(\d{1,4})\b/i);
  const hashNumbers = [...numberLines.matchAll(/#\s*([A-Z]{0,4}\d{1,4})(?![\p{L}\p{N}])/giu)];
  const number = full?.[1] || hashNumbers.sort((a, b) => b[1].length - a[1].length)[0]?.[1] || '';
  const setId = label.match(/\b(?:SV|SM|XY|BW|SWSH|S|M)\d{1,2}(?:\.\d)?[A-Z]?\b/i)?.[0];
  const language = /\b(?:JAPANESE|JPN|JP)\b/i.test(label) ? 'ja' :
    /\b(?:ENGLISH|ENG)\b/i.test(label) ? 'en' : '';
  return { text: label, number, denominator: full?.[2] || '', setId, language };
}

function loadDecoder() {
  if (!decoder) decoder = import(scanAsset('zxing.min.js')).then(() => globalThis.ZXing).catch(() => {
    decoder = undefined;
    return null;
  });
  return decoder;
}

export async function scanSlabCode(original, frame) {
  const z = await loadDecoder();
  if (!z) return null;
  const reader = new z.MultiFormatReader();
  reader.setHints(new Map([
    [z.DecodeHintType.POSSIBLE_FORMATS, [z.BarcodeFormat.QR_CODE, z.BarcodeFormat.CODE_128, z.BarcodeFormat.CODE_39, z.BarcodeFormat.ITF]],
    [z.DecodeHintType.TRY_HARDER, true]
  ]));
  for (const source of new Set([frame, original])) {
    // A front label is usually in the upper third. Search the full frame for a back QR.
    const label = document.createElement('canvas');
    label.width = source.width;
    label.height = Math.max(1, Math.round(source.height * .38));
    label.getContext('2d').drawImage(source, 0, 0);
    for (const canvas of [label, source]) {
      try {
        const bitmap = new z.BinaryBitmap(new z.HybridBinarizer(new z.HTMLCanvasElementLuminanceSource(canvas)));
        const cert = parseSlabCode(reader.decodeWithState(bitmap).getText().trim());
        if (cert) return { ...cert, source: 'Barcode' };
      } catch { /* Continue with another crop or OCR. */ }
    }
  }
  return null;
}

export function readSlabIdentity(text, code) {
  const direct = adjacentGrade.exec(text);
  const printed = [...new Set(text.match(/\b\d{6,12}\b/g) ?? [])];
  const explicitCert = text.match(/\bCERT(?:IFICATION)?(?:\s*(?:NO\.?|NUMBER))?\s*[:#-]?\s*(\d{6,12})\b/i)?.[1];
  const company = code?.company || new RegExp('\\b' + companies + '\\b', 'i').exec(text)?.[1].toUpperCase() ||
    (code?.number && printed.includes(code.number) && /\bGEM\s+MT\b/i.test(text) ? 'PSA' : '');
  const score = direct?.[1].toUpperCase() === company ? direct[2] : company ? namedGrade.exec(text)?.[1] : '';
  const tier = gradeTiers[company];
  const number = code?.number || explicitCert || (company && printed.length === 1 ? printed[0] : '');
  return { company, score: score?.toLowerCase() === 'authentic' ? 'Authentic' : score || '',
    tier: tier && text.toLowerCase().includes(tier.toLowerCase()) ? tier : '',
    cert: number ? { number, company, source: code ? 'Barcode' : 'Label OCR' } : null };
}

export function agreedCertificate(reads) {
  const clean = reads.map(value => value.trim().replace(/[ \t]/g, ''));
  return clean.length >= 2 && certPattern.test(clean[0]) && clean.every(value => value === clean[0]) ? clean[0] : '';
}

export function canUseCertificate(cert) {
  return Boolean(cert?.number && (cert.source !== 'Label OCR' || cert.confirmed));
}

export function slabLabelEvidence(text, code, identity = readSlabIdentity(text, code)) {
  if (code?.company) return true;
  const gradeLabel = /\b(?:GEM\s*(?:MT|MINT)|PRISTINE|BLACK\s+LABEL|NM[- ]?MT|EX[- ]?MT)\b/i.test(text);
  const explicitCert = /\bCERT(?:IFICATION)?\s*(?:(?:NO\.?|NUMBER)\s*)?[:#-]?\s*\d{6,12}\b/i.test(text);
  return Boolean((identity.company && (identity.score || identity.cert || gradeLabel)) ||
    (gradeLabel && (explicitCert || (code?.number && text.includes(code.number)))));
}

export function verificationUrl(cert) {
  if (!certPattern.test(cert?.number ?? '')) return '';
  if (cert.company === 'PSA') return psaUrl + cert.number + '/psa';
  if (cert.company === 'CGC') return 'https://www.cgccards.com/certlookup/' + cert.number + '/';
  if (cert.company === 'BGS') return 'https://www.beckett.com/grading/card-lookup?item_type=BGS&item_id=' + cert.number;
  return '';
}

export function certificateSalesUrl(cert) {
  if (!['PSA', 'CGC', 'BGS', 'SGC'].includes(cert?.company) || !certPattern.test(cert.number)) return '';
  return 'https://app.cardladder.com/search?' + new URLSearchParams({ cert: cert.number, grader: cert.company.toLowerCase() });
}
