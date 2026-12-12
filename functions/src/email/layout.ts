// One branded, table-based email layout with inline CSS, reused by every
// SmartAqua Pro email (verification, password reset, and later temp passwords
// and notifications). Every piece of caller text is HTML-escaped here.

export const APP_BASE_URL = 'https://smartaqua-pro.vercel.app';
export const BRAND = {
  name: 'SmartAqua Pro',
  tagline: 'IoT-Based Aquarium Management System',
  // Existing public asset (public/icons/icon-192.png), served by the web app.
  logoUrl: `${APP_BASE_URL}/icons/icon-192.png`,
  // From src/app/globals.css and the app's theme color.
  primary: '#0369a1',
  primaryDark: '#082f49',
  accent: '#3ea6e6',
  text: '#1c1c21',
  muted: '#3f3f46',
  surface: '#ffffff',
  background: '#f0f9fe',
  border: '#dcf1fd',
} as const;

export type EmailLayoutInput = {
  preheader?: string;
  heading: string;
  paragraphs: string[];
  button?: { label: string; url: string };
  expiryNote?: string;
  footerNote?: string;
};

export type RenderedEmail = { html: string; text: string };

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";

export function renderEmail(input: EmailLayoutInput): RenderedEmail {
  const year = new Date().getUTCFullYear();
  const footer = input.footerNote ?? 'You received this email because of activity on your SmartAqua Pro account.';
  const paragraphs = input.paragraphs
    .map((p) => `<p style="margin:0 0 16px;${font}font-size:15px;line-height:24px;color:${BRAND.muted};">${escapeHtml(p)}</p>`)
    .join('');
  const button = input.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr>
<td align="center" bgcolor="${BRAND.primary}" style="border-radius:8px;">
<a href="${escapeHtml(input.button.url)}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 28px;${font}font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(input.button.label)}</a>
</td></tr></table>
<p style="margin:0 0 8px;${font}font-size:13px;line-height:20px;color:${BRAND.muted};">If the button does not work, copy and paste this link into your browser:</p>
<p style="margin:0 0 20px;${font}font-size:13px;line-height:20px;word-break:break-all;"><a href="${escapeHtml(input.button.url)}" target="_blank" rel="noopener" style="color:${BRAND.primary};text-decoration:underline;">${escapeHtml(input.button.url)}</a></p>`
    : '';
  const expiry = input.expiryNote
    ? `<p style="margin:0 0 4px;padding:12px 16px;background:${BRAND.background};border-left:4px solid ${BRAND.accent};border-radius:4px;${font}font-size:13px;line-height:20px;color:${BRAND.text};">${escapeHtml(input.expiryNote)}</p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>${escapeHtml(input.heading)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.background};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(input.preheader ?? input.heading)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.background};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:${BRAND.surface};border:1px solid ${BRAND.border};border-radius:12px;overflow:hidden;">
<tr><td style="background:${BRAND.primaryDark};padding:20px 24px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding-right:12px;"><img src="${BRAND.logoUrl}" width="40" height="40" alt="${BRAND.name} logo" style="display:block;border:0;border-radius:8px;"></td>
<td><p style="margin:0;${font}font-size:18px;font-weight:700;line-height:22px;color:#ffffff;">${BRAND.name}</p>
<p style="margin:0;${font}font-size:12px;line-height:18px;color:#b9e2fa;">${BRAND.tagline}</p></td>
</tr></table></td></tr>
<tr><td style="padding:32px 24px 24px;">
<h1 style="margin:0 0 16px;${font}font-size:22px;line-height:30px;font-weight:700;color:${BRAND.text};">${escapeHtml(input.heading)}</h1>
${paragraphs}${button}${expiry}
</td></tr>
<tr><td style="padding:16px 24px 24px;border-top:1px solid ${BRAND.border};">
<p style="margin:0 0 6px;${font}font-size:12px;line-height:18px;color:${BRAND.muted};">${escapeHtml(footer)}</p>
<p style="margin:0;${font}font-size:12px;line-height:18px;color:${BRAND.muted};">&copy; ${year} ${BRAND.name} &middot; <a href="${APP_BASE_URL}" style="color:${BRAND.primary};text-decoration:none;">smartaqua-pro.vercel.app</a></p>
</td></tr>
</table></td></tr></table>
</body></html>`;

  const text = [
    `${BRAND.name}`,
    '',
    input.heading,
    '',
    ...input.paragraphs.flatMap((p) => [p, '']),
    ...(input.button ? [`${input.button.label}: ${input.button.url}`, ''] : []),
    ...(input.expiryNote ? [input.expiryNote, ''] : []),
    '--',
    footer,
    `${BRAND.name} · ${APP_BASE_URL}`,
  ].join('\n');

  return { html, text };
}
