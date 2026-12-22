import sgMail from "@sendgrid/mail";

// SEC-FIX [SEC-001]: Validate SendGrid API key at startup
const sendgridApiKey = process.env.SENDGRID_API_KEY;
if (!sendgridApiKey) {
  console.warn("[EMAIL] SENDGRID_API_KEY not configured - email sending will fail");
} else {
  sgMail.setApiKey(sendgridApiKey);
}

// SECURITY FIX [VULN-011]: HTML-escape user input before embedding in email
function escapeHtml(str: string): string {
  return str.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** Whether outgoing email is set up (a SendGrid API key). */
export function isEmailConfigured(): boolean {
  return !!sendgridApiKey && sendgridApiKey.startsWith("SG.");
}

/**
 * Public base URL of the app for links in emails: APP_URL (e.g. https://forum.example.org), REPLIT_DOMAIN as the
 * older name. Without it no link can be built, so nothing is sent.
 */
function appBaseUrl(): string {
  const base = (process.env.APP_URL || process.env.REPLIT_DOMAIN || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/.test(base)) throw new Error("APP_URL is not configured (needed for links in emails)");
  return base;
}

export async function sendVerificationEmail(email: string, username: string, token: string) {
  // Redeemed by GET /api/verify-email (server/auth.ts), which redirects into the app
  const verificationLink = `${appBaseUrl()}/api/verify-email?token=${encodeURIComponent(token)}`;
  const safeUsername = escapeHtml(username);

  const msg = {
    to: email,
    from: "noreply@purecoffee.com", // Replace with your verified sender
    subject: "Verify your Pure Coffee account",
    html: `
      <div>
        <h2>Welcome to Pure Coffee, ${safeUsername}!</h2>
        <p>Please verify your email address by clicking the link below:</p>
        <p><a href="${verificationLink}">Verify Email Address</a></p>
        <p>If you didn't create an account, you can safely ignore this email.</p>
      </div>
    `,
  };

  try {
    await sgMail.send(msg);
  } catch (error) {
    console.error("Error sending verification email:", error);
    throw new Error("Failed to send verification email", { cause: error });
  }
}
