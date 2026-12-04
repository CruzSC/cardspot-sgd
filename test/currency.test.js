import assert from 'node:assert/strict';
import test from 'node:test';
import { currencies, defaultCurrency, validCurrency, validRate } from '../public/currency.js';

test('uses the browser region without changing the card language', () => {
  for (const [locale, currency] of [
    ['en-SG', 'SGD'], ['ja-JP', 'JPY'], ['en-GB', 'GBP'], ['fr-FR', 'EUR'],
    ['es-MX', 'MXN'], ['ar-AE', 'AED'], ['id-ID', 'IDR'], ['en-US', 'USD']
  ]) {
    assert.equal(defaultCurrency([locale]), currency);
    assert.ok(currencies.includes(currency));
  }
  assert.equal(defaultCurrency(['invalid_locale', 'en', 'en-AU']), 'AUD');
  assert.equal(defaultCurrency([]), 'USD');
});

test('rejects a mislabeled or invalid exchange rate', () => {
  const data = { base: 'USD', quote: 'JPY', date: '2026-12-04', rate: 150 };
  assert.ok(validRate(data, 'USD', 'JPY'));
  assert.ok(!validRate(data, 'JPY', 'USD'));
  assert.ok(!validRate({ ...data, rate: -1 }, 'USD', 'JPY'));
  assert.ok(!validRate({ ...data, date: '' }, 'USD', 'JPY'));
  assert.ok(!validCurrency('JPY<script>'));
});
