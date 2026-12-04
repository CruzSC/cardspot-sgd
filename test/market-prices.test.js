import assert from 'node:assert/strict';
import test from 'node:test';
import handler from '../api/market-prices.js';

function request(query) {
  const response = { statusCode: 200, setHeader() {} };
  response.status = code => {
    response.statusCode = code;
    return response;
  };
  response.json = body => ({ status: response.statusCode, body });
  return handler({ method: 'GET', query }, response);
}

test('validates inputs and reports disabled feeds without requesting them', async context => {
  const keys = ['EBAY_CLIENT_ID', 'EBAY_CLIENT_SECRET'];
  const original = keys.map(key => process.env[key]);
  context.after(() => keys.forEach((key, index) => {
    if (original[index] === undefined) delete process.env[key];
    else process.env[key] = original[index];
  }));
  keys.forEach(key => delete process.env[key]);
  const fetch = context.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected upstream call');
  });
  assert.equal((await request({ id: '../invalid' })).status, 400);
  const { status, body } = await request({ id: 'sv2a-201', lang: 'ja' });
  assert.equal(status, 200);
  assert.deepEqual(body.ebay, {
    sold: { status: 'not-configured', items: [] },
    active: { status: 'not-configured', items: [] }
  });
  assert.equal(fetch.mock.callCount(), 0);
});

test('keeps completed sales separate from asking prices and rejects mismatched cards', async context => {
  const env = {
    EBAY_CLIENT_ID: 'test-id', EBAY_CLIENT_SECRET: 'test-secret', EBAY_MARKETPLACE_INSIGHTS: '1'
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    context.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const card = { id: 'swsh7-215', name: 'Umbreon VMAX', localId: '215',
    set: { id: 'swsh7', name: 'Evolving Skies', cardCount: { official: 203 } } };
  const item = {
    title: 'Umbreon VMAX 215/203 English', condition: 'Ungraded - Near mint or better',
    itemWebUrl: 'https://www.ebay.com/itm/123456789012', price: { value: '300', currency: 'USD' },
    lastSoldPrice: { value: '400', currency: 'USD' }, lastSoldDate: '2026-12-01T00:00:00Z'
  };
  let salesUnavailable = false;
  context.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'api.tcgdex.net') return Response.json(card);
    if (url.pathname.endsWith('/oauth2/token')) return Response.json({ access_token: 'test-token', expires_in: 300 });
    if (url.pathname.includes('item_sales')) {
      if (salesUnavailable) return new Response(null, { status: 403 });
      return Response.json({ itemSales: [
        { ...item, lastSoldPrice: { value: '390', currency: 'USD' }, lastSoldDate: '2026-11-29T00:00:00Z' },
        item, { ...item, title: 'Umbreon VMAX Japanese 215/203' }, { ...item, lastSoldDate: null }
      ] });
    }
    return Response.json({ itemSummaries: [item, { ...item, title: 'Umbreon VMAX 214/203' }] });
  });
  const { body } = await request({ id: card.id });
  assert.deepEqual(body.ebay.sold.items.map(row => row.amount), [400, 390]);
  assert.deepEqual(body.ebay.active.items.map(row => row.amount), [300]);
  salesUnavailable = true;
  const partial = (await request({ id: card.id })).body.ebay;
  assert.equal(partial.sold.status, 'unavailable');
  assert.equal(partial.active.items[0].amount, 300);
});
