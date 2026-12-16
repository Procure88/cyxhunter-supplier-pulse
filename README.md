# Cyxhunter Supplier Pulse v1.1 (PhilGEPS portal integration)

This package upgrades the v1.0 project while retaining the existing Supplier Pool, Price Intelligence, specification upload/extraction, and Supabase storage features.

## What changed

- Replaces the unavailable `philgeps.ebizolution.net` API host with the official PS-PhilGEPS Award Notices portal.
- Implements the observed search workflow: GET the Award Notices page, read its CSRF token/session cookie, then POST the observed form fields (`searchLineItem`, `searchAwardee`, award/reference number, and date range).
- Parses award search result rows and creates official detail links.
- Retrieves individual award detail pages using `/Indexes/viewAwardNotice/{awardNoticeNumber}`.
- Adds `GET /api/award-detail/:awardNumber`.
- Enriches up to 20 results per search with detail-page data; this can be adjusted with `detailLimit` in the request (maximum 30).
- Keeps saved award records in the existing `government_awards` table. The detailed source record is retained in `raw_record`.
- Updates the browser result link to open the official PhilGEPS award notice.

## Important verification status

The page routes, POST form field names, CSRF-token presence, and example award detail page were observed manually in the user's browser. However, the automated server-side POST/session flow and HTML selectors have **not yet been verified by a successful live Render request**. PhilGEPS may change its HTML, CSRF field, cookie behavior, or anti-automation controls. Test on Render before relying on the extracted data. If the portal rejects automated requests, use the official site manually; do not bypass access controls or CAPTCHA.

This release retrieves the first filtered results page only. The portal's separate `view-more-award?page=2` route was observed, but it did not retain the original Epson search filter in the user's test. The app therefore does not claim to retrieve every historical record yet.

## Install / deploy

1. Back up the current GitHub repository (already done by the project owner).
2. Replace the repository files with the contents of this package, preserving the `.env` values in Render.
3. Commit to the `main` branch.
4. Render should run `npm install` and `npm start` automatically.
5. Keep `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` unchanged in Render. Never place the service-role key in browser code or GitHub.
6. `PHILGEPS_API_BASE` is no longer required; it can be removed from Render after confirming the new deployment is live.
7. No Supabase schema migration is required for this release; the existing `government_awards` table stores normalized award fields and the complete extracted record in `raw_record`.

## API routes

- `GET /api/health`
- `POST /api/extract` (multipart field: `file`)
- `POST /api/search-awards` JSON example:

```json
{
  "query": "Epson",
  "awardee": "",
  "awardNoticeNumber": "",
  "referenceNumber": "",
  "dateFrom": "",
  "dateTo": "",
  "detailLimit": 20
}
```

- `GET /api/award-detail/67667`
- `POST /api/save-awards` JSON: `{ "awards": [...] }`
- `GET /api/suppliers`
- `POST /api/suppliers`
- `DELETE /api/suppliers/:id`
- `GET /api/prices?q=...`
- `POST /api/prices`
- `GET /api/awards?q=...`

## Data cautions

- A total contract amount is not a unit price. Do not use it as a per-item price without verified item-level pricing and quantity/unit context.
- Supplier contacts extracted from award notices should be treated as public-record details, not independently verified current contact information.
- A missing search result does not prove that a supplier has no government project history.
- Public award history does not establish current PhilGEPS registration status, eligibility, accreditation, or absence of disqualification.
