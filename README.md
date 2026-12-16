# Cyxhunter Supplier Pulse v1.0

A deployable MVP for Philippine procurement market research. It extracts item specifications from uploaded documents, searches the published PhilGEPS awards API, saves supplier records and price evidence in Supabase, and calculates indicative low/median/high prices from saved comparable unit-price references.

## What is included

- Upload and text extraction: PDF, DOCX, XLSX, XLS, TXT, CSV, PNG, JPG, WEBP.
- Published PhilGEPS award search using the public API.
- Save awardee names to a supplier pool.
- Supplier contact directory with source URL and manual verification flag.
- Price reference database with low / median / high comparison.
- Supabase schema and Render deployment configuration.

## Important scope / data limitations

1. PhilGEPS awards search only returns published records. Missing results do not establish that a supplier has no government contract history.
2. The published awards API includes awardee names and contract amounts, but not a complete supplier contact directory. Use the built-in public web-search link to locate contact information, then record the source URL and verify the details.
3. An award's contract amount is a total contract value, not automatically a unit price. Price estimates in this MVP are calculated only from saved comparable unit-price evidence (quotations, catalogues, price lists or verified item-level data).
4. Do not treat an unverified contact as confirmed. Do not treat this tool as an official eligibility, blacklisting, accreditation or supplier due-diligence determination.
5. Uploaded documents are processed in memory and are not saved by this application. Avoid uploading confidential or personal data unless authorized.

## Deploy using GitHub + Supabase + Render

### 1. Create Supabase database

1. Create a Supabase project.
2. Open **SQL Editor**.
3. Run `supabase/schema.sql`.
4. In **Project Settings → API**, copy the Project URL and `service_role` key. Keep the service-role key secret.

### 2. Push this project to GitHub

Create a repository named `cyxhunter-supplier-pulse`, upload all files and folders in this package, and commit to the `main` branch.

### 3. Deploy on Render

1. Open Render and choose **New → Web Service**.
2. Connect the GitHub repository.
3. Runtime: Node.
4. Build command: `npm install`
5. Start command: `npm start`
6. Add environment variables:
   - `SUPABASE_URL` = your Supabase Project URL
   - `SUPABASE_SERVICE_ROLE_KEY` = your Supabase service-role key
   - `PHILGEPS_API_BASE` = `https://philgeps.ebizolution.net/api/v1`
7. Deploy. Test `/api/health`.

You can alternatively use the included `render.yaml` blueprint.

## Local run

Requires Node.js 20+.

```bash
npm install
cp .env.example .env
# Fill in the Supabase values in .env
npm start
```

Open `http://localhost:3000`.

## Main API routes

- `GET /api/health`
- `POST /api/extract` (multipart form field: `file`)
- `POST /api/search-awards` (JSON: `{ "query": "thermal printer", "limit": 50 }`)
- `POST /api/save-awards` (JSON: `{ "awards": [...] }`)
- `GET /api/suppliers`
- `POST /api/suppliers`
- `GET /api/prices?q=...`
- `POST /api/prices`
- `GET /api/awards?q=...`

## Recommended next development phase

- Automated business contact enrichment through a licensed search/data provider.
- Bulk CSV import/export for supplier and price records.
- Supplier duplicate matching and name normalization.
- Supplier location filters and map.
- Item-level award line-item extraction where public source documents expose quantity and unit price.
- User accounts, role permissions, audit log, backups and retention policy.
- A dedicated supplier blacklist / eligibility check against official current records, with source and retrieval timestamp.

## Public data references

- PhilGEPS public API: https://philgeps.ebizolution.net/developers
- PhilGEPS Open Data: https://philgeps.ebizolution.net/open-data
- PS-DBM CSE Catalogue: https://sys.ps-philgeps.gov.ph/catalogue/cse-list/
- PhilGEPS award notice help: https://notices.philgeps.gov.ph/geps/helppages/suppliercoord/opp/help_OpportunitiesDetailedSearchUI%28awardsdetailedsearch%29.htm

This is an independent research aid, not an official government system or substitute for applicable procurement rules and agency validation.
