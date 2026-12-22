import { codeShaped } from "@rally/contracts/zod-diagnostics";
import { EMAIL_LINK_MS } from "./limits";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/**
 * How the platform mails a person: the link that signs them in.
 * `consoleUrl` is the console's own address, which every link starts with.
 * It is configured, never read from a request, so a forged Host header
 * cannot point a sign-in link at another site.
 */
export interface EmailConfig {
  consoleUrl: string;
  send(message: EmailMessage): Promise<void>;
}

/** A Cloudflare Email Service `send_email` binding, as much of it as the platform uses. */
export interface SendEmailBinding {
  send(message: { to: string; from: string; subject: string; text: string }): Promise<unknown>;
}

/**
 * Mail through Cloudflare Email Service's Workers binding. `from` must be an
 * address on a domain onboarded to Email Service in the same account.
 */
export function cloudflareEmail(binding: SendEmailBinding, from: string, consoleUrl: string): EmailConfig {
  return {
    consoleUrl: consoleUrl.replace(/\/+$/u, ""),
    async send(message) {
      await binding.send({ to: message.to, from, subject: message.subject, text: message.text });
    },
  };
}

/**
 * Sends a message after the response, so how long a send takes does not
 * reach the caller. A failure is logged by its code only: the provider's message
 * can quote the address.
 */
export function sendLater(email: EmailConfig, message: EmailMessage, later: (work: Promise<unknown>) => void): void {
  later(
    email.send(message).catch((error: unknown) => {
      const reported = (error as { code?: unknown } | null)?.code;
      const code = typeof reported === "string" && codeShaped(reported) === reported ? reported : "unknown";
      console.warn(JSON.stringify({ event: "rally_email_failed", code }));
    }),
  );
}

export function signInMessage(email: EmailConfig, to: string, link: string): EmailMessage {
  return {
    to,
    subject: "Sign in to Rally",
    text: `Open this link to sign in to Rally:\n\n${email.consoleUrl}/#/sign-in?token=${encodeURIComponent(link)}\n\nIt works for ${EMAIL_LINK_MS / 60_000} minutes and signs you in once. Opened in a different browser from the one you asked from, it can show a code to type there, or to give the agent you asked to sign in for you. The code gives full use of the Rally account for this email, its keys and credit included. If you have no account yet, finishing makes one, and you agree to the terms (${email.consoleUrl}/terms.html) and privacy policy (${email.consoleUrl}/privacy.html).\n\nIf you did not ask for this, ignore this message, and give no one a code.\n`,
  };
}
