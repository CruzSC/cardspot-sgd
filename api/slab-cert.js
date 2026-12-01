export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { number } = req.query;
  if (typeof number !== 'string' || !/^\d{6,12}$/.test(number)) {
    return res.status(400).json({ error: 'A valid PSA certificate number is required' });
  }
  const token = process.env.PSA_API_TOKEN;
  if (!token) return res.json({ status: 'not-configured' });
  try {
    const response = await fetch('https://api.psacard.com/publicapi/cert/GetByCertNumber/' + number, {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      signal: AbortSignal.timeout(4500), redirect: 'error'
    });
    if (!response.ok) return res.json({ status: 'unavailable' });
    const { PSACert: cert, IsValidRequest: valid } = await response.json();
    if (valid === false || !cert || String(cert.CertNumber) !== number) return res.json({ status: 'no-match' });
    const text = value => typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, 120) : '';
    const brand = text(cert.Brand);
    const description = brand + ' ' + text(cert.Category);
    if (!/Pok[eé]mon/i.test(description)) return res.json({ status: 'other-category' });
    return res.json({ status: 'verified', name: text(cert.Subject), localId: text(cert.CardNumber),
      brand, grade: text(cert.CardGrade), variety: text(cert.Variety) });
  } catch {
    return res.json({ status: 'unavailable' });
  }
}
