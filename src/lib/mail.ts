import nodemailer from "nodemailer";

/**
 * Send a plain-text email when SMTP is configured.
 *
 * When SMTP is unset the mail is not sent and only that fact is
 * logged. The body is never printed: it can carry a password
 * reset link, and anyone who can read the logs could use it.
 * Set the SMTP_* env vars to send mail for real.
 */
export async function sendMail(input: {
  subject: string;
  text: string;
  to: string;
}): Promise<{ delivered: boolean }> {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || user;

  if (!host || !user || !pass || !from) {
    console.log("[mail] SMTP not configured; email not sent.");
    return { delivered: false };
  }

  const transport = nodemailer.createTransport({
    auth: { pass, user },
    host,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: Number(process.env.SMTP_PORT ?? 587) === 465,
  });
  await transport.sendMail({
    from,
    subject: input.subject,
    text: input.text,
    to: input.to,
  });
  return { delivered: true };
}

export function appUrl(path: string): string {
  const base = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return `${base}${path}`;
}
