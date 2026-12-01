import { artUrl, parseQuery, withRequestTimeout } from './data.js';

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
      values[i] = values[i + 1] = values[i + 2] = luminance > threshold ? 255 : 0;
    }
    context.putImageData(pixels, padding, padding);
  }
  return crop;
}

function titleWords(text, language) {
  const normal = text.normalize('NFKC');
  if (language === 'ja') {
    return (normal.replace(/\s+/g, '').match(/[\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Han}ー]{3,}/gu) || [])
      .sort((a, b) => b.length - a.length).slice(0, 3);
  }
  return (normal.match(/[a-z][a-z'-]{2,}/gi) || [])
    .map(word => word.replace(/(?:vmax|vstar|gx|ex)$/i, '') || word)
    .filter(word => !/^(the|and|has|rgb|vmax|vstar|stage|evolves|from|pokemon|energy|trainer|basic|weakness|resistance)$/i.test(word))
    .sort((a, b) => b.length - a.length).slice(0, 3);
}

export async function readCard(worker, canvas, language, slab) {
  await worker.setParameters({ tessedit_pageseg_mode: '11' });
  const { data } = await worker.recognize(canvas);
  const text = data.text.normalize('NFKC');
  const grade = text.match(/\b(PSA|CGC|BGS|SGC|TAG|ACE)\s*(10|[1-9](?:\.5)?)\b/i);
  await worker.setParameters({ tessedit_pageseg_mode: '7' });
  const regions = slab
    ? [[.12, .22, .73, .15]]
    : [[.18, .03, .40, .059], [.08, .024, .70, .10]];
  const earlyText = text.split('\n').filter(line => line.trim()).slice(0, 4);
  const words = [];
  for (const region of regions) {
    const line = await worker.recognize(cropped(canvas, region, 115));
    words.push(...titleWords(line.data.text, language));
  }
  if (language === 'en' || !words.length) words.push(...earlyText.flatMap(line => titleWords(line, language)));
  const footer = await worker.recognize(cropped(canvas, slab ? [.09,.80,.80,.16] : [.04,.926,.72,.058], 125));
  const footerText = footer.data.text.replace(/\n/g, ' ');
  const footerNumber = parseQuery(footerText);
  const number = footerNumber.denominator ? footerNumber : parseQuery(text);
  return { ...number, grade, words: [...new Set(words)].slice(0, 4) };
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

export async function rankByArtwork(cards, canvas, slab, controllerSignal) {
  const layouts = slab
    ? [[.16,.31,.68,.57], [.12,.26,.76,.63], [.22,.35,.56,.52]]
    : [[.04,.12,.92,.68], [.12,.20,.76,.57], [.19,.24,.62,.5], [.23,.28,.54,.45]];
  const samples = layouts.map(layout => fingerprint(canvas, layout));
  const rankings = [];
  const queue = cards.slice(0, 100).entries();
  await withRequestTimeout(11500, signal =>
    Promise.all(Array.from({ length: 8 }, async () => {
      for (const [index, card] of queue) {
        if (signal.aborted) return;
        const score = await photoDistance(card, samples, signal);
        if (Number.isFinite(score)) rankings.push({ index, score });
      }
    })), controllerSignal);
  const scores = new Map(rankings.map(({ index, score }) => [index, score]));
  const ranked = cards.map((card, index) => ({ card, score: scores.get(index) ?? Infinity }))
    .sort((a, b) => a.score - b.score);
  return { cards: ranked.map(row => row.card), likely: ranked[0]?.score < 38 && (!ranked[1] || ranked[1].score - ranked[0].score >= 3) };
}
