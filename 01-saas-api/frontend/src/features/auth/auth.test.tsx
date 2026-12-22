import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { userProfile } from "@/test/fixtures/user";
import {
  meHandler,
  workspacesHandler,
  refreshFails,
  sessionResponse,
  tokenResponse,
} from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

const ok = () => HttpResponse.json({ status: "success", message: "ok" });

/** No session at page load. */
function signedOut() {
  server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
}

function signedIn(profile = userProfile()) {
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(profile),
    workspacesHandler(),
  );
}

/** Records request bodies sent to `path`, answering with `respond`. */
function capture(path: string, respond: () => Response) {
  const bodies: unknown[] = [];
  server.use(
    http.post(`*${path}`, async ({ request }) => {
      const text = await request.text();
      bodies.push(text ? JSON.parse(text) : null);
      return respond();
    }),
  );
  return bodies;
}

async function fillLogin(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Email"), "priya@harborlabs.dev");
  await user.type(screen.getByLabelText("Password"), "correct horse battery");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("sign in", () => {
  it("signs in and goes on to where the user was going", async () => {
    signedOut();
    const bodies = capture("/api/v1/auth/login", () => sessionResponse(makeJwt()));
    server.use(meHandler(), workspacesHandler());
    const user = userEvent.setup();
    const app = renderApp("/login?returnTo=%2Fblocked%3Frequires%3Dsso");

    await fillLogin(user);

    await waitFor(() => {
      expect(app.location().pathname).toBe("/blocked");
    });
    expect(bodies).toEqual([{ email: "priya@harborlabs.dev", password: "correct horse battery" }]);
    expect(app.session.getState().status).toBe("signed-in");
  });

  it("checks the fields before sending anything", async () => {
    signedOut();
    const bodies = capture("/api/v1/auth/login", () => sessionResponse(makeJwt()));
    const user = userEvent.setup();
    renderApp("/login");

    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Enter your email address")).toBeInTheDocument();
    expect(screen.getByText("Enter your password")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveFocus();

    await user.type(screen.getByLabelText("Email"), "priya@");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Enter an email address like name@company.com")).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("says email or password is wrong without saying which, and clears the password", async () => {
    signedOut();
    server.use(http.post("*/api/v1/auth/login", () => problem(401, "INVALID_CREDENTIALS")));
    const user = userEvent.setup();
    const app = renderApp("/login");

    await fillLogin(user);

    expect(await screen.findByText("Email or password is incorrect.")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.getByLabelText("Password")).toHaveFocus();
    expect(screen.queryByText(/^ID /)).not.toBeInTheDocument(); // a known answer: no ID
    expect(app.session.getState().status).toBe("signed-out");
  });

  it("puts the server's field errors on their fields", async () => {
    signedOut();
    server.use(
      http.post("*/api/v1/auth/login", () =>
        problem(422, "VALIDATION_ERROR", {
          errors: [{ field: "body.email", message: "Invalid email address" }],
        }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);

    expect(await screen.findByText("Invalid email address")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveAttribute("aria-invalid", "true");
  });

  it("says when to try again after too many attempts", async () => {
    signedOut();
    server.use(
      http.post("*/api/v1/auth/login", () =>
        problem(429, "RATE_LIMIT_EXCEEDED", { headers: { "Retry-After": "42" } }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);

    expect(
      await screen.findByText("Too many requests. Try again in 42 seconds."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveValue("correct horse battery");
  });

  it("shows the correlation ID for an error it didn't expect", async () => {
    signedOut();
    server.use(
      http.post("*/api/v1/auth/login", () =>
        problem(500, "INTERNAL_ERROR", { title: "Internal Server Error", detail: "Boom" }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);

    expect(await screen.findByText("Internal Server Error. Boom")).toBeInTheDocument();
    expect(screen.getByText("ID 0190c7e0-0000-7000-8000-000000000000")).toBeInTheDocument();
  });

  it("says when Docket can't be reached", async () => {
    signedOut();
    server.use(http.post("*/api/v1/auth/login", () => HttpResponse.error()));
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);

    expect(
      await screen.findByText("Can't reach Docket. Check your connection, then try again."),
    ).toBeInTheDocument();
  });

  it("explains why the user is here after a password reset", async () => {
    signedOut();
    renderApp("/login?reason=password-reset");
    expect(await screen.findByText("Password changed")).toBeInTheDocument();
  });
});

describe("sign in with two-step verification", () => {
  const MFA_TOKEN = "mfa-challenge-token";

  function mfaRequired() {
    server.use(
      http.post("*/api/v1/auth/login", () =>
        HttpResponse.json({ status: "success", data: { mfaRequired: true, mfaToken: MFA_TOKEN } }),
      ),
    );
  }

  it("asks for the code, and six digits sign in without pressing the button", async () => {
    signedOut();
    mfaRequired();
    const bodies = capture("/api/v1/auth/mfa/verify", () => sessionResponse(makeJwt()));
    server.use(meHandler(), workspacesHandler());
    const user = userEvent.setup();
    const app = renderApp("/login");

    await fillLogin(user);
    expect(
      await screen.findByRole("heading", { name: "Two-step verification" }),
    ).toBeInTheDocument();
    expect(screen.getByText("priya@harborlabs.dev")).toBeInTheDocument();
    const code = screen.getByLabelText("Authentication code");
    expect(code).toHaveFocus();
    expect(code).toHaveAttribute("autocomplete", "one-time-code");

    await user.keyboard("123456");

    await waitFor(() => {
      expect(app.location().pathname).toBe("/");
    });
    expect(bodies).toEqual([{ mfaToken: MFA_TOKEN, totpCode: "123456" }]);
    // The challenge never reaches the address bar.
    expect(JSON.stringify(app.router.state.location)).not.toContain(MFA_TOKEN);
  });

  it.each([
    ["INVALID_MFA_CODE", "That code didn't work. Enter the code your app shows now."],
    ["MFA_CODE_REPLAYED", "That code was already used. Wait for the next one, then enter it."],
  ])("%s: says so on the code and clears it for the next try", async (code, message) => {
    signedOut();
    mfaRequired();
    server.use(http.post("*/api/v1/auth/mfa/verify", () => problem(401, code)));
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);
    await screen.findByLabelText("Authentication code");
    await user.keyboard("123456");

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByLabelText("Authentication code")).toHaveValue("");
    await waitFor(() => {
      expect(screen.getByLabelText("Authentication code")).toHaveFocus();
    });
  });

  it.each([
    [
      "MFA_TOKEN_LOCKED",
      "Too many incorrect codes. Enter your password again to get new attempts.",
    ],
    ["MFA_TOKEN_EXPIRED", "Sign-in timed out. Enter your password again."],
    ["INVALID_MFA_TOKEN", "Sign-in timed out. Enter your password again."],
    ["MFA_TOKEN_USED", "That sign-in attempt was already used. Enter your password again."],
    ["MFA_NOT_ENABLED", "Two-step verification was turned off for this account. Sign in again."],
  ])("%s: back to the password, saying why, email kept", async (code, message) => {
    signedOut();
    mfaRequired();
    server.use(http.post("*/api/v1/auth/mfa/verify", () => problem(401, code)));
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);
    await screen.findByLabelText("Authentication code");
    await user.keyboard("123456");

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sign in to Docket" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("priya@harborlabs.dev");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("MFA_LOCKED: says how long to wait", async () => {
    signedOut();
    mfaRequired();
    server.use(
      http.post("*/api/v1/auth/mfa/verify", () =>
        problem(429, "MFA_LOCKED", { headers: { "Retry-After": "900" } }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);
    await screen.findByLabelText("Authentication code");
    await user.keyboard("123456");

    expect(
      await screen.findByText(
        "Too many incorrect codes for this account. Wait 15 minutes, then sign in again.",
      ),
    ).toBeInTheDocument();
  });

  it("RATE_LIMIT_EXCEEDED: says when to try again, and keeps the step", async () => {
    signedOut();
    mfaRequired();
    server.use(
      http.post("*/api/v1/auth/mfa/verify", () =>
        problem(429, "RATE_LIMIT_EXCEEDED", { headers: { "Retry-After": "42" } }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);
    await screen.findByLabelText("Authentication code");
    await user.keyboard("123456");

    expect(
      await screen.findByText("Too many requests. Try again in 42 seconds."),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Two-step verification" })).toBeInTheDocument();
  });

  it("MFA_UNAVAILABLE: try again later, and it didn't count", async () => {
    signedOut();
    mfaRequired();
    server.use(http.post("*/api/v1/auth/mfa/verify", () => problem(503, "MFA_UNAVAILABLE")));
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);
    await screen.findByLabelText("Authentication code");
    await user.keyboard("123456");

    expect(await screen.findByText(/this attempt didn't count against you/)).toBeInTheDocument();
  });

  it("takes a backup code instead, and says when one is used up", async () => {
    signedOut();
    mfaRequired();
    let attempt = 0;
    const bodies = capture("/api/v1/auth/mfa/verify", () => {
      attempt += 1;
      return attempt === 1 ? problem(401, "INVALID_BACKUP_CODE") : sessionResponse(makeJwt());
    });
    server.use(meHandler(), workspacesHandler());
    const user = userEvent.setup();
    const app = renderApp("/login");

    await fillLogin(user);
    await user.click(await screen.findByRole("button", { name: "Use a backup code" }));
    await user.type(screen.getByLabelText("Backup code"), "aaaa-bbbb-cccc");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(
      await screen.findByText(
        "That backup code isn't valid or was already used. Each code works once.",
      ),
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Backup code"));
    await user.type(screen.getByLabelText("Backup code"), " 1a2b-3c4d-5e6f ");
    await user.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => {
      expect(app.location().pathname).toBe("/");
    });
    expect(bodies).toEqual([
      { mfaToken: MFA_TOKEN, backupCode: "aaaa-bbbb-cccc" },
      { mfaToken: MFA_TOKEN, backupCode: "1a2b-3c4d-5e6f" },
    ]);
  });

  it("can go back to the password step", async () => {
    signedOut();
    mfaRequired();
    const user = userEvent.setup();
    renderApp("/login");

    await fillLogin(user);
    await user.click(await screen.findByRole("button", { name: "Back to sign in" }));

    expect(screen.getByRole("heading", { name: "Sign in to Docket" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("sign up", () => {
  async function fillSignup(user: ReturnType<typeof userEvent.setup>, password = "long enough pw") {
    await user.type(await screen.findByLabelText("Full name"), "Priya Raman");
    await user.type(screen.getByLabelText("Email"), "priya@harborlabs.dev");
    await user.type(screen.getByLabelText("Password"), password);
    await user.click(screen.getByRole("button", { name: "Create account" }));
  }

  it("creates the account, signs in and asks to confirm the email", async () => {
    signedOut();
    const bodies = capture("/api/v1/auth/signup", () => sessionResponse(makeJwt(), 201));
    server.use(meHandler(userProfile({ isVerified: false })), workspacesHandler());
    const user = userEvent.setup();
    const app = renderApp("/signup");

    await fillSignup(user);

    expect(await screen.findByText("Confirm your email address.")).toBeInTheDocument();
    expect(app.location().pathname).toBe("/");
    expect(bodies).toEqual([
      { fullName: "Priya Raman", email: "priya@harborlabs.dev", password: "long enough pw" },
    ]);
  });

  it("asks for at least 8 characters before sending", async () => {
    signedOut();
    const bodies = capture("/api/v1/auth/signup", () => sessionResponse(makeJwt(), 201));
    const user = userEvent.setup();
    renderApp("/signup");

    await fillSignup(user, "short");

    expect(await screen.findByText("Use at least 8 characters")).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("EMAIL_ALREADY_EXISTS: says so on the email, with a way in", async () => {
    signedOut();
    server.use(http.post("*/api/v1/auth/signup", () => problem(409, "EMAIL_ALREADY_EXISTS")));
    const user = userEvent.setup();
    renderApp("/signup?returnTo=%2Fblocked%3Frequires%3Dsso");

    await fillSignup(user);

    expect(
      await screen.findByText("An account with this email already exists."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveFocus();
    expect(screen.getByRole("link", { name: "Sign in instead" })).toHaveAttribute(
      "href",
      "/login?returnTo=%2Fblocked%3Frequires%3Dsso",
    );
  });
});

describe("forgot password", () => {
  it("sends the link and says to check email, without saying whether the account exists", async () => {
    signedOut();
    const bodies = capture("/api/v1/auth/forgot-password", ok);
    const user = userEvent.setup();
    renderApp("/forgot-password");

    await user.type(await screen.findByLabelText("Email"), "  priya@harborlabs.dev ");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.getByText(/If an account exists for/)).toHaveTextContent("priya@harborlabs.dev");
    expect(bodies).toEqual([{ email: "priya@harborlabs.dev" }]);
  });

  it("shows rate limiting on the form", async () => {
    signedOut();
    server.use(
      http.post("*/api/v1/auth/forgot-password", () =>
        problem(429, "RATE_LIMIT_EXCEEDED", { headers: { "Retry-After": "60" } }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/forgot-password");

    await user.type(await screen.findByLabelText("Email"), "priya@harborlabs.dev");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(
      await screen.findByText("Too many requests. Try again in 60 seconds."),
    ).toBeInTheDocument();
  });
});

describe("reset password (emailed link)", () => {
  it("takes the token out of the address bar, then resets and goes to sign in", async () => {
    signedOut();
    const bodies = capture("/api/v1/auth/reset-password", ok);
    const user = userEvent.setup();
    const app = renderApp("/reset-password?token=reset-token-123");

    const field = await screen.findByLabelText("New password");
    expect(app.location().search).toEqual({});
    expect(app.location().href).not.toContain("reset-token-123");

    await user.type(field, "a brand new password");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByText("Password changed")).toBeInTheDocument();
    expect(app.location().pathname).toBe("/login");
    expect(bodies).toEqual([{ token: "reset-token-123", newPassword: "a brand new password" }]);
  });

  it("signs a signed-in user out here too, since the server ended every session", async () => {
    signedIn();
    capture("/api/v1/auth/reset-password", ok);
    const logouts = capture("/api/v1/auth/logout", ok);
    const user = userEvent.setup();
    const app = renderApp("/reset-password?token=reset-token-123");

    await user.type(await screen.findByLabelText("New password"), "a brand new password");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByText("Password changed")).toBeInTheDocument();
    expect(logouts).toHaveLength(1);
    expect(app.session.getState()).toEqual({ status: "signed-out", reason: "logout" });
  });

  it("INVALID_RESET_TOKEN: says the link can't be used and offers a new one", async () => {
    signedOut();
    server.use(
      http.post("*/api/v1/auth/reset-password", () => problem(400, "INVALID_RESET_TOKEN")),
    );
    const user = userEvent.setup();
    renderApp("/reset-password?token=spent");

    await user.type(await screen.findByLabelText("New password"), "a brand new password");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(
      await screen.findByRole("heading", { name: "This reset link can't be used" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Send a new link" })).toHaveAttribute(
      "href",
      "/forgot-password",
    );
  });

  it("without a token (or after a reload) asks for a new link", async () => {
    signedOut();
    renderApp("/reset-password");
    expect(
      await screen.findByRole("heading", { name: "This reset link can't be used" }),
    ).toBeInTheDocument();
  });
});

describe("verify email (emailed link)", () => {
  it("verifies once, takes the token out of the address bar, and offers sign-in", async () => {
    signedOut();
    const bodies = capture("/api/v1/auth/verify-email", ok);
    const app = renderApp("/verify-email?token=verify-token-123");

    expect(await screen.findByRole("heading", { name: "Email verified" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(app.location().href).not.toContain("verify-token-123");
    expect(bodies).toEqual([{ token: "verify-token-123" }]);
  });

  it("signed in: refreshes the account so the banner goes away", async () => {
    let verified = false;
    server.use(
      http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
      http.get("*/api/v1/users/me", () =>
        HttpResponse.json({
          status: "success",
          data: { user: userProfile({ isVerified: verified }) },
        }),
      ),
      http.post("*/api/v1/auth/verify-email", () => {
        verified = true;
        return ok();
      }),
      workspacesHandler(),
    );
    const user = userEvent.setup();
    const app = renderApp("/");
    expect(await screen.findByText("Confirm your email address.")).toBeInTheDocument();

    await app.router.navigate({ to: "/verify-email", search: { token: "t" } });
    await user.click(await screen.findByRole("link", { name: "Continue to Docket" }));

    expect(await screen.findByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("Confirm your email address.")).not.toBeInTheDocument();
    });
  });

  it("INVALID_VERIFICATION_TOKEN, signed in: offers to send a new link", async () => {
    signedIn(userProfile({ isVerified: false }));
    server.use(
      http.post("*/api/v1/auth/verify-email", () => problem(400, "INVALID_VERIFICATION_TOKEN")),
    );
    const resends = capture("/api/v1/auth/resend-verification", ok);
    const user = userEvent.setup();
    renderApp("/verify-email?token=old");

    expect(
      await screen.findByRole("heading", { name: "This verification link can't be used" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send a new link" }));

    expect(await screen.findByText(/The link works for 24 hours/)).toBeInTheDocument();
    expect(resends).toEqual([{ email: "priya@harborlabs.dev" }]);
  });

  it("INVALID_VERIFICATION_TOKEN, signed out: points to sign in", async () => {
    signedOut();
    server.use(
      http.post("*/api/v1/auth/verify-email", () => problem(400, "INVALID_VERIFICATION_TOKEN")),
    );
    renderApp("/verify-email?token=old");

    expect(
      await screen.findByRole("heading", { name: "This verification link can't be used" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
  });

  it("a server error offers a retry that keeps the token", async () => {
    signedOut();
    let attempt = 0;
    const bodies = capture("/api/v1/auth/verify-email", () => {
      attempt += 1;
      return attempt === 1 ? problem(503, "SERVICE_OVERLOADED") : ok();
    });
    const user = userEvent.setup();
    renderApp("/verify-email?token=verify-token-123");

    await user.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Email verified" })).toBeInTheDocument();
    expect(bodies).toEqual([{ token: "verify-token-123" }, { token: "verify-token-123" }]);
  });
});

describe("verify-email banner", () => {
  it("is hidden for a verified account", async () => {
    signedIn();
    renderApp("/");
    expect(await screen.findByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    expect(screen.queryByText("Confirm your email address.")).not.toBeInTheDocument();
  });

  it("resends, and shows rate limiting next to the button", async () => {
    signedIn(userProfile({ isVerified: false }));
    server.use(
      http.post("*/api/v1/auth/resend-verification", () =>
        problem(429, "RATE_LIMIT_EXCEEDED", { headers: { "Retry-After": "20" } }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/");

    await user.click(await screen.findByRole("button", { name: "Send a new link" }));

    expect(
      await screen.findByText("Too many requests. Try again in 20 seconds."),
    ).toBeInTheDocument();
  });
});

describe("secrets in memory", () => {
  it("drops the password from the mutation cache once signed in", async () => {
    signedOut();
    server.use(
      http.post("*/api/v1/auth/login", () => sessionResponse(makeJwt())),
      meHandler(),
      workspacesHandler(),
    );
    const user = userEvent.setup();
    const app = renderApp("/login");

    await fillLogin(user);
    await screen.findByRole("heading", { name: "Welcome" });

    await waitFor(() => {
      expect(
        JSON.stringify(
          app.queryClient
            .getMutationCache()
            .getAll()
            .map((m) => m.state),
        ),
      ).not.toContain("correct horse battery");
    });
  });
});
