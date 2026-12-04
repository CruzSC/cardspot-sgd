import assert from 'node:assert/strict';
import test from 'node:test';
import { agreedCertificate, canUseCertificate, certificateSalesUrl, gradedQuery, parseCertQuery, parseSlabCode, slabCardLabel, verificationUrl } from '../public/slab.js';

test('separates a card number, grader, and grade from a certificate lookup', () => {
  assert.equal(parseCertQuery('94042570'), null);
  assert.deepEqual(parseCertQuery('PSA Cert #94042570'), { company: 'PSA', number: '94042570' });
  assert.deepEqual(parseCertQuery('CGC 6148278017'), { company: 'CGC', number: '6148278017' });
  assert.deepEqual(gradedQuery('Umbreon VMAX 215/203 CGC Pristine 10'), {
    query: 'Umbreon VMAX 215/203', company: 'CGC', score: '10', tier: 'Pristine'
  });
  assert.deepEqual(gradedQuery('PSA 9.5 Pikachu'), { query: 'Pikachu', company: 'PSA', score: '9.5', tier: '' });
  assert.deepEqual(gradedQuery('Pikachu 025/165'), { query: 'Pikachu 025/165' });
});

test('reads the complete card number from a label without using the certificate number', () => {
  const text = '23 POKEMON SV2a JP #2\n2023 POKEMON SV2a JP\n#201\nCERT #94042570';
  assert.deepEqual(slabCardLabel(text), { text, number: '201', denominator: '', setId: 'SV2a', language: 'ja' });
  assert.equal(slabCardLabel('UMBREON VMAX 215/203\nGEM MINT 10').denominator, '203');
  assert.equal(slabCardLabel('PSA GEM MT 10\nCERT #94042570').number, '');
});

test('sends verified provider URLs and certificate-scoped sales links', () => {
  const cert = parseSlabCode('https://www.cgccards.com/certlookup/6148278017/');
  assert.deepEqual(cert, { company: 'CGC', number: '6148278017' });
  assert.equal(parseSlabCode('https://example.com/certlookup/6148278017/'), null);
  assert.equal(new URL(verificationUrl(cert)).hostname, 'www.cgccards.com');
  const sales = new URL(certificateSalesUrl(cert));
  assert.equal(sales.searchParams.get('cert'), '6148278017');
  assert.equal(sales.searchParams.get('grader'), 'cgc');
});

test('accepts two matching digit reads and keeps a single OCR guess provisional', () => {
  assert.equal(agreedCertificate(['6148278017\n', '614827 8017']), '6148278017');
  assert.equal(agreedCertificate(['6148278017', '6148273017']), '');
  assert.equal(agreedCertificate(['6148278017']), '');
  assert.equal(agreedCertificate(['6148278017\n0', '6148278017\n0']), '');
  const provisional = { source: 'Label OCR', number: '6148278017' };
  assert.equal(canUseCertificate(provisional), false);
  assert.equal(canUseCertificate({ ...provisional, confirmed: true }), true);
  assert.equal(canUseCertificate({ ...provisional, source: 'Barcode' }), true);
});
