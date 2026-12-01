import { copyFile, mkdir, writeFile } from 'node:fs/promises';

const dependencies = new URL('../node_modules/', import.meta.url);
const assets = new URL('../public/scanner-assets/', import.meta.url);
const files = {
  'tesseract.js/dist/tesseract.min.js': 'tesseract.min.js',
  'tesseract.js/dist/worker.min.js': 'worker.min.js',
  'tesseract.js-core/tesseract-core-lstm.wasm.js': 'tesseract-core-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-simd-lstm.wasm.js': 'tesseract-core-simd-lstm.wasm.js',
  '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz': 'eng.traineddata.gz',
  '@tesseract.js-data/jpn/4.0.0_best_int/jpn.traineddata.gz': 'jpn.traineddata.gz',
  'tesseract.js-core/LICENSE': 'tesseract-LICENSE.txt',
  'heic-to/dist/heic-to.js': 'heic-to.js',
  'heic-to/LICENSE': 'heic-to-LICENSE.txt',
  '@zxing/library/umd/index.min.js': 'zxing.min.js',
  '@zxing/library/LICENSE': 'zxing-LICENSE.txt'
};

await mkdir(assets, { recursive: true });
await Promise.all(Object.entries(files).map(([source, target]) =>
  copyFile(new URL(source, dependencies), new URL(target, assets))));
await writeFile(new URL('sources.txt', assets), [
  'Tesseract.js 6.0.1 and Tesseract.js Core 6.0.0 (Apache-2.0)',
  'https://github.com/naptha/tesseract.js/tree/v6.0.1',
  'https://github.com/naptha/tesseract.js-core/tree/v6.0.0',
  'https://github.com/tesseract-ocr/tessdata_best',
  '',
  'heic-to 1.6.7, including libheif (LGPL-3.0)',
  'https://registry.npmjs.org/heic-to/-/heic-to-1.6.7.tgz',
  'https://github.com/hoppergee/heic-to',
  'https://github.com/strukturag/libheif',
  '',
  'ZXing JS 0.21.3 (Apache-2.0)',
  'https://github.com/zxing-js/library',
  ''
].join('\n'));
