# Access tokens and webhooks (M13)

Access tokens and webhook signing secrets are shown once, in a dialog the user must
acknowledge. Owners and admins see everyone's tokens and manage webhooks; members see only
their own tokens (Settings opens on Access tokens for them).

Seed: an owner with a workspace "Harbor Labs".

## 1. token-shown-once-works-and-revokes

File: `tests/integrations/tokens.spec.ts`

1. The owner opens Settings › Access tokens, New token, Name "CI deploy", Full access, Create.
   - expect: a dialog shows the token once; Done stays disabled until "I've saved it" is
     ticked.
2. Done.
   - expect: the list shows "CI deploy" with "Full access · made by you"; the token text is no
     longer on the page.
3. The token is used against the API.
   - expect: listing projects with it answers 200.
4. Revoke CI deploy, confirm.
   - expect: "CI deploy revoked"; the API now answers 401 to the same token.

## 2. webhook-lifecycle

File: `tests/integrations/webhooks.spec.ts`

1. Settings › Webhooks, New webhook. URL "http://hooks.example.com/docket".
   - expect: "Use an https:// address".
2. URL "https://hooks.example.com/docket", events Task created and Project deleted only.
   - expect: the signing secret is shown once (same acknowledgement as tokens); the list
     shows the URL and "Task created, Project deleted".
3. Pause, then Resume, from "More actions for <url>".
   - expect: "Webhook paused" and "Paused"; then "Webhook resumed".
4. Rotate signing secret…, confirm.
   - expect: a new secret, shown once.
5. Deliveries to <url>.
   - expect: the deliveries sheet opens with no deliveries.
6. Delete…, confirm.
   - expect: "Webhook deleted"; "No webhooks".

(`hooks.example.com` is a reserved name: nothing is ever delivered, and no step creates an
event.)
