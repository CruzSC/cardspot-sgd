const CARD_ASPECT = 63 / 88;

function gradientScores(rgb, width, height, vertical) {
  const axes = vertical ? width : height;
  const across = vertical ? height : width;
  const scores = new Array(axes).fill(0);
  for (let axis = 2; axis < axes - 2; axis++) {
    let sum = 0;
    const from = Math.round(across * .22);
    const to = Math.round(across * .78);
    for (let n = from; n < to; n += 2) {
      const a = 4 * (vertical ? n * width + axis - 2 : (axis - 2) * width + n);
      const b = 4 * (vertical ? n * width + axis + 2 : (axis + 2) * width + n);
      const strength = Math.abs(rgb[a] - rgb[b]) + Math.abs(rgb[a + 1] - rgb[b + 1]) + Math.abs(rgb[a + 2] - rgb[b + 2]);
      sum += Math.min(180, strength);
    }
    scores[axis] = sum / ((to - from) / 2);
  }
  return scores;
}

function bestEdges(scores, from, to) {
  const candidates = [];
  for (let i = Math.max(2, Math.floor(scores.length * from)); i < Math.min(scores.length - 2, scores.length * to); i++) {
    candidates.push(i);
  }
  const selected = [];
  for (const candidate of candidates.sort((a, b) => scores[b] - scores[a])) {
    if (selected.every(edge => Math.abs(edge - candidate) >= 5)) selected.push(candidate);
    if (selected.length === 8) break;
  }
  return selected;
}

export function cardFrame(canvas) {
  const scale = 200 / Math.max(canvas.width, canvas.height);
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(canvas.width * scale));
  small.height = Math.max(1, Math.round(canvas.height * scale));
  const { width, height } = small;
  const context = small.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, width, height);
  const rgb = context.getImageData(0, 0, width, height).data;
  const xs = gradientScores(rgb,width,height,true);
  const ys = gradientScores(rgb,width,height,false);
  let best;
  for (const left of bestEdges(xs, .015, .34)) {
    for (const right of bestEdges(xs, .66, .99)) {
      for (const top of bestEdges(ys, .015, .38)) {
        for (const bottom of bestEdges(ys, .64, .99)) {
          const w = right - left;
          const h = bottom - top;
          const aspectError = Math.abs(w / h - CARD_ASPECT);
          if (w < width * .48 || h < height * .46 || aspectError > .11) continue;
          const strengths = [xs[left], xs[right], ys[top], ys[bottom]];
          if (Math.min(...strengths) < 22) continue;
          const score = strengths.reduce((a,b) => a + b,0) / 4 - 170 * aspectError + 16 * w * h / (width * height);
          if (score > (best?.score ?? 45)) best = { left, top, w, h, score };
        }
      }
    }
  }
  if (!best) return canvas;
  const margin = 1;
  const coverage = (best.w + 2 * margin) * (best.h + 2 * margin) / (width * height);
  // A card that already fills the photo can have stronger edges inside its border.
  if (coverage > .89 || (coverage > .75 &&
      Math.abs(best.w / best.h - CARD_ASPECT) >= Math.abs(width / height - CARD_ASPECT))) return canvas;
  const crop = document.createElement('canvas');
  crop.width = Math.round((best.w + 2 * margin) * canvas.width / width);
  crop.height = Math.round((best.h + 2 * margin) * canvas.height / height);
  crop.getContext('2d').drawImage(canvas, (best.left - margin) * canvas.width / width,
    (best.top - margin) * canvas.height / height, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return crop;
}
