import { request } from "@playwright/test";

import { expect, test, clientIpHeader } from "../../support/test";

import { enableTotp, newAccount, signUp, type Account } from "../../support/api";
import { totp } from "../../support/totp";
import { AUTH_MS, BASE_URL, requireWrites } from "../../support/writes";

/*
 * The page the API's OIDC callback redirects to (OIDC_CALLBACK_REDIRECT=true). No identity
 * provider runs in the local stack, so these open /sso/callback with the fragments the API
 * would send. An MFA challenge from a password sign-in is the same token the OIDC callback
 * issues (same signer, same verify endpoint), so it stands in for the SSO one.
 */

async function mfaChallengeFor(account: Account): Promise<string> {
  const api = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: clientIpHeader(account.email),
  });
  try {
    const login = await api.post("/api/v1/auth/login", {
      data: { email: account.email, password: account.password },
    });
    expect(login.ok(), await login.text()).toBeTruthy();
    const body = (await login.json()) as { data: { mfaRequired?: boolean; mfaToken?: string } };
    expect(body.data.mfaRequired).toBe(true);
    return body.data.mfaToken ?? "";
  } finally {
    await api.dispose();
  }
}

test.describe("SSO callback page", () => {
  test("an error from the provider is explained on the sign-in page", async ({ page }) => {
    await page.goto("/sso/callback#error=OIDC_EMAIL_NOT_VERIFIED");

    await expect(page.getByRole("heading", { name: "Sign in to Docket" })).toBeVisible();
    await expect(
      page.getByText("Your email address isn't verified with that provider.", { exact: false }),
    ).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
  });

  test("'signed in' without a session cookie says the browser didn't keep it", async ({ page }) => {
    await page.goto("/sso/callback#status=signed-in");

    await expect(
      page.getByText("this browser didn't keep the session", { exact: false }),
    ).toBeVisible({ timeout: AUTH_MS });
    await expect(page).toHaveURL(/\/login\?ssoError=SSO_NO_SESSION$/);
  });

  test.describe("with two-step verification", () => {
    requireWrites();

    test("asks for the code, hides the challenge, then signs in", async ({ page }, testInfo) => {
      const account = newAccount("sso-mfa", testInfo.workerIndex);
      await signUp(account);
      const secret = await enableTotp(account);
      const challenge = await mfaChallengeFor(account);

      await page.goto(`/sso/callback#mfaToken=${challenge}`);
      await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
      await expect(page.getByText(account.email)).toBeVisible();
      expect(page.url()).not.toContain(challenge);

      // The next step's code: enabling 2FA used the current one (see mfa-sign-in.spec.ts).
      await page
        .getByLabel("Authentication code")
        .pressSequentially(totp(secret, Date.now() + 30_000));
      await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible({
        timeout: AUTH_MS,
      });
    });
  });
});
