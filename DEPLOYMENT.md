# Cyxhunter Supplier Pulse 2.6.0

## Deployment
1. Upload the contents of this folder to the `development-2.6` GitHub branch, preserving the `public/` folder structure.
2. Keep the existing Supabase project and tables. Do not run destructive SQL or reset the database.
3. In Render, set these environment variables:
   - `SUPABASE_URL` = existing Supabase project URL
   - `SUPABASE_SERVICE_ROLE_KEY` = existing service-role key (server-side only)
   - `ADMIN_PASSWORD` = a long unique administrator password
   - `SESSION_SECRET` = a separate random secret, at least 32 characters
   - `NODE_ENV` = `production`
4. Keep the existing build command (if any) and use `npm start`. Node.js 20 or newer is required.
5. Test on the development service before merging to `main`.

## Version 2.6 access model
- Public: PhilGEPS searches, public price search, dashboard, supplier and price-reference viewing.
- Administrator: supplier create/update/delete, award record saving, and manual price-reference writes.
- Public online price searches no longer automatically write to Supabase.
- No database tables are dropped or reset. Existing Supabase data is retained.

## Security notes
The admin cookie is HttpOnly, SameSite=Strict and Secure in production; write endpoints require a signed session and CSRF token. Do not put secrets in frontend files or commit them to GitHub. Rotate `ADMIN_PASSWORD` and `SESSION_SECRET` if exposed.
