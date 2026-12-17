# Cyxhunter Supplier Pulse 1.6.0

## What's new
- Saved-database dashboard metrics for suppliers, awards, price references, and recorded award value.
- PhilGEPS search results are saved to the existing `government_awards` table when the user searches.
- Existing supplier records are linked to matching saved award records when possible.
- Supplier Pool includes a recorded award-history view.
- CSV exports for saved supplier records and government award records.
- Existing PhilGEPS search/detail parser, file extraction, supplier CRUD, and price-reference features are retained.

## Free-use design
- No paid AI API or paid data API is required.
- Uses the existing Node.js, Express, Supabase client, Cheerio, and other open-source dependencies.
- Supabase and Render free plans have usage, storage, sleeping, and availability limits. This application cannot guarantee unlimited free hosting.

## Database changes
No destructive schema changes are required. The existing schema already contains `government_awards.supplier_id`, supplier contact fields, and price-reference fields. Keep the existing Supabase data and schema.

## Deployment
1. Replace the repository's `server.js`, `public/index.html`, `public/app.js`, `public/style.css`, and `package.json` with these versions.
2. Keep `philgeps.js`, `supabase/schema.sql`, `.env`/Render environment variables, and existing database tables unchanged.
3. Commit to the main branch and deploy the latest commit on Render.
4. Check `/api/health` and confirm version `1.6.0`.
5. Search a known PhilGEPS keyword. Results with award numbers are saved to the existing awards table. Open Supplier Pool and use **View award history** for a supplier with matching saved awards.
6. Test both CSV export links.

## Important limitations
- Supplier contact information is not automatically verified or guaranteed to be available. The app retains source URLs and a manual contact verification flag.
- Award totals are not unit prices. Unit-price comparisons use manually saved comparable price evidence.
- Award history is limited to records found and saved by searches; it is not a complete history of all government procurement.
- CSV exports contain up to 5,000 saved rows per export.
- This app currently uses server-side Supabase service credentials. Do not expose the service key in browser code. Before making a public production service available to everyone, add user authentication/rate limiting to protect write and delete endpoints.
