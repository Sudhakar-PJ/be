import { describe, expect, it } from "vitest";
import {
  appLink,
  escapeHtml,
  renderPasswordResetEmail,
  renderTaskAssignedEmail,
  renderVerificationEmail,
  renderWelcomeEmail,
  renderWorkspaceInvitationEmail,
  type BrandConfig,
} from "../../src/services/email/templates";

const brand: BrandConfig = { appName: "Acme Tasks", appBaseUrl: "https://app.acme.test/" };
const evil = `<script>alert("x")</script> & 'co'`;

describe("email templates", () => {
  it("escapes HTML special characters", () => {
    expect(escapeHtml(evil)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;co&#39;",
    );
  });

  it("builds links on the frontend origin with encoded query parameters", () => {
    expect(appLink(brand, "/verify-email", { token: "a+b/c=" })).toBe(
      "https://app.acme.test/verify-email?token=a%2Bb%2Fc%3D",
    );
  });

  it("keeps a sub-path in the frontend base URL", () => {
    const sub: BrandConfig = { appName: "A", appBaseUrl: "https://example.com/app/" };
    expect(appLink(sub, "/invitations/abc")).toBe("https://example.com/app/invitations/abc");
    expect(appLink(sub, "/verify-email", { token: "t" })).toBe(
      "https://example.com/app/verify-email?token=t",
    );
  });

  it("verification email links to /verify-email with the token in HTML and text", () => {
    const email = renderVerificationEmail(brand, {
      name: "Ada Lovelace",
      token: "tok123",
      expiresInHours: 24,
    });
    expect(email.subject).toBe("Verify your email for Acme Tasks");
    const link = "https://app.acme.test/verify-email?token=tok123";
    expect(email.html).toContain(`href="${link}"`);
    expect(email.text).toContain(link);
    expect(email.text).toContain("Hi Ada,");
    expect(email.html).toContain("24 hours");
  });

  it("password reset email links to /reset-password and says it signs out other devices", () => {
    const email = renderPasswordResetEmail(brand, {
      name: "Ada",
      token: "reset-tok",
      expiresInMinutes: 60,
    });
    expect(email.html).toContain("https://app.acme.test/reset-password?token=reset-tok");
    expect(email.text).toContain("60 minutes");
    expect(email.text).toContain("signs you out on all your devices");
  });

  it("invitation email links to /invitations/:token and names workspace, inviter and role", () => {
    const email = renderWorkspaceInvitationEmail(brand, {
      workspaceName: "Platform Team",
      inviterName: "Grace Hopper",
      role: "ADMIN",
      token: "inv/tok",
      expiresAt: new Date("2026-12-13T10:00:00Z"),
    });
    expect(email.subject).toBe("Grace Hopper invited you to join Platform Team on Acme Tasks");
    expect(email.html).toContain("https://app.acme.test/invitations/inv%2Ftok");
    expect(email.text).toContain("as Admin");
    expect(email.text).toContain("Sun, 13 Dec 2026 10:00:00 UTC");
  });

  it("invitation email falls back when the inviter has no name (deleted account)", () => {
    const email = renderWorkspaceInvitationEmail(brand, {
      workspaceName: "W",
      inviterName: null,
      role: "MEMBER",
      token: "t",
      expiresAt: new Date(),
    });
    expect(email.subject.startsWith("A teammate invited you")).toBe(true);
  });

  it("task email links to the task inside its workspace", () => {
    const email = renderTaskAssignedEmail(brand, {
      taskTitle: "Fix login",
      taskNumber: 42,
      taskId: "t-1",
      projectId: "p-1",
      tenantId: "w-1",
      assignerName: "Linus",
    });
    expect(email.subject).toBe("[Task #42] Assigned: Fix login");
    expect(email.html).toContain("https://app.acme.test/projects/p-1/tasks/t-1?workspace=w-1");
  });

  it("escapes user-controlled values in every template and keeps subjects on one line", () => {
    const rendered = [
      renderWelcomeEmail(brand, { name: evil }),
      renderVerificationEmail(brand, { name: evil, token: "t", expiresInHours: 24 }),
      renderPasswordResetEmail(brand, { name: evil, token: "t", expiresInMinutes: 60 }),
      renderWorkspaceInvitationEmail(brand, {
        workspaceName: `${evil}\r\nBcc: victim@example.com`,
        inviterName: evil,
        role: "MEMBER",
        token: "t",
        expiresAt: new Date(),
      }),
      renderTaskAssignedEmail(brand, {
        taskTitle: `${evil}\nX-Injected: 1`,
        taskNumber: 1,
        taskId: "t",
        projectId: "p",
        tenantId: "w",
        assignerName: evil,
      }),
    ];
    for (const email of rendered) {
      expect(email.html).not.toContain("<script>");
      expect(email.subject).not.toMatch(/[\r\n]/);
      expect(email.text.length).toBeGreaterThan(20);
    }
  });
});
