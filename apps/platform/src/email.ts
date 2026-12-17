import { codeShaped } from "@rally/contracts/zod-diagnostics";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/**
 * How the platform mails a person: confirm-email and reset-password links.
 * `consoleUrl` is the console's own address, which every link starts with.
 * It is configured, never read from a request, so a forged Host header
 * cannot point a reset link at another site.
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
 * reach the caller, and a reset request answers alike for an address with
 * no account. A failure is logged by its code only: the provider's message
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

export function verifyMessage(email: EmailConfig, to: string, link: string): EmailMessage {
  return {
    to,
    subject: "Confirm your Rally email",
    text: `Open this link to confirm your email for Rally:\n\n${email.consoleUrl}/#/verify-email?token=${encodeURIComponent(link)}\n\nYou need a confirmed email to buy credits. If you did not make a Rally account, ignore this message.\n`,
  };
}

export function resetMessage(email: EmailConfig, to: string, link: string): EmailMessage {
  return {
    to,
    subject: "Reset your Rally password",
    text: `Open this link to choose a new password for Rally:\n\n${email.consoleUrl}/#/reset-password?token=${encodeURIComponent(link)}\n\nIt works once, and it signs you out everywhere else. If you did not ask for this, ignore this message: your password stays as it is.\n`,
  };
}
