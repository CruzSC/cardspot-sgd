import { catalog } from '../public/data.js';
import { ebayConfigured, ebayListings } from '../lib/ebay.js';

const validId = /^[a-z0-9][a-z0-9.-]{0,44}$/i;
const disabled = { status: 'not-configured', items: [] };
const unavailable = { status: 'unavailable', items: [] };

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { id, grade = '', lang = 'en' } = req.query;
  if (typeof id !== 'string' || !validId.test(id) || typeof grade !== 'string' ||
    grade.length > 20 || !['en', 'ja'].includes(lang)) {
    return res.status(400).json({ error: 'Valid card details required' });
  }
  if (!ebayConfigured()) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ebay: { sold: disabled, active: disabled } });
  }
  try {
    const signal = AbortSignal.timeout(8000);
    const response = await fetch(catalog + '/' + lang + '/cards/' + encodeURIComponent(id), { signal, redirect: 'error' });
    if (response.status === 404) return res.status(404).json({ error: 'Card not found' });
    if (!response.ok) throw new Error('Card catalog unavailable');
    const card = await response.json();
    if (typeof card.id !== 'string' || card.id.toLowerCase() !== id.toLowerCase()) throw new Error('Mismatched card');
    const ebay = await ebayListings(card, lang, grade, signal);
    res.setHeader('Cache-Control', [ebay.sold, ebay.active].some(source => source.status === 'unavailable') ?
      'no-store' : 'public, max-age=0, s-maxage=60');
    return res.json({ ebay });
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ ebay: { sold: unavailable, active: unavailable } });
  }
}
