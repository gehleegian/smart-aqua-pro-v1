// Emulator-only tests for branded auth emails. Brevo is never called: the
// sender is a stub, and sendEmail is exercised against a fake fetch.
import assert from 'node:assert/strict';
import test, { before, beforeEach, after } from 'node:test';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  ACTION_LINK_TTL_MS,
  buildActionUrl,
  checkActionLinkCore,
  markActionLinkUsedCore,
  PASSWORD_RESET_GENERIC_RESULT,
  RATE_LIMIT,
  requestPasswordResetCore,
  sendVerificationEmailCore,
} from '../src/email/authEmails.js';
import { BREVO_SEND_URL, sendEmail } from '../src/email/sendEmail.js';
import { renderEmail } from '../src/email/layout.js';
import { MIN_PASSWORD_LENGTH, passwordRuleError } from '../src/shared/passwordRules.js';
import { clearCollections } from './testSeed.js';

let app: App;
let auth: Auth;
let firestore: Firestore;
let sent: { to: string; subject: string; html: string; text: string }[];
let clock: number;
let failSend: boolean;

const deps = () => ({
  auth,
  firestore,
  now: () => clock,
  send: async (to: string, subject: string, html: string, text: string) => {
    if (failSend) throw new Error('provider down');
    sent.push({ to, subject, html, text });
  },
});

before(() => {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Local Auth and Firestore emulators required.');
  app = initializeApp({ projectId: 'demo-smartaqua-auth-emails' }, 'auth-email-tests');
  auth = getAuth(app);
  firestore = getFirestore(app);
});
beforeEach(async () => {
  sent = []; clock = 1_000_000_000; failSend = false;
  await clearCollections(firestore, ['email_rate_limits', 'audit_logs', 'email_deliveries']);
  const { users } = await auth.listUsers();
  if (users.length) await auth.deleteUsers(users.map((u) => u.uid));
  await auth.createUser({ uid: 'u1', email: 'owner@example.test', password: 'secret123', emailVerified: false });
});
after(async () => { await deleteApp(app); });

const linkOf = (text: string) => text.match(/https?:\/\/\S+\/auth\/action\?\S+/)?.[0] ?? '';

test('buildActionUrl keeps only mode, oobCode and t, and rejects the wrong mode', () => {
  const firebaseLink = 'https://x.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=ABC&apiKey=KEY&lang=en';
  assert.equal(buildActionUrl(firebaseLink, 'resetPassword', 'D1'), 'https://smartaqua-pro.vercel.app/auth/action?mode=resetPassword&oobCode=ABC&t=D1');
  assert.throws(() => buildActionUrl(firebaseLink, 'verifyEmail', 'D1'));
});

test('sendVerificationEmail sends a branded link, audits, and rate limits', async () => {
  const result = await sendVerificationEmailCore(deps(), { uid: 'u1', email: 'owner@example.test', emailVerified: false });
  assert.equal(result.status, 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'owner@example.test');
  const link = new URL(linkOf(sent[0].text));
  assert.equal(link.origin + link.pathname, 'https://smartaqua-pro.vercel.app/auth/action');
  assert.equal(link.searchParams.get('mode'), 'verifyEmail');
  assert.ok(link.searchParams.get('oobCode'));
  assert.equal(link.searchParams.get('apiKey'), null);
  assert.match(sent[0].html, /Verify email/);
  assert.match(sent[0].html, /icons\/icon-192\.png/);
  assert.match(sent[0].text, /expires in 24 hours/);
  const audits = await firestore.collection('audit_logs').get();
  assert.equal(audits.size, 1);
  assert.equal(audits.docs[0].get('action'), 'auth.verification_email.sent');
  assert.equal(audits.docs[0].get('actor'), 'u1');

  await assert.rejects(sendVerificationEmailCore(deps(), { uid: 'u1', email: 'owner@example.test', emailVerified: false }), /recently/);
  clock += RATE_LIMIT.minIntervalMs;
  assert.equal((await sendVerificationEmailCore(deps(), { uid: 'u1', email: 'owner@example.test', emailVerified: false })).status, 'sent');
});

test('sendVerificationEmail is a no-op for verified users and reports send failures', async () => {
  await auth.updateUser('u1', { emailVerified: true });
  assert.equal((await sendVerificationEmailCore(deps(), { uid: 'u1', email: null, emailVerified: false })).status, 'already-verified');
  assert.equal(sent.length, 0);
  await auth.updateUser('u1', { emailVerified: false });
  failSend = true;
  await assert.rejects(sendVerificationEmailCore(deps(), { uid: 'u1', email: null, emailVerified: false }), /could not be sent/);
  assert.equal((await firestore.collection('audit_logs').get()).size, 0);
});

test('requestPasswordReset returns the same generic result for known, unknown and limited emails', async () => {
  const known = await requestPasswordResetCore(deps(), { email: ' Owner@Example.test ' });
  assert.deepEqual(known, PASSWORD_RESET_GENERIC_RESULT);
  assert.equal(sent.length, 1);
  const link = new URL(linkOf(sent[0].text));
  assert.equal(link.searchParams.get('mode'), 'resetPassword');
  assert.ok(link.searchParams.get('oobCode'));
  assert.match(sent[0].text, /expires in 1 hour/);
  const audits = await firestore.collection('audit_logs').get();
  assert.equal(audits.size, 1);
  assert.equal(audits.docs[0].get('action'), 'auth.password_reset.requested');
  assert.equal(audits.docs[0].get('target'), 'u1');

  assert.deepEqual(await requestPasswordResetCore(deps(), { email: 'owner@example.test' }), PASSWORD_RESET_GENERIC_RESULT);
  assert.equal(sent.length, 1, 'rate limited within the short window');

  assert.deepEqual(await requestPasswordResetCore(deps(), { email: 'nobody@example.test' }), PASSWORD_RESET_GENERIC_RESULT);
  assert.equal(sent.length, 1);

  clock += RATE_LIMIT.minIntervalMs;
  failSend = true;
  const errors: unknown[] = [];
  assert.deepEqual(await requestPasswordResetCore(deps(), { email: 'owner@example.test' }, (e) => errors.push(e)), PASSWORD_RESET_GENERIC_RESULT);
  assert.equal(errors.length, 1);
  await assert.rejects(requestPasswordResetCore(deps(), { email: 'not-an-email' }), /valid email/);
});

test('rate limit caps requests per window', async () => {
  for (let i = 0; i < RATE_LIMIT.maxPerWindow + 2; i += 1) {
    await requestPasswordResetCore(deps(), { email: 'owner@example.test' });
    clock += RATE_LIMIT.minIntervalMs;
  }
  assert.equal(sent.length, RATE_LIMIT.maxPerWindow);
  clock += RATE_LIMIT.windowMs;
  await requestPasswordResetCore(deps(), { email: 'owner@example.test' });
  assert.equal(sent.length, RATE_LIMIT.maxPerWindow + 1);
});

test('sendEmail posts to Brevo with the api-key header and never leaks the key in errors', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const config = {
    apiKey: 'TEST-KEY', fromName: 'SmartAqua Pro', fromEmail: 'noreply@example.test',
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messageId: 'm1' }), { status: 201 });
    }) as unknown as typeof fetch,
  };
  assert.deepEqual(await sendEmail(config, 'a@example.test', 'S', '<p>h</p>', 't', { replyTo: { email: 'r@example.test' } }), { messageId: 'm1' });
  assert.equal(calls[0].url, BREVO_SEND_URL);
  assert.equal((calls[0].init.headers as Record<string, string>)['api-key'], 'TEST-KEY');
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.sender, { name: 'SmartAqua Pro', email: 'noreply@example.test' });
  assert.deepEqual(body.to, [{ email: 'a@example.test' }]);
  assert.equal(body.textContent, 't');
  assert.deepEqual(body.replyTo, { email: 'r@example.test' });

  const failing = { ...config, fetchImpl: (async () => new Response('bad TEST-KEY', { status: 401 })) as unknown as typeof fetch };
  await assert.rejects(sendEmail(failing, 'a@example.test', 'S', 'h', 't'), (error: Error) => /HTTP 401/.test(error.message) && !error.message.includes('TEST-KEY'));
  await assert.rejects(sendEmail({ ...config, fromEmail: '' }, 'a@example.test', 'S', 'h', 't'), /SMARTAQUA_MAIL_FROM_EMAIL/);
});

test('layout escapes caller text', () => {
  const { html, text } = renderEmail({ heading: '<b>x</b>', paragraphs: ['a & "b"'], button: { label: 'Go', url: 'https://e.test/?a=1&b=2' } });
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(html, /a &amp; &quot;b&quot;/);
  assert.match(html, /a=1&amp;b=2/);
  assert.match(text, /Go: https:\/\/e\.test\/\?a=1&b=2/);
});

const linkParams = (text: string) => {
  const url = new URL(linkOf(text));
  return { t: url.searchParams.get('t') ?? '', oobCode: url.searchParams.get('oobCode') ?? '' };
};

test('each email records a server-only delivery with its own expiry', async () => {
  await requestPasswordResetCore(deps(), { email: 'owner@example.test' });
  const { t, oobCode } = linkParams(sent[0].text);
  const record = (await firestore.doc(`email_deliveries/${t}`).get()).data() ?? {};
  assert.equal(record.mode, 'resetPassword');
  assert.equal(record.uid, 'u1');
  assert.equal(record.email, 'owner@example.test');
  assert.equal(record.expiresAt, clock + ACTION_LINK_TTL_MS.resetPassword);
  assert.equal(record.usedAt, null);
  assert.notEqual(record.oobCodeHash, oobCode);
  assert.equal(ACTION_LINK_TTL_MS.resetPassword, 60 * 60_000);
  assert.equal(ACTION_LINK_TTL_MS.verifyEmail, 24 * 60 * 60_000);
});

test('checkActionLink: valid, then used after markActionLinkUsed', async () => {
  await sendVerificationEmailCore(deps(), { uid: 'u1', email: null, emailVerified: false });
  const link = linkParams(sent[0].text);
  assert.deepEqual(await checkActionLinkCore(deps(), link), { status: 'valid', mode: 'verifyEmail' });
  assert.deepEqual(await markActionLinkUsedCore(deps(), link), { status: 'marked' });
  assert.deepEqual(await checkActionLinkCore(deps(), link), { status: 'used' });
  assert.deepEqual(await markActionLinkUsedCore(deps(), link), { status: 'used' });
});

test('checkActionLink: expired at our own limit (reset 1 h, verify 24 h)', async () => {
  await requestPasswordResetCore(deps(), { email: 'owner@example.test' });
  const reset = linkParams(sent[0].text);
  clock += ACTION_LINK_TTL_MS.resetPassword - 1;
  assert.equal((await checkActionLinkCore(deps(), reset)).status, 'valid');
  clock += 1;
  assert.equal((await checkActionLinkCore(deps(), reset)).status, 'expired');

  await sendVerificationEmailCore(deps(), { uid: 'u1', email: null, emailVerified: false });
  const verify = linkParams(sent[1].text);
  clock += ACTION_LINK_TTL_MS.resetPassword;
  assert.equal((await checkActionLinkCore(deps(), verify)).status, 'valid', 'verify links outlive 1 hour');
  clock += ACTION_LINK_TTL_MS.verifyEmail;
  assert.equal((await checkActionLinkCore(deps(), verify)).status, 'expired');
});

test('checkActionLink: missing, unknown or mismatched t/oobCode is invalid', async () => {
  await requestPasswordResetCore(deps(), { email: 'owner@example.test' });
  const link = linkParams(sent[0].text);
  for (const data of [{}, { oobCode: link.oobCode }, { t: link.t }, { t: 'doesNotExist123', oobCode: link.oobCode },
    { t: link.t, oobCode: `${link.oobCode}x` }, { t: '../x', oobCode: link.oobCode }, { t: 5, oobCode: link.oobCode }]) {
    assert.deepEqual(await checkActionLinkCore(deps(), data), { status: 'invalid' });
    assert.deepEqual(await markActionLinkUsedCore(deps(), data), { status: 'invalid' });
  }
  assert.equal((await checkActionLinkCore(deps(), link)).status, 'valid', 'a bad guess does not burn the link');
});

test('server copy of the password rules', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  assert.notEqual(passwordRuleError('abcdefgh'), null);
  assert.notEqual(passwordRuleError('1234567a'.slice(0, 7)), null);
  assert.equal(passwordRuleError('abcdefg1'), null);
});
