import { scanAsset } from './photo-tools.js';

export const graders = ['PSA', 'CGC', 'BGS', 'SGC', 'TAG', 'ACE', 'ARS', 'Other'];
export const scores = ['10','9.5','9','8.5','8','7.5','7','6.5','6','5.5','5','4.5','4','3.5','3','2.5','2','1.5','1','Authentic'];
export const gradeTiers = { CGC: 'Pristine', BGS: 'Black Label' };
const certPattern = /^\d{6,12}$/;
const gradeScore = '(10|[1-9](?:\\.5)?|Authentic)';
const companies = '(PSA|CGC|BGS|SGC|TAG|ACE|ARS)';
const adjacentGrade = new RegExp('\\b' + companies + '\\s*[:.-]?\\s*' + gradeScore + '(?![\\d.])\\b', 'i');
const namedGrade = new RegExp('\\b(?:GEM\\s*(?:MINT|MT)|PRISTINE|MINT|NM[- ]?MT|EX[- ]?MT|GRADE)[^\\p{L}\\p{N}]*' + gradeScore + '(?![\\d.])\\b', 'iu');
const psaUrl = 'https://www.psacard.com/cert/';
let decoder;

export function parseSlabCode(value) {
  if (certPattern.test(value)) return { number: value, company: '' };
  try {
    const url = new URL(value);
    const match = /^\/cert\/(\d{6,12})(?:\/psa)?\/?$/i.exec(url.pathname);
    if (url.protocol === 'https:' && ['psacard.com', 'www.psacard.com'].includes(url.hostname) && match) {
      return { number: match[1], company: 'PSA' };
    }
  } catch { /* Some slab barcodes carry only the printed number. */ }
  return null;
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

export function slabLabelEvidence(text, code, identity = readSlabIdentity(text, code)) {
  if (code?.company) return true;
  const gradeLabel = /\b(?:GEM\s*(?:MT|MINT)|PRISTINE|BLACK\s+LABEL|NM[- ]?MT|EX[- ]?MT)\b/i.test(text);
  const explicitCert = /\bCERT(?:IFICATION)?\s*(?:(?:NO\.?|NUMBER)\s*)?[:#-]?\s*\d{6,12}\b/i.test(text);
  return Boolean((identity.company && (identity.score || identity.cert || gradeLabel)) ||
    (gradeLabel && (explicitCert || (code?.number && text.includes(code.number)))));
}

export function verificationUrl(cert) {
  return cert?.company === 'PSA' && certPattern.test(cert.number) ? psaUrl + cert.number + '/psa' : '';
}
