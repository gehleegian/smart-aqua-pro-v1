// Transactional email through the Brevo HTTP API (https://developers.brevo.com/reference/sendtransacemail).
// The API key is the BREVO_API_KEY secret; it is passed in by the caller and
// never logged. Callers inject `fetchImpl` in tests so nothing leaves the machine.

export const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

export type MailConfig = {
  apiKey: string;
  fromName: string;
  fromEmail: string;
  fetchImpl?: typeof fetch;
  /** Functions emulator: nothing is sent; to/subject/link are logged instead. */
  emulator?: { log?: (line: string) => void; capture?: (mail: { to: string; subject: string; text: string }) => Promise<unknown> };
};

export type SendEmailOptions = {
  replyTo?: { email: string; name?: string };
  tags?: string[];
};

/**
 * The emulator transport, or undefined anywhere else: FUNCTIONS_EMULATOR is set
 * only by the Functions emulator, so production never captures email text.
 */
export function emulatorTransport(
  env: Record<string, string | undefined>,
  capture: NonNullable<MailConfig['emulator']>['capture']
): MailConfig['emulator'] {
  return env.FUNCTIONS_EMULATOR === 'true' ? { capture } : undefined;
}

export class EmailDeliveryError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.status = status;
  }
}

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function isEmailAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && EMAIL_PATTERN.test(value);
}

export async function sendEmail(
  config: MailConfig,
  to: string,
  subject: string,
  html: string,
  text: string,
  options: SendEmailOptions = {}
): Promise<{ messageId: string | null }> {
  if (config.emulator) {
    if (!isEmailAddress(to)) throw new EmailDeliveryError('Recipient email address is invalid.');
    const link = text.match(/https?:\/\/\S+/)?.[0] ?? '-';
    (config.emulator.log ?? console.log)(`[email:emulator] to=${to} subject=${JSON.stringify(subject)} link=${link}`);
    await config.emulator.capture?.({ to, subject, text });
    return { messageId: null };
  }
  if (!config.apiKey) throw new EmailDeliveryError('BREVO_API_KEY is not configured.');
  if (!isEmailAddress(config.fromEmail)) throw new EmailDeliveryError('SMARTAQUA_MAIL_FROM_EMAIL is not configured.');
  if (!isEmailAddress(to)) throw new EmailDeliveryError('Recipient email address is invalid.');

  const body: Record<string, unknown> = {
    sender: { name: config.fromName || 'SmartAqua Pro', email: config.fromEmail },
    to: [{ email: to }],
    subject,
    htmlContent: html,
    textContent: text,
  };
  if (options.replyTo && isEmailAddress(options.replyTo.email)) body.replyTo = options.replyTo;
  if (options.tags?.length) body.tags = options.tags;

  const response = await (config.fetchImpl ?? fetch)(BREVO_SEND_URL, {
    method: 'POST',
    headers: { 'api-key': config.apiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    // The response body can echo request details; only the status is surfaced.
    throw new EmailDeliveryError(`Brevo rejected the email (HTTP ${response.status}).`, response.status);
  }
  const result = (await response.json().catch(() => ({}))) as { messageId?: unknown };
  return { messageId: typeof result.messageId === 'string' ? result.messageId : null };
}
