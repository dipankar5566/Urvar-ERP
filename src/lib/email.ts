// Generic outbound SMTP email, ported from D:\urvar-crm\src\lib\email.ts.
// Provider-agnostic nodemailer wrapper, same env var names as CRM so the
// two apps can eventually share one SMTP account (Phase 2+): SMTP_HOST,
// SMTP_PORT (default 587, 465 implies secure), SMTP_USER/SMTP_PASS
// (optional — some providers allow unauthenticated relay), SMTP_FROM.
// Never throws — callers (quotation notify, later invoice/reminder email)
// always treat email as best-effort and keep working if it's unconfigured
// or fails.
import nodemailer, { type Transporter } from "nodemailer";

let transporter: Transporter | null = null;

export function isEmailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);
}

function getTransporter(): Transporter {
  if (transporter) return transporter;
  const port = Number(process.env.SMTP_PORT ?? 587);
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  return transporter;
}

export async function sendEmail(options: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  attachments?: { filename: string; content: Buffer; contentType?: string }[];
}): Promise<{ success: boolean; providerMessageId?: string; error?: string }> {
  if (!isEmailConfigured()) {
    return { success: false, error: "Email is not configured (SMTP_HOST/SMTP_FROM unset)" };
  }
  try {
    const info = await getTransporter().sendMail({
      from: process.env.SMTP_FROM,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
      replyTo: options.replyTo,
      attachments: options.attachments,
    });
    return { success: true, providerMessageId: info.messageId };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : "Could not send email" };
  }
}
