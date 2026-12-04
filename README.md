# CardSpot

Scan a Pokémon card or graded slab, confirm its exact printing, and open matching marketplace listings and sales history. The scanner supports English and Japanese cards. Photos are processed on the device. Card lookups send the recognized text or catalog identifiers to the catalog service.

## Run locally

Use Node.js 24. Run npm ci, npm test, and npm run build. Run npx vercel dev from the repository root to serve the static app and API routes together. Mobile camera capture requires HTTPS when you access the app from another device.

## Market data

- eBay active listings use the Browse API with EBAY_CLIENT_ID and EBAY_CLIENT_SECRET. Completed sales also require Marketplace Insights access and EBAY_MARKETPLACE_INSIGHTS=1. The API integration uses the US marketplace and filters results for the selected card and grade. The app links to eBay if the feeds are unavailable.
- TCGplayer and SNKRDUNK open on their own sites. Yuyutei can show a shop price when the selected card is in stock and the source responds.
- Currency conversion uses Frankfurter reference rates. The original price always appears alongside a dated conversion when available.
- PSA certificate lookup inside the app requires PSA_API_TOKEN. The app can still open PSA's certificate page without it.

Keep credentials in server-side deployment settings or an ignored local environment file.

## Look up a slab

Scan the front so the grader, grade, set, and card number are visible. When the label identifies one catalog printing, CardSpot can match it even if the artwork is obscured. You can also search for a card and grade together, such as Umbreon VMAX 215/203 PSA 10.

The photo scan also reads the barcode or printed certificate number when visible. CardSpot can open the grader's public verification page where supported and link to a certificate search on Card Ladder. If the number needs a check, confirm the scanned digits or edit them. Manual certificate entry is available when the number cannot be read or when you only have the certificate number.

## Demo

Start on the scanner and look up Umbreon VMAX 215/203 or リザードンex 201/165. Scan a clear raw card and a slab, then confirm the printing and grade. Switch the display currency and open the active and sold views separately. Confirm live-feed access in the presentation environment before planning to demo in-app transaction prices.
