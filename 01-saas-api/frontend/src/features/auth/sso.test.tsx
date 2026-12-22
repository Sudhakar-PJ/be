import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { userProfile } from "@/test/fixtures/user";
import {
  meHandler,
  refreshFails,
  sessionResponse,
  ssoProvidersHandler,
  tokenResponse,
  workspacesHandler,
} from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import {
  browser,
  knownProviders,
  parseSsoFragment,
  readChallengeEmail,
  safeAuthorizationUrl,
  ssoErrorMessage,
} from "./sso";

const RETURN_TO_KEY = "docket-sso-return-to";

/** An MFA challenge as the backend signs it: a JWT whose payload carries the email. */
function mfaChallenge(email = "priya@harborlabs.dev") {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "RS256" })}.${encode({ sub: "user-1", email, purpose: "mfa" })}.sig`;
}

function capture(path: string, respond: () => Response) {
  const bodies: unknown[] = [];
  server.use(
    http.post(`*${path}`, async ({ request }) => {
      bodies.push(JSON.parse(await request.text()));
      return respond();
    }),
  );
  return bodies;
}

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("SSO helpers", () => {
  it.each([
    ["#status=signed-in", { kind: "signed-in" }],
    ["status=signed-in", { kind: "signed-in" }],
    ["#mfaToken=abc.def.ghi", { kind: "mfa", mfaToken: "abc.def.ghi" }],
    ["#error=OIDC_INVALID_STATE", { kind: "error", code: "OIDC_INVALID_STATE" }],
    ["#error=%3Cscript%3E", { kind: "error", code: "UNKNOWN" }],
    ["#error=", { kind: "error", code: "UNKNOWN" }],
    ["#status=other", { kind: "none" }],
    ["", { kind: "none" }],
  ])("reads the fragment %j", (hash, outcome) => {
    expect(parseSsoFragment(hash)).toEqual(outcome);
  });

  it.each([
    ["https://accounts.google.com/o/oauth2/v2/auth?x=1", true],
    ["http://localhost:9000/auth", true],
    ["http://evil.example/auth", false],
    ["javascript:alert(1)", false],
    ["data:text/html,hi", false],
    ["/relative", false],
  ])("only sends the browser to http(s): %s", (url, allowed) => {
    expect(safeAuthorizationUrl(url) !== null).toBe(allowed);
  });

  it("reads the email from an MFA challenge, or nothing from a malformed one", () => {
    expect(readChallengeEmail(mfaChallenge("a@b.co"))).toBe("a@b.co");
    expect(readChallengeEmail("not-a-jwt")).toBeNull();
    expect(readChallengeEmail("a.%%%.c")).toBeNull();
  });

  it("keeps only providers it has a button for, in its own order, once each", () => {
    expect(knownProviders([])).toEqual([]);
    expect(knownProviders(["microsoft", "Google", "okta", "google"])).toEqual([
      "google",
      "microsoft",
    ]);
  });

  it("has a general message for codes it doesn't know", () => {
    expect(ssoErrorMessage("SOMETHING_NEW")).toMatch(/^Single sign-on didn't finish/);
  });
});

describe("sign-in page: SSO buttons", () => {
  function signedOut() {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
  }

  it.each([
    ["none is configured", () => ssoProvidersHandler([])],
    ["the list fails", () => http.get("*/api/v1/auth/oidc", () => problem(503, "NOT_READY"))],
    ["the list is unreadable", () => http.get("*/api/v1/auth/oidc", () => HttpResponse.json({}))],
  ])("shows none when %s", async (_case, handler) => {
    signedOut();
    let calls = 0;
    // Counts, then falls through to the case's answer.
    server.use(
      http.get("*/api/v1/auth/oidc", () => {
        calls += 1;
        return undefined;
      }),
      handler(),
    );
    renderApp("/login");
    await screen.findByRole("button", { name: "Sign in" });
    await waitFor(() => {
      expect(calls).toBe(1);
    });
    expect(screen.queryByRole("button", { name: /Continue with/ })).not.toBeInTheDocument();
    expect(screen.queryByText("or")).not.toBeInTheDocument();
  });

  it("asks the API once, with the session check, and offers what it lists", async () => {
    signedOut();
    let calls = 0;
    server.use(
      http.get("*/api/v1/auth/oidc", () => {
        calls += 1;
        return HttpResponse.json({
          status: "success",
          data: { providers: ["microsoft", "okta", "google"] },
        });
      }),
    );
    const user = userEvent.setup();
    renderApp("/login");

    // Loaded alongside the session check: there with the form's first paint (no jump).
    await screen.findByRole("button", { name: "Sign in" });
    const buttons = screen.getAllByRole("button", { name: /^Continue with/ });
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Continue with Google",
      "Continue with Microsoft",
    ]);
    // Over to sign-up and back: the list comes from the cache.
    await user.click(screen.getByRole("link", { name: "Create an account" }));
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeVisible();
    await user.click(screen.getByRole("link", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Sign in to Docket" });
    expect(calls).toBe(1);
  });

  it("starts at the API, keeps where the user was going, then leaves for the provider", async () => {
    server.use(ssoProvidersHandler(["google", "microsoft"]));
    signedOut();
    const assign = vi.spyOn(browser, "assign").mockImplementation(() => undefined);
    const paths: string[] = [];
    server.use(
      http.get("*/api/v1/auth/oidc/:provider", ({ request }) => {
        paths.push(new URL(request.url).pathname);
        return HttpResponse.json({
          status: "success",
          data: {
            authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?s=1",
            state: "s",
          },
        });
      }),
    );
    const user = userEvent.setup();
    renderApp("/login?returnTo=%2Fprojects%3Fx%3D1");

    expect(await screen.findByRole("button", { name: "Continue with Microsoft" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));

    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?s=1");
    });
    expect(paths).toEqual(["/api/v1/auth/oidc/google"]);
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe("/projects?x=1");
    // Busy until the page unloads.
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
  });

  it("never stores a return path that leaves the site", async () => {
    server.use(ssoProvidersHandler(["google"]));
    signedOut();
    vi.spyOn(browser, "assign").mockImplementation(() => undefined);
    server.use(
      http.get("*/api/v1/auth/oidc/:provider", () =>
        HttpResponse.json({
          status: "success",
          data: { authorizationUrl: "https://accounts.google.com/x", state: "s" },
        }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/login?returnTo=https%3A%2F%2Fevil.example");

    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => {
      expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe("/");
    });
  });

  it("refuses an address that isn't http(s)", async () => {
    server.use(ssoProvidersHandler(["google"]));
    signedOut();
    const assign = vi.spyOn(browser, "assign").mockImplementation(() => undefined);
    server.use(
      http.get("*/api/v1/auth/oidc/:provider", () =>
        HttpResponse.json({
          status: "success",
          data: { authorizationUrl: "javascript:alert(document.domain)", state: "s" },
        }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/login");

    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(await screen.findByText(/Unexpected response from the server/)).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
  });

  it.each([
    [problem(400, "OIDC_PROVIDER_NOT_CONFIGURED"), "That sign-in option isn't available."],
    [
      problem(429, "RATE_LIMIT_EXCEEDED", { headers: { "Retry-After": "60" } }),
      "Too many sign-in attempts from this network.",
    ],
  ])("says why it couldn't start (%#)", async (response, message) => {
    server.use(ssoProvidersHandler(["microsoft"]));
    signedOut();
    server.use(http.get("*/api/v1/auth/oidc/:provider", () => response));
    const user = userEvent.setup();
    renderApp("/login");

    await user.click(await screen.findByRole("button", { name: "Continue with Microsoft" }));
    expect(await screen.findByText(message, { exact: false })).toBeInTheDocument();
  });
});

describe("/sso/callback", () => {
  it("signed in: turns the cookie into a session and goes where the user was going", async () => {
    sessionStorage.setItem(RETURN_TO_KEY, "/blocked?requires=sso");
    let refreshes = 0;
    server.use(
      http.post("*/api/v1/auth/refresh", () => {
        refreshes += 1;
        return tokenResponse(makeJwt());
      }),
      meHandler(),
      workspacesHandler(),
    );
    const app = renderApp("/sso/callback#status=signed-in");

    await waitFor(() => {
      expect(app.location().pathname).toBe("/blocked");
    });
    expect(app.location().search).toEqual({ requires: "sso" });
    expect(app.location().hash).toBe("");
    expect(app.session.getState().status).toBe("signed-in");
    expect(refreshes).toBe(1);
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it("signed in, but no session cookie arrived: back to sign-in, saying so", async () => {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    const app = renderApp("/sso/callback#status=signed-in");

    expect(
      await screen.findByText(/this browser didn't keep the session. Allow cookies for Docket/),
    ).toBeInTheDocument();
    expect(app.location().pathname).toBe("/login");
  });

  it("signed in, but Docket can't be reached: offers a retry", async () => {
    let attempt = 0;
    server.use(
      http.post("*/api/v1/auth/refresh", () => {
        attempt += 1;
        return attempt === 1 ? HttpResponse.error() : tokenResponse(makeJwt());
      }),
      meHandler(),
      workspacesHandler(),
    );
    const user = userEvent.setup();
    const app = renderApp("/sso/callback#status=signed-in");

    expect(await screen.findByText("Can't reach Docket")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(app.location().pathname).toBe("/");
    });
  });

  it("MFA: asks for the code here, and the challenge leaves the address bar", async () => {
    const challenge = mfaChallenge();
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    const bodies = capture("/api/v1/auth/mfa/verify", () => sessionResponse(makeJwt()));
    server.use(meHandler(userProfile()), workspacesHandler());
    const user = userEvent.setup();
    const app = renderApp(`/sso/callback#mfaToken=${challenge}`);

    expect(
      await screen.findByRole("heading", { name: "Two-step verification" }),
    ).toBeInTheDocument();
    expect(screen.getByText("priya@harborlabs.dev")).toBeInTheDocument();
    await waitFor(() => {
      expect(app.location().hash).toBe("");
    });
    expect(JSON.stringify(app.router.state.location)).not.toContain(challenge);

    await user.keyboard("123456");

    await waitFor(() => {
      expect(app.location().pathname).toBe("/");
    });
    expect(bodies).toEqual([{ mfaToken: challenge, totpCode: "123456" }]);
  });

  it("MFA with a backup code works too", async () => {
    const challenge = mfaChallenge();
    const bodies = capture("/api/v1/auth/mfa/verify", () => sessionResponse(makeJwt()));
    server.use(meHandler(), workspacesHandler());
    const user = userEvent.setup();
    const app = renderApp(`/sso/callback#mfaToken=${challenge}`);

    await user.click(await screen.findByRole("button", { name: "Use a backup code" }));
    await user.type(screen.getByLabelText("Backup code"), "1a2b-3c4d-5e6f");
    await user.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => {
      expect(app.location().pathname).toBe("/");
    });
    expect(bodies).toEqual([{ mfaToken: challenge, backupCode: "1a2b-3c4d-5e6f" }]);
  });

  it("MFA challenge expired: back to sign-in without asking for a password", async () => {
    server.use(
      refreshFails(401, "REFRESH_TOKEN_REQUIRED"),
      http.post("*/api/v1/auth/mfa/verify", () => problem(401, "MFA_TOKEN_EXPIRED")),
    );
    const user = userEvent.setup();
    const app = renderApp(`/sso/callback#mfaToken=${mfaChallenge()}`);

    await screen.findByLabelText("Authentication code");
    await user.keyboard("123456");

    expect(await screen.findByText("Sign-in timed out. Sign in again.")).toBeInTheDocument();
    expect(app.location().pathname).toBe("/login");
    expect(screen.getByRole("heading", { name: "Sign in to Docket" })).toBeInTheDocument();
  });

  it("MFA: 'Back to sign in' goes to the plain sign-in page", async () => {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    const user = userEvent.setup();
    const app = renderApp(`/sso/callback#mfaToken=${mfaChallenge()}`);

    await user.click(await screen.findByRole("button", { name: "Back to sign in" }));

    expect(await screen.findByRole("heading", { name: "Sign in to Docket" })).toBeInTheDocument();
    expect(app.location().search).toEqual({});
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["OIDC_EMAIL_NOT_VERIFIED", "Your email address isn't verified with that provider."],
    ["OIDC_STATE_MISMATCH", "or was started in another browser. Try again."],
    ["OIDC_CALLBACK_FAILED", "Single sign-on didn't finish."],
    ["%3Cimg%20src%3Dx%3E", "Single sign-on didn't finish."],
  ])("error %s: says what happened on the sign-in page", async (code, message) => {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    const app = renderApp(`/sso/callback#error=${code}`);

    expect(await screen.findByText(message, { exact: false })).toBeInTheDocument();
    expect(app.location().pathname).toBe("/login");
    expect(app.location().hash).toBe("");
  });

  it("without a fragment (a reload): to the sign-in page, which sends a signed-in user on", async () => {
    server.use(
      http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
      meHandler(),
      workspacesHandler(),
    );
    const app = renderApp("/sso/callback");

    await waitFor(() => {
      expect(app.location().pathname).toBe("/");
    });
  });
});

describe("sign-up page: SSO buttons", () => {
  it("offers the same providers, and keeps where the user was going", async () => {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"), ssoProvidersHandler(["google"]));
    const assign = vi.spyOn(browser, "assign").mockImplementation(() => undefined);
    server.use(
      http.get("*/api/v1/auth/oidc/:provider", () =>
        HttpResponse.json({
          status: "success",
          data: { authorizationUrl: "https://accounts.google.com/x", state: "s" },
        }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/signup?returnTo=%2Finvitations%2Fabc");

    await screen.findByRole("heading", { name: "Create your Docket account" });
    await user.click(await screen.findByRole("button", { name: "Continue with Google" }));

    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith("https://accounts.google.com/x");
    });
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe("/invitations/abc");
  });
});
