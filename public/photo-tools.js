export function canvasFrom(source, width, height) {
  const scale = Math.min(1, 1920 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function scanAsset(file) {
  return new URL('./scanner-assets/' + file, import.meta.url).href;
}

export async function decodePhoto(file) {
  const url = URL.createObjectURL(file);
  const photo = new Image();
  try {
    photo.src = url;
    await photo.decode();
    return canvasFrom(photo, photo.naturalWidth, photo.naturalHeight);
  } catch {
    const header = new TextDecoder().decode(await file.slice(4, 12).arrayBuffer());
    if (!/\.hei[cf]$/i.test(file.name ?? '') && !/^image\/hei[cf]/i.test(file.type) &&
        !/^ftyp(?:hei[cfmsx]|hev[cmxs]|mif1|msf1)/.test(header)) throw new Error('Unsupported photo');
    const { heicTo } = await import(scanAsset('heic-to.js'));
    const bitmap = await heicTo({ blob: file, type: 'bitmap' });
    try {
      return canvasFrom(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

const clamp = value => Math.max(0, Math.min(1, value));
export function bounds(left, top, right, bottom) {
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}

export function guideCorners(video, guide) {
  // Match the pixels visible through the centered object-fit: cover preview.
  const viewport = video.getBoundingClientRect();
  const frame = guide.getBoundingClientRect();
  const scale = Math.max(viewport.width / video.videoWidth, viewport.height / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  const left = viewport.left + (viewport.width - width) / 2;
  const top = viewport.top + (viewport.height - height) / 2;
  const corners = bounds((frame.left - left) / width, (frame.top - top) / height,
    (frame.right - left) / width, (frame.bottom - top) / height);
  if (corners.flat().some(value => value < 0 || value > 1)) return null;
  return corners;
}

export function rotatePhoto(source) {
  const rotated = document.createElement('canvas');
  rotated.width = source.height;
  rotated.height = source.width;
  const context = rotated.getContext('2d');
  context.translate(rotated.width, 0);
  context.rotate(Math.PI / 2);
  context.drawImage(source, 0, 0);
  return rotated;
}

export function validCorners(points) {
  return points.every(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % 4];
    const [fx, fy] = points[(i + 2) % 4];
    return (nx - x) * (fy - ny) - (ny - y) * (fx - nx) > .003;
  });
}

export function adjustCorner(points, index, x, y) {
  const moved = points.map((point, i) => i === index ? [clamp(x), clamp(y)] : point);
  return validCorners(moved) ? moved : points;
}

export function rectifyPhoto(source, points, slab, padding = 0) {
  const [p0, p1, p2, p3] = points.map(([x, y]) => [x * (source.width - 1), y * (source.height - 1)]);
  const dx1 = p1[0] - p2[0], dx2 = p3[0] - p2[0];
  const dy1 = p1[1] - p2[1], dy2 = p3[1] - p2[1];
  const dx3 = p0[0] - p1[0] + p2[0] - p3[0], dy3 = p0[1] - p1[1] + p2[1] - p3[1];
  const cross = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / cross;
  const h = (dx1 * dy3 - dx3 * dy1) / cross;
  const ax = p1[0] - p0[0] + g * p1[0], bx = p3[0] - p0[0] + h * p3[0];
  const ay = p1[1] - p0[1] + g * p1[1], by = p3[1] - p0[1] + h * p3[1];
  const edge = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const crop = document.createElement('canvas');
  const aspect = slab ? .59 : 63 / 88;
  crop.height = Math.round(Math.min(1500, Math.max(420, edge(p0, p3), edge(p1, p2))));
  crop.width = Math.round(crop.height * aspect);
  const { width, height } = crop;
  const context = crop.getContext('2d');
  const pixels = source.getContext('2d').getImageData(0, 0, source.width, source.height).data;
  const output = context.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1) * (1 + 2 * padding) - padding;
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1) * (1 + 2 * padding) - padding;
      const w = g * u + h * v + 1;
      const sx = clamp((ax * u + bx * v + p0[0]) / w / (source.width - 1)) * (source.width - 1);
      const sy = clamp((ay * u + by * v + p0[1]) / w / (source.height - 1)) * (source.height - 1);
      const ix = Math.floor(sx), iy = Math.floor(sy);
      const tx = sx - ix, ty = sy - iy;
      const left = 4 * (iy * source.width + ix);
      const right = left + (ix + 1 < source.width ? 4 : 0);
      const next = iy + 1 < source.height ? 4 * source.width : 0;
      const index = 4 * (y * width + x);
      for (let channel = 0; channel < 4; channel++) {
        const a = pixels[left + channel] * (1 - tx) + pixels[right + channel] * tx;
        const b = pixels[left + next + channel] * (1 - tx) + pixels[right + next + channel] * tx;
        output.data[index + channel] = a * (1 - ty) + b * ty;
      }
    }
  }
  context.putImageData(output, 0, 0);
  return crop;
}
