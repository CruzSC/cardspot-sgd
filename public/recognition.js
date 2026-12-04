import { artUrl, parseQuery, withRequestTimeout } from './data.js';
import { agreedCertificate, readSlabIdentity, slabCardLabel, slabLabelEvidence } from './slab.js';

function cropped(canvas, [left, top, width, height], threshold) {
  const crop = document.createElement('canvas');
  const scale = Math.min(4, 1900 / (width * canvas.width));
  const contentWidth = Math.round(width * canvas.width * scale);
  const contentHeight = Math.round(height * canvas.height * scale);
  const padding = 20;
  crop.width = contentWidth + 2 * padding;
  crop.height = contentHeight + 2 * padding;
  const context = crop.getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, crop.width, crop.height);
  context.drawImage(canvas, left * canvas.width, top * canvas.height, width * canvas.width, height * canvas.height,
    padding, padding, contentWidth, contentHeight);
  if (threshold) {
    const pixels = context.getImageData(padding, padding, contentWidth, contentHeight);
    const values = pixels.data;
    for (let i = 0; i < values.length; i += 4) {
      const luminance = (values[i] * 3 + values[i + 1] * 6 + values[i + 2]) / 10;
      const light = luminance > Math.abs(threshold);
      values[i] = values[i + 1] = values[i + 2] = light === (threshold > 0) ? 255 : 0;
    }
    context.putImageData(pixels, padding, padding);
  }
  return crop;
}

export async function detectSlab(worker, original, frame, code) {
  await worker.setParameters({ tessedit_pageseg_mode: '6' });
  for (const source of new Set([frame, original])) {
    const { data } = await worker.recognize(cropped(source, [.05, .02, .9, .34], 0));
    const text = data.text.normalize('NFKC');
    const identity = readSlabIdentity(text, code);
    if (slabLabelEvidence(text, code, identity)) return identity;
  }
  return null;
}

function titleWords(text, language) {
  const normal = text.normalize('NFKC');
  if (language === 'ja') {
    const compact = normal.replace(/[ \t]+/g, '');
    const katakana = compact.match(/[\p{Script=Katakana}ー]{2,}/gu) ?? [];
    const japanese = compact.match(/[\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Han}ー]{2,}/gu) ?? [];
    return [...new Set([...katakana, ...japanese])].filter(word => !/^ー+$/.test(word)).slice(0, 3);
  }
  return (normal.replace(/([a-z])([A-Z])/g, '$1 $2').match(/[a-z][a-z'-]{2,}/gi) || [])
    .map(word => word.replace(/(?:vmax|vstar|gx|ex)$/i, '') || word)
    .filter(word => !/^(the|and|has|rgb|vmax|vstar|stage|evolves|from|pokemon|energy|trainer|basic|weakness|resistance)$/i.test(word))
    .sort((a, b) => b.length - a.length).slice(0, 3);
}

async function readCertificateDigits(worker, label, blocks) {
  const lines = blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)) ?? [];
  const marked = lines.find(entry => /^\s*CERT(?:IFICATION)?\b/i.test(entry.text) &&
    entry.words.slice(1).some(word => /\d/.test(word.text)));
  const standalone = lines.filter(entry => /^\d{6,12}$/.test(entry.text.replace(/\s/g, '')));
  const line = marked ?? (standalone.length === 1 ? standalone[0] : null);
  if (!line) return '';
  const digits = line.words.slice(marked ? 1 : 0).filter(word => /\d/.test(word.text));
  if (!digits.length) return '';
  const { y0, y1 } = line.bbox;
  const padding = (y1 - y0) * .3;
  const left = Math.max(marked ? line.words[0].bbox.x1 : 0, digits[0].bbox.x0 - padding);
  const right = Math.min(label.width, digits.at(-1).bbox.x1 + padding);
  const top = Math.max(0, y0 - padding);
  const bottom = Math.min(label.height, y1 + padding);
  const region = [left / label.width, top / label.height, (right - left) / label.width, (bottom - top) / label.height];
  if (region[2] < .1 || region[3] < .01) return '';
  const reads = [];
  try {
    for (const [mode, threshold] of [['7', 0], ['13', 155]]) {
      await worker.setParameters({ tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: mode });
      const { data } = await worker.recognize(cropped(label, region, threshold));
      reads.push(data.text);
    }
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '6' });
  }
  return agreedCertificate(reads);
}

export async function readCard(worker, canvas, slab, code = null, original = canvas) {
  await worker.setParameters({ tessedit_pageseg_mode: '11' });
  const { data } = await worker.recognize(canvas);
  const text = data.text.normalize('NFKC');
  let slabIdentity = null;
  let labelText = '';
  if (slab) {
    await worker.setParameters({ tessedit_pageseg_mode: '6' });
    const labelCanvas = cropped(canvas, [.06, .02, .88, .28], 0);
    const { data: label } = await worker.recognize(labelCanvas, {}, { blocks: !code });
    labelText = label.text.normalize('NFKC') + '\n' + text.split('\n').filter(line => line.trim()).slice(0, 12).join('\n');
    slabIdentity = readSlabIdentity(labelText, code);
    if (!code && slabIdentity.company) {
      let number = await readCertificateDigits(worker, labelCanvas, label.blocks);
      if (!number && original !== canvas) {
        const originalLabel = cropped(original, [.03, .01, .94, .36], 0);
        const { data: second } = await worker.recognize(originalLabel, {}, { blocks: true });
        number = await readCertificateDigits(worker, originalLabel, second.blocks);
      }
      if (number) slabIdentity.cert = { number, company: slabIdentity.company, source: 'Label OCR', confirmed: true };
    }
    if (slabIdentity.company && !slabIdentity.score) {
      const areas = [[canvas, [.59, .02, .34, .26]], [original, [.54, .04, .44, .28]]];
      for (const [image, area] of areas) {
        const { data: gradeColumn } = await worker.recognize(cropped(image, area, 0));
        const read = readSlabIdentity(slabIdentity.company + '\n' + gradeColumn.text.normalize('NFKC'), code);
        if (read.score) {
          slabIdentity.score = read.score;
          slabIdentity.tier ||= read.tier;
          break;
        }
      }
    }
  }
  const earlyText = text.split('\n').filter(line => line.trim()).slice(0, 10);
  const titles = [];
  if (!slab) {
    await worker.setParameters({ tessedit_pageseg_mode: '7' });
    const { data: title } = await worker.recognize(cropped(canvas, [.18, .03, .40, .059], 115));
    titles.push(title.text);
  }
  await worker.setParameters({ tessedit_pageseg_mode: '11' });
  const { data: heading } = await worker.recognize(cropped(canvas, slab ? [.12,.22,.76,.18] : [.08,.025,.76,.225], 0));
  titles.push(...heading.text.split('\n').filter(line => line.trim()).slice(0, 5));
  const words = Object.fromEntries(['en', 'ja'].map(language => [
    language, [...new Set([...titles, ...earlyText].flatMap(line => titleWords(line, language)))].slice(0, 4)
  ]));
  await worker.setParameters({ tessedit_pageseg_mode: '7' });
  const footer = await worker.recognize(cropped(canvas, slab ? [.09,.80,.80,.16] : [.035,.91,.45,.076], 0));
  let footerText = footer.data.text.normalize('NFKC').replace(/\n/g, ' ');
  let identity = [footerText, text].map(parseQuery).find(result => result.denominator);
  if (!identity && !slab) {
    await worker.setParameters({ tessedit_pageseg_mode: '11' });
    const { data: numbers } = await worker.recognize(cropped(canvas, [.035,.79,.48,.195], 145));
    footerText += '\n' + numbers.text.normalize('NFKC');
    const parsed = parseQuery(footerText);
    if (parsed.denominator) identity = parsed;
  }
  let japaneseNumber = false;
  if (!identity) {
    // Foil and sleeves can make the slash between the two three-digit numbers look like a 7.
    const misread = (footerText + '\n' + text).match(/\b(?:1(?=\d{7}))?(\d{3})\s*[7|Il\\]\s*(\d{3})\s*\/?\s*(?=(?:SAR|AR|RR|UR|SR|HR)\b)/i);
    if (misread) {
      identity = { number: misread[1], denominator: misread[2] };
      japaneseNumber = true;
    }
  }
  if (!identity && !slab) {
    await worker.setParameters({ tessedit_char_whitelist: '0123456789/', tessedit_pageseg_mode: '11' });
    const { data: numbers } = await worker.recognize(cropped(canvas, [.095,.865,.37,.125], -180));
    await worker.setParameters({ tessedit_char_whitelist: '' });
    const parsed = parseQuery(numbers.text);
    if (parsed.denominator) identity = parsed;
  }
  const label = slab ? slabCardLabel(labelText) : null;
  const number = identity?.number || label?.number || '';
  const set = (label?.setId || footerText.match(/\b(?:SV|SM|XY|BW|S|M)\d{1,2}(?:\.\d)?[A-Z]?\b/i)?.[0])?.toLowerCase();
  const languageHint = label?.language || (japaneseNumber ? 'ja' : '');
  return { number, denominator: identity?.denominator, set, languageHint, slabIdentity, label, words };
}

function fingerprint(image, segment = [0, 0, 1, 1]) {
  const canvas = document.createElement('canvas');
  canvas.width = 14;
  canvas.height = 19;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const [x, y, width, height] = segment;
  context.drawImage(image, image.width * x, image.height * y, image.width * width, image.height * height,
    0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

function difference(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    const sourceLight = (a[i] + a[i + 1] + a[i + 2]) / 3;
    const cardLight = (b[i] + b[i + 1] + b[i + 2]) / 3;
    for (let channel = 0; channel < 3; channel++) {
      sum += Math.abs((a[i + channel] - sourceLight) - (b[i + channel] - cardLight));
    }
    sum += 0.7 * Math.abs(sourceLight - cardLight);
  }
  return sum / (a.length / 4);
}

async function photoDistance(card, samples, signal) {
  try {
    const url = artUrl(card);
    if (!url) return Infinity;
    const response = await fetch(url, { signal });
    if (!response.ok) return Infinity;
    const bitmap = await createImageBitmap(await response.blob());
    try {
      const target = fingerprint(bitmap, [.04, .12, .92, .68]);
      return Math.min(...samples.map(sample => difference(target, sample)));
    } finally { bitmap.close(); }
  } catch { return Infinity; }
}

export async function rankByArtwork(candidates, canvases, slab, controllerSignal) {
  const layouts = slab
    ? [[.16,.31,.68,.57], [.12,.26,.76,.63], [.22,.35,.56,.52]]
    : [[.04,.12,.92,.68], [.12,.20,.76,.57], [.19,.24,.62,.5], [.23,.28,.54,.45]];
  const samples = canvases.flatMap(canvas => layouts.map(layout => fingerprint(canvas, layout)));
  const rankings = [];
  const queue = candidates.slice(0, 100).entries();
  await withRequestTimeout(11500, signal =>
    Promise.all(Array.from({ length: 8 }, async () => {
      for (const [index, candidate] of queue) {
        if (signal.aborted) return;
        const score = await photoDistance(candidate.match, samples, signal);
        if (Number.isFinite(score)) rankings.push({ index, score });
      }
    })), controllerSignal);
  const scores = new Map(rankings.map(({ index, score }) => [index, score]));
  const ranked = candidates.map((candidate, index) => {
    const distance = scores.get(index) ?? Infinity;
    return { candidate, distance, score: (Number.isFinite(distance) ? distance : 180) - candidate.evidence };
  })
    .sort((a, b) => a.score - b.score);
  const first = ranked[0];
  const gap = (ranked[1]?.score ?? Infinity) - first.score;
  const otherLanguage = ranked.find(row => row.candidate.language !== first.candidate.language);
  const languageGap = (otherLanguage?.score ?? Infinity) - first.score;
  return {
    candidates: ranked.map(row => row.candidate),
    score: first.score,
    likely: first.distance < 38 && gap >= 3,
    auto: (first.distance < 38 && gap >= 8) ||
      (first.distance < 85 && first.candidate.evidence >= 15 && gap >= 16) ||
      (first.candidate.evidence >= 36 && gap >= 14),
    language: first.distance < 95 && first.candidate.evidence >= 10 && languageGap >= 14 ? first.candidate.language : '',
    plausible: first.distance < 65 || (first.distance < 85 && first.candidate.evidence >= 15) ||
      first.candidate.evidence >= 30,
    suggest: first.distance < 85 || (first.distance < 95 && first.candidate.evidence >= 7 && gap >= 12) ||
      (first.distance < 99 && first.candidate.evidence >= 15) || first.candidate.evidence >= 22
  };
}
