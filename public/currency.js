export const currencies = ['USD', 'EUR', 'GBP', 'JPY', 'SGD', 'AED', 'ARS', 'AUD', 'BDT', 'BRL', 'CAD',
  'CHF', 'CLP', 'CNY', 'COP', 'CZK', 'DKK', 'EGP', 'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'ISK',
  'KES', 'KRW', 'MXN', 'MYR', 'NGN', 'NOK', 'NZD', 'PEN', 'PHP', 'PKR', 'PLN', 'RON',
  'SAR', 'SEK', 'THB', 'TRY', 'TWD', 'UAH', 'VND', 'ZAR'];

const regionCurrency = {
  SG: 'SGD', JP: 'JPY', GB: 'GBP', AU: 'AUD', CA: 'CAD', CH: 'CHF', CN: 'CNY', HK: 'HKD',
  ID: 'IDR', IN: 'INR', KR: 'KRW', MX: 'MXN', MY: 'MYR', NZ: 'NZD', PH: 'PHP', TH: 'THB',
  TW: 'TWD', VN: 'VND', BR: 'BRL', ZA: 'ZAR', AE: 'AED', AR: 'ARS', BD: 'BDT',
  CL: 'CLP', CO: 'COP', CZ: 'CZK', DK: 'DKK', EG: 'EGP', HU: 'HUF', IL: 'ILS',
  IS: 'ISK', KE: 'KES', NG: 'NGN', NO: 'NOK', PE: 'PEN', PK: 'PKR', PL: 'PLN',
  RO: 'RON', SA: 'SAR', SE: 'SEK', TR: 'TRY', UA: 'UAH'
};
const euroRegions = new Set('AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' '));

export function defaultCurrency(locales) {
  for (const locale of locales) {
    try {
      const { region } = new Intl.Locale(locale);
      if (!region) continue;
      return regionCurrency[region] ?? (euroRegions.has(region) ? 'EUR' : 'USD');
    } catch { /* Try the next locale. */ }
  }
  return 'USD';
}

export function validCurrency(value) {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value);
}

export function validRate(data, base, quote) {
  return data?.base === base && data.quote === quote && /^\d{4}-\d{2}-\d{2}$/.test(data.date) &&
    Number.isFinite(data.rate) && data.rate > 0;
}
