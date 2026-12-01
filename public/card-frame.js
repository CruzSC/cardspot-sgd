import { rectifyPhoto, validCorners } from './photo-tools.js';

const CARD_ASPECT = 63 / 88;

function findCardCorners(canvas, aspect) {
  const { width, height } = canvas;
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const samples = [[3, 3], [width - 4, 3], [width - 4, height - 4], [3, height - 4]]
    .map(([x, y]) => pixels.subarray(4 * (y * width + x), 4 * (y * width + x) + 3));
  const background = [0, 1, 2].map(channel => samples.reduce((sum, sample) => sum + sample[channel], 0) / 4);
  const distance = (r, g, b) => Math.abs(r - background[0]) + Math.abs(g - background[1]) + Math.abs(b - background[2]);
  const variation = Math.max(...samples.map(color => distance(...color)));
  if (variation > 65) return null;

  // Keep the largest foreground region so a speck on the table cannot move a corner.
  const foreground = new Uint8Array(width * height);
  const tolerance = Math.max(55, variation * 1.5);
  for (let i = 0; i < foreground.length; i++) {
    foreground[i] = distance(pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]) > tolerance;
  }
  const region = new Int32Array(foreground.length);
  let largest = 0;
  let corners;
  for (let index = 0; index < foreground.length; index++) {
    if (!foreground[index]) continue;
    region[0] = index;
    foreground[index] = 0;
    let size = 1;
    const extremes = [Infinity, -Infinity, -Infinity, Infinity];
    const points = [];
    for (let i = 0; i < size; i++) {
      const at = region[i];
      const x = at % width, y = Math.floor(at / width);
      const sum = x + y, difference = x - y;
      if (sum < extremes[0]) { extremes[0] = sum; points[0] = [x, y]; }
      if (difference > extremes[1]) { extremes[1] = difference; points[1] = [x, y]; }
      if (sum > extremes[2]) { extremes[2] = sum; points[2] = [x, y]; }
      if (difference < extremes[3]) { extremes[3] = difference; points[3] = [x, y]; }
      if (x > 0 && foreground[at - 1]) { foreground[at - 1] = 0; region[size++] = at - 1; }
      if (x + 1 < width && foreground[at + 1]) { foreground[at + 1] = 0; region[size++] = at + 1; }
      if (foreground[at - width]) { foreground[at - width] = 0; region[size++] = at - width; }
      if (foreground[at + width]) { foreground[at + width] = 0; region[size++] = at + width; }
    }
    if (size > largest) { largest = size; corners = points; }
  }
  if (largest < width * height * .13 || corners.some(([x, y]) => x < 3 || x > width - 4 || y < 3 || y > height - 4)) return null;
  const length = (a, b) => Math.hypot(corners[a][0] - corners[b][0], corners[a][1] - corners[b][1]);
  const horizontal = (length(0, 1) + length(2, 3)) / 2;
  const vertical = (length(1, 2) + length(3, 0)) / 2;
  if (Math.abs(horizontal / vertical - aspect) > .19 || largest < horizontal * vertical * .57) return null;
  const points = corners.map(([x, y]) => [x / (width - 1), y / (height - 1)]);
  return validCorners(points) ? points : null;
}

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

function rotate(canvas, angle, width = canvas.width, height = canvas.height) {
  const rotated = document.createElement('canvas');
  rotated.width = width;
  rotated.height = height;
  const context = rotated.getContext('2d', { willReadFrequently: true });
  context.translate(width / 2, height / 2);
  context.rotate(angle * Math.PI / 180);
  context.drawImage(canvas, -width / 2, -height / 2, width, height);
  return rotated;
}

function findFrame(canvas, aspect, minWidth) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d');
  const rgb = context.getImageData(0, 0, width, height).data;
  const xs = gradientScores(rgb, width, height, true);
  const ys = gradientScores(rgb, width, height, false);
  const leftEdges = bestEdges(xs, .015, .42);
  const rightEdges = bestEdges(xs, .58, .99);
  const topEdges = bestEdges(ys, .015, .36);
  const bottomEdges = bestEdges(ys, .64, .99);
  let best;
  for (const left of leftEdges) {
    for (const right of rightEdges) {
      for (const top of topEdges) {
        for (const bottom of bottomEdges) {
          const w = right - left;
          const h = bottom - top;
          const aspectError = Math.abs(w / h - aspect);
          if (w < width * minWidth || h < height * .46 || aspectError > .11) continue;
          const strengths = [xs[left], xs[right], ys[top], ys[bottom]];
          if (Math.min(...strengths) < 22) continue;
          const score = strengths.reduce((a,b) => a + b,0) / 4 - 170 * aspectError + 16 * w * h / (width * height);
          if (score > (best?.score ?? 45)) best = { left, top, w, h, score };
        }
      }
    }
  }
  return best;
}

function cropFrame(source, width, height, frame, marginX, marginY) {
  const left = Math.max(0, frame.left - marginX);
  const top = Math.max(0, frame.top - marginY);
  const right = Math.min(width, frame.left + frame.w + marginX);
  const bottom = Math.min(height, frame.top + frame.h + marginY);
  const crop = document.createElement('canvas');
  crop.width = Math.round((right - left) * source.width / width);
  crop.height = Math.round((bottom - top) * source.height / height);
  crop.getContext('2d').drawImage(source, left * source.width / width, top * source.height / height,
    crop.width, crop.height, 0, 0, crop.width, crop.height);
  return crop;
}

export function cardFrames(canvas, slab = false) {
  const scale = 220 / Math.max(canvas.width, canvas.height);
  const width = Math.max(1, Math.round(canvas.width * scale));
  const height = Math.max(1, Math.round(canvas.height * scale));
  const aspect = slab ? .59 : CARD_ASPECT;
  const minWidth = Math.min(.46, .62 * aspect * height / width);
  const reduced = rotate(canvas, 0, width, height);
  const corners = width >= 24 && height >= 24 ? findCardCorners(reduced, aspect) : null;
  const aligned = corners ? [rectifyPhoto(canvas, corners, slab, .012)] : [];
  const originalFrame = findFrame(reduced, aspect, minWidth);
  let best = originalFrame;
  let angle = 0;
  for (const tilt of [-9, 9, -18, 18, -27, 27]) {
    const frame = findFrame(rotate(canvas, tilt, width, height), aspect, minWidth);
    if (frame && frame.score > (best?.score ?? 45) + (angle === 0 ? 7 : 0)) {
      best = frame;
      angle = tilt;
    }
  }
  if (!best) return [...aligned, canvas];
  const source = angle ? rotate(canvas, angle) : canvas;
  const margin = slab ? 3 : 2;
  const coverage = (best.w + 2 * margin) * (best.h + 2 * margin) / (width * height);
  // A card that already fills the photo can have stronger edges inside its border.
  if (coverage > .89 || (coverage > .75 &&
      Math.abs(best.w / best.h - aspect) >= Math.abs(width / height - aspect))) {
    return [...new Set([...aligned, source, canvas])];
  }
  const crop = cropFrame(source, width, height, best, margin, margin);
  if (!angle) return [...aligned, crop, canvas];
  const wider = cropFrame(source, width, height, best, Math.max(margin, best.w * .04), best.h * .12);
  return [...aligned, crop, wider, canvas];
}
