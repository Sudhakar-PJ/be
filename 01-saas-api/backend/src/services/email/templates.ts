/**
 * Transactional email templates.
 *
 * Every template returns a subject, an HTML body and a plain-text body. The HTML uses a
 * table layout with inline styles, which is what email clients (Outlook and Gmail in
 * particular) render reliably. All user-controlled values (names, titles, workspace names)
 * are HTML-escaped before they are inserted.
 */

export interface BrandConfig {
  /** Product name shown in subjects, headers and footers. */
  appName: string;
  /** Frontend origin used to build links, e.g. https://app.example.com (no trailing slash). */
  appBaseUrl: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export type EmailTemplateName =
  | "welcome-email"
  | "email-verification"
  | "password-reset"
  | "workspace-invitation"
  | "task-assigned"
  | "email-change-confirm"
  | "email-change-notice";

// ---------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]!);
}

/** Builds an absolute frontend link with properly encoded query parameters. */
export function appLink(
  brand: BrandConfig,
  pathname: string,
  query: Record<string, string> = {},
): string {
  // Resolve relative to the base so a sub-path (https://example.com/app) is kept.
  const url = new URL(pathname.replace(/^\/+/, ""), `${brand.appBaseUrl.replace(/\/+$/, "")}/`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

/** Strips characters that would break a single-line subject header. */
function subjectSafe(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function firstName(fullName: string): string {
  const trimmed = fullName.trim();
  return trimmed.split(/\s+/)[0] || trimmed || "there";
}

const COLORS = {
  page: "#f4f5f7",
  card: "#ffffff",
  text: "#1f2328",
  muted: "#59636e",
  border: "#e1e4e8",
  accent: "#4f46e5",
  accentText: "#ffffff",
};

interface LayoutInput {
  brand: BrandConfig;
  /** Hidden preview line shown by inbox lists next to the subject. */
  preheader: string;
  heading: string;
  /** Already-escaped HTML paragraphs. */
  paragraphs: string[];
  action?: { label: string; url: string };
  /** Already-escaped HTML shown under the button in small print. */
  note?: string;
  /** Why the recipient got this email (plain text, escaped here). */
  reason: string;
}

function layout(input: LayoutInput): string {
  const { brand, action } = input;
  const appName = escapeHtml(brand.appName);
  const paragraphs = input.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:${COLORS.text};">${p}</p>`,
    )
    .join("\n");

  const button = action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
  <tr>
    <td style="border-radius:6px;background:${COLORS.accent};">
      <a href="${escapeHtml(action.url)}" target="_blank" rel="noopener"
         style="display:inline-block;padding:12px 24px;font-size:16px;font-weight:600;line-height:20px;color:${COLORS.accentText};text-decoration:none;border-radius:6px;">${escapeHtml(action.label)}</a>
    </td>
  </tr>
</table>
<p style="margin:0 0 16px;font-size:13px;line-height:20px;color:${COLORS.muted};">
  If the button doesn't work, copy and paste this link into your browser:<br>
  <a href="${escapeHtml(action.url)}" style="color:${COLORS.accent};word-break:break-all;">${escapeHtml(action.url)}</a>
</p>`
    : "";

  const note = input.note
    ? `<p style="margin:0 0 16px;font-size:13px;line-height:20px;color:${COLORS.muted};">${input.note}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(input.heading)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.page};">
  <tr>
    <td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
        <tr>
          <td style="padding:0 0 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:18px;font-weight:700;color:${COLORS.text};">${appName}</td>
        </tr>
        <tr>
          <td style="background:${COLORS.card};border:1px solid ${COLORS.border};border-radius:8px;padding:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
            <h1 style="margin:0 0 16px;font-size:22px;line-height:30px;font-weight:700;color:${COLORS.text};">${escapeHtml(input.heading)}</h1>
            ${paragraphs}
            ${button}
            ${note}
          </td>
        </tr>
        <tr>
          <td style="padding:16px 8px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:${COLORS.muted};">
            ${escapeHtml(input.reason)}<br>
            &copy; ${new Date().getUTCFullYear()} ${appName}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

function textBody(
  lines: (string | false | undefined)[],
  brand: BrandConfig,
  reason: string,
): string {
  return [
    ...lines.filter((l): l is string => typeof l === "string"),
    "",
    "--",
    reason,
    brand.appName,
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

// ---------------------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------------------

export function renderWelcomeEmail(brand: BrandConfig, data: { name: string }): RenderedEmail {
  const name = firstName(data.name);
  const url = appLink(brand, "/");
  const reason = `You're receiving this because you created a ${brand.appName} account.`;
  return {
    subject: `Welcome to ${subjectSafe(brand.appName)}, ${subjectSafe(name)}!`,
    html: layout({
      brand,
      preheader: "Your account is ready. Here's how to get started.",
      heading: `Welcome, ${name}!`,
      paragraphs: [
        `Thanks for signing up for ${escapeHtml(brand.appName)}. Your account is ready.`,
        "To get started, create a workspace for your team, add a project, and invite your teammates.",
      ],
      action: { label: `Open ${brand.appName}`, url },
      note: "Don't forget to verify your email address using the separate email we sent you. You'll need it to join workspaces you're invited to.",
      reason,
    }),
    text: textBody(
      [
        `Welcome, ${name}!`,
        "",
        `Thanks for signing up for ${brand.appName}. Your account is ready.`,
        "To get started, create a workspace for your team, add a project, and invite your teammates.",
        "",
        `Open ${brand.appName}: ${url}`,
        "",
        "Don't forget to verify your email address using the separate email we sent you.",
      ],
      brand,
      reason,
    ),
  };
}

export function renderVerificationEmail(
  brand: BrandConfig,
  data: { name: string; token: string; expiresInHours: number },
): RenderedEmail {
  const name = firstName(data.name);
  const url = appLink(brand, "/verify-email", { token: data.token });
  const expiry = `${data.expiresInHours} hours`;
  const reason = `You're receiving this because this address was used to sign up for ${brand.appName}.`;
  return {
    subject: `Verify your email for ${subjectSafe(brand.appName)}`,
    html: layout({
      brand,
      preheader: `Confirm your email address. The link expires in ${expiry}.`,
      heading: "Verify your email address",
      paragraphs: [
        `Hi ${escapeHtml(name)},`,
        `Please confirm that this is your email address. Verifying lets you join workspaces you're invited to.`,
      ],
      action: { label: "Verify email address", url },
      note: `This link expires in ${escapeHtml(expiry)} and can only be used once. If you didn't create an account, you can safely ignore this email.`,
      reason,
    }),
    text: textBody(
      [
        `Hi ${name},`,
        "",
        "Please confirm that this is your email address by opening this link:",
        url,
        "",
        `The link expires in ${expiry} and can only be used once.`,
        "If you didn't create an account, you can safely ignore this email.",
      ],
      brand,
      reason,
    ),
  };
}

export function renderPasswordResetEmail(
  brand: BrandConfig,
  data: { name: string; token: string; expiresInMinutes: number },
): RenderedEmail {
  const name = firstName(data.name);
  const url = appLink(brand, "/reset-password", { token: data.token });
  const expiry = `${data.expiresInMinutes} minutes`;
  const reason = `You're receiving this because a password reset was requested for your ${brand.appName} account.`;
  return {
    subject: `Reset your ${subjectSafe(brand.appName)} password`,
    html: layout({
      brand,
      preheader: `Use this link to choose a new password. It expires in ${expiry}.`,
      heading: "Reset your password",
      paragraphs: [
        `Hi ${escapeHtml(name)},`,
        "We received a request to reset your password. Click the button below to choose a new one.",
        "Resetting your password signs you out on all your devices.",
      ],
      action: { label: "Choose a new password", url },
      note: `This link expires in ${escapeHtml(expiry)} and can only be used once. <strong>If you didn't request this, ignore this email.</strong> Your password won't change, and no one can reset it without this link.`,
      reason,
    }),
    text: textBody(
      [
        `Hi ${name},`,
        "",
        "We received a request to reset your password. Open this link to choose a new one:",
        url,
        "",
        "Resetting your password signs you out on all your devices.",
        `The link expires in ${expiry} and can only be used once.`,
        "If you didn't request this, ignore this email. Your password won't change.",
      ],
      brand,
      reason,
    ),
  };
}

export function renderEmailChangeConfirmEmail(
  brand: BrandConfig,
  data: { name: string; token: string; expiresInHours: number },
): RenderedEmail {
  const name = firstName(data.name);
  const url = appLink(brand, "/confirm-email-change", { token: data.token });
  const expiry = `${data.expiresInHours} hours`;
  const reason = `You're receiving this because someone asked to use this address for a ${brand.appName} account.`;
  return {
    subject: `Confirm your new ${subjectSafe(brand.appName)} email address`,
    html: layout({
      brand,
      preheader: `Confirm this address to finish changing your email. The link expires in ${expiry}.`,
      heading: "Confirm your new email address",
      paragraphs: [
        `Hi ${escapeHtml(name)},`,
        `Confirm that you want to use this address to sign in to ${escapeHtml(brand.appName)}. Your account keeps its old address until you do.`,
      ],
      action: { label: "Confirm new address", url },
      note: `This link expires in ${escapeHtml(expiry)} and can only be used once. <strong>If you didn't ask for this, ignore this email.</strong> Nothing changes without this link.`,
      reason,
    }),
    text: textBody(
      [
        `Hi ${name},`,
        "",
        `Confirm that you want to use this address to sign in to ${brand.appName}:`,
        url,
        "",
        "Your account keeps its old address until you do.",
        `The link expires in ${expiry} and can only be used once.`,
        "If you didn't ask for this, ignore this email. Nothing changes without this link.",
      ],
      brand,
      reason,
    ),
  };
}

export function renderEmailChangeNoticeEmail(
  brand: BrandConfig,
  data: { name: string; stage: "requested" | "completed" },
): RenderedEmail {
  const name = firstName(data.name);
  const reason = `You're receiving this because it's the address on your ${brand.appName} account.`;
  const requested = data.stage === "requested";
  const heading = requested
    ? "Your email address is being changed"
    : "Your email address was changed";
  const body = requested
    ? "Someone asked to change the email address on your account. We sent a confirmation link to the new address; until it's used, your account keeps this one."
    : "The email address on your account was changed. From now on, sign in with the new address. This address will no longer get messages about your account.";
  const warning = requested
    ? "If this wasn't you, change your password now: whoever did it knows it."
    : "If this wasn't you, reset your password right away and contact your workspace owner.";
  return {
    subject: requested
      ? `Your ${subjectSafe(brand.appName)} email address is being changed`
      : `Your ${subjectSafe(brand.appName)} email address was changed`,
    html: layout({
      brand,
      preheader: body,
      heading,
      paragraphs: [`Hi ${escapeHtml(name)},`, escapeHtml(body)],
      note: `<strong>${escapeHtml(warning)}</strong>`,
      reason,
    }),
    text: textBody([`Hi ${name},`, "", body, "", warning], brand, reason),
  };
}

export function renderWorkspaceInvitationEmail(
  brand: BrandConfig,
  data: {
    workspaceName: string;
    inviterName: string | null;
    role: string;
    token: string;
    expiresAt: Date;
  },
): RenderedEmail {
  const url = appLink(brand, `/invitations/${encodeURIComponent(data.token)}`);
  const inviter = data.inviterName?.trim() || "A teammate";
  const role = data.role.charAt(0) + data.role.slice(1).toLowerCase();
  const expires = data.expiresAt.toUTCString().replace(/ GMT$/, " UTC");
  const reason = `You're receiving this because ${inviter} invited this email address to a ${brand.appName} workspace.`;
  return {
    subject: `${subjectSafe(inviter)} invited you to join ${subjectSafe(data.workspaceName)} on ${subjectSafe(brand.appName)}`,
    html: layout({
      brand,
      preheader: `Join ${data.workspaceName} as ${role}.`,
      heading: `Join ${data.workspaceName}`,
      paragraphs: [
        `<strong>${escapeHtml(inviter)}</strong> invited you to join the <strong>${escapeHtml(data.workspaceName)}</strong> workspace on ${escapeHtml(brand.appName)} as <strong>${escapeHtml(role)}</strong>.`,
        "If you don't have an account yet, you can create one with this email address when you accept.",
      ],
      action: { label: "Accept invitation", url },
      note: `This invitation expires on ${escapeHtml(expires)}. You'll need to verify this email address before joining. If you weren't expecting this invitation, you can ignore this email.`,
      reason,
    }),
    text: textBody(
      [
        `${inviter} invited you to join the "${data.workspaceName}" workspace on ${brand.appName} as ${role}.`,
        "",
        "Accept the invitation here:",
        url,
        "",
        "If you don't have an account yet, you can create one with this email address when you accept.",
        `This invitation expires on ${expires}.`,
        "If you weren't expecting this invitation, you can ignore this email.",
      ],
      brand,
      reason,
    ),
  };
}

export function renderTaskAssignedEmail(
  brand: BrandConfig,
  data: {
    taskTitle: string;
    taskNumber: number;
    taskId: string;
    projectId: string;
    tenantId: string;
    assignerName: string;
  },
): RenderedEmail {
  const url = appLink(brand, `/projects/${data.projectId}/tasks/${data.taskId}`, {
    workspace: data.tenantId,
  });
  const reason = `You're receiving this because you were assigned a task in ${brand.appName}.`;
  return {
    subject: `[Task #${data.taskNumber}] Assigned: ${subjectSafe(data.taskTitle)}`,
    html: layout({
      brand,
      preheader: `${data.assignerName} assigned you task #${data.taskNumber}.`,
      heading: "You've been assigned a task",
      paragraphs: [
        `<strong>${escapeHtml(data.assignerName)}</strong> assigned you a task:`,
        `<span style="display:inline-block;padding:12px 16px;border:1px solid ${COLORS.border};border-radius:6px;background:${COLORS.page};"><span style="color:${COLORS.muted};">#${data.taskNumber}</span>&nbsp; <strong>${escapeHtml(data.taskTitle)}</strong></span>`,
      ],
      action: { label: "View task", url },
      reason,
    }),
    text: textBody(
      [
        `${data.assignerName} assigned you a task:`,
        "",
        `#${data.taskNumber} ${data.taskTitle}`,
        "",
        `View task: ${url}`,
      ],
      brand,
      reason,
    ),
  };
}
