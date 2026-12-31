# Application authentication

This app uses the connected Supabase project for real email/password accounts. The URL and publishable (or legacy anon) key in `src/integrations/supabase/config.ts` are public browser configuration. Never replace them with a secret or service-role key.

## Integration

Wrap the existing app outside its router: `<AuthProvider><App /></AuthProvider>`. Keep the existing `HashRouter` inside `App`; `AuthProvider` finishes PKCE callback processing before mounting it.

Declare `<Route path="/auth" element={<AuthPage appName="Your app" />} />` and add `/auth` to `APP_ROUTES`. Wrap private routes with `<ProtectedRoute>` or use it as a parent route with an outlet. Keep public pages outside the guard. Use `useAuth()` for the current `user`, `signOut()`, and account actions. Surface sign-out failures to the user. Preserve `BuilderPreviewBridge` inside `HashRouter`.

The provided `AuthPage` covers sign-in, registration, email confirmation, forgotten passwords, code verification, and password updates. Adapt its layout and semantic Tailwind classes to the app's design. Do not replace these actions with simulated success or localStorage credentials.

Bump sends this app's confirmation and recovery email, and every message carries both a verification link and a verification code. After signup or a reset request, show **Check your email** with the **Verification code** field, a **Verify code** action, a note that the email's link works in the same browser, and **Resend email**. The field accepts 6–10 digits, including 8-digit Supabase codes, and must never be required: local Supabase and any project keeping its own template send a link with no code, so submitting an empty field must explain the link rather than block. Never remove either route, and preserve this behavior when adapting an existing auth page; setup intentionally preserves customized UI. A project whose owner configured their own SMTP keeps their own template, so the link must keep working even when a code is absent.

## Supabase settings

Enable email/password sign-in. Keep email confirmation enabled for public applications. Configure production email delivery in Supabase; its default email service has recipient and rate restrictions. The app shows provider errors and never assumes an email was delivered.

Allow these redirect URLs for each app origin:

- `https://YOUR_APP_HOST/?bump_auth=callback`
- `https://YOUR_APP_HOST/?bump_auth=recovery`
- `https://YOUR_APP_HOST/?bump_auth=invite`

Use the exact deployed hostname (and pathname if self-hosting below a directory). Configure Site URL as your canonical public app URL. Do not add a Bump preview token to Supabase settings. Start preview auth from Bump's stable top-level test app, not a temporary runner URL or embedded frame. For an exported app running on `http://localhost:5173`, add its three corresponding redirect URLs in Supabase.

PKCE email links must be opened in the same browser context where they were requested. If you want verification across devices, include `{{ .Token }}` in the Supabase confirmation/recovery email templates; users can then enter that code in this app. Existing email templates are not overwritten by the generated code. Expired links and absent verifiers produce a restart message instead of fake success.

Admin invitation links use the dedicated `bump_auth=invite` callback. Supabase invitations cannot use a browser PKCE verifier, so this one callback accepts a fragment with `type=invite`, removes its tokens from the URL, verifies the access token with Supabase, and then starts the session. The invited user must choose a password before protected routes open. Other implicit sign-in links remain unsupported. No token is sent to Bump or the preview bridge.

Bump enables invitations only when the actual published build contains the maintained invitation-capable client. An unchanged older client can upgrade safely; a customized client is preserved and cannot claim invitation support until it is upgraded. Keep app styling in `AuthPage` and retain the maintained client runtime when enabling invitations. Rebuild and publish after upgrading authentication.

## Data and deployment

Authentication identifies a user; a route guard alone does not secure data. Before adding database/storage features, enable and verify Supabase row-level security policies for every exposed resource. Never store privileged authorization roles in user-editable metadata.

Source exports include this public configuration and use the same connected Supabase project until you deliberately change it. To isolate development data, use a separate Supabase project and update the public config and callback allowlist. Running this app does not require Bump's server; Supabase manages its users and sessions directly.
