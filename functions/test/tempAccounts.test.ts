// Task 1B on the emulators: create, change, expiry, resend, old password
// refused, role permissions. No email leaves the machine (stub sender).
import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getDatabase, type Database } from 'firebase-admin/database';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { emulatorTransport, sendEmail } from '../src/email/sendEmail.js';
import { passwordRuleError } from '../src/shared/passwordRules.js';
import {
  changeTempPassword, createUserAccount, disableExpiredTempAccounts, generateTempPassword, resendTempPassword,
  TEMP_PASSWORD_TTL_MS, type TempAccountDependencies, type TempPasswordCaller,
} from '../src/tempAccounts.js';
import { MutationError } from '../src/trustedMutations.js';
import type { OrgActor } from '../src/orgAccess.js';
import { clearCollections } from './testSeed.js';

const PROJECT_ID = 'demo-smartaqua-temp-accounts';
let app: App;
let auth: Auth;
let firestore: Firestore;
let database: Database;
let clock: number;
let failSend: boolean;
let sent: { to: string; text: string }[];

const deps = (): TempAccountDependencies => ({
  auth, firestore, database, claimCodePepper: '', now: () => clock,
  send: async (to, _subject, _html, text) => {
    if (failSend) throw new Error('provider down');
    sent.push({ to, text });
  },
});
const actor = (uid: string, platformAdmin = false): OrgActor => ({ uid, email: `${uid}@example.test`, emailVerified: true, platformAdmin });
const OWNER = actor('owner-a');
const OTHER_OWNER = actor('owner-b');
const ADMIN = actor('admin-p', true);
const lastPassword = () => sent.at(-1)!.text.match(/Temporary password: (\S+)/)![1];
const caller = (uid: string, ageMs = 0): TempPasswordCaller => ({ uid, mustChangePassword: true, authTimeMs: Math.floor((clock - ageMs) / 1000) * 1000 });
const rejects = (promise: Promise<unknown>, code: string, message?: RegExp) =>
  assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof MutationError, String(error));
    assert.equal(error.code, code);
    if (message) assert.match(error.message, message);
    return true;
  });

async function canSignIn(email: string, password: string) {
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  return response.ok;
}

const newCaretaker = (email = 'cara@example.test', aquariumIds = ['tank-a']) =>
  createUserAccount(deps(), OWNER, { fullName: 'Cara Taker', email, role: 'caretaker', orgId: 'org-a', aquariumIds });

before(() => {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Local emulators required.');
  app = initializeApp({ projectId: PROJECT_ID, databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${PROJECT_ID}-default-rtdb` }, 'temp-accounts');
  auth = getAuth(app);
  firestore = getFirestore(app);
  database = getDatabase(app);
});
beforeEach(async () => {
  clock = Date.now(); failSend = false; sent = [];
  await clearCollections(firestore, ['users', 'organizations', 'aquariums', 'audit_logs', 'audit_rate_limits', 'notifications', 'temp_credentials', 'email_deliveries', 'security_user_blocks']);
  await database.ref().set(null);
  const { users } = await auth.listUsers();
  if (users.length) await auth.deleteUsers(users.map((user) => user.uid));
  for (const [who, orgId, role] of [[OWNER, 'org-a', 'User'], [OTHER_OWNER, 'org-b', 'User'], [ADMIN, null, 'Admin']] as const) {
    await auth.createUser({ uid: who.uid, email: who.email!, emailVerified: true, password: 'SmartAqua-Test-123' });
    await firestore.doc(`users/${who.uid}`).set({ name: who.uid, email: who.email, role });
    if (!orgId) continue;
    await firestore.doc(`organizations/${orgId}`).set({ name: orgId, type: 'business', status: 'active', createdAt: clock });
    await firestore.doc(`organizations/${orgId}/members/${who.uid}`).set({ uid: who.uid, role: 'owner', joinedAt: clock });
    await firestore.doc(`aquariums/tank-${orgId.slice(4)}`).set({ name: 'Tank', orgId, ownerId: who.uid, caretakerIds: [] });
  }
});
after(async () => { await deleteApp(app); });

test('temporary passwords pass the shared rules and differ', () => {
  const passwords = new Set(Array.from({ length: 50 }, () => generateTempPassword()));
  assert.equal(passwords.size, 50);
  for (const password of passwords) assert.equal(passwordRuleError(password), null);
});

test('owner creates a caretaker: claim, profile, member, tanks, RTDB, email, audit, notifications', async () => {
  const result = await newCaretaker();
  assert.equal(result.emailSent, true);
  const user = await auth.getUser(result.uid);
  assert.equal(user.emailVerified, true);
  assert.equal(user.customClaims?.mustChangePassword, true);
  const profile = (await firestore.doc(`users/${result.uid}`).get()).data()!;
  assert.deepEqual([profile.role, profile.mustChangePassword, profile.createdBy, profile.tempPasswordExpiresAt], ['User', true, OWNER.uid, clock + TEMP_PASSWORD_TTL_MS]);
  const member = (await firestore.doc(`organizations/org-a/members/${result.uid}`).get()).data()!;
  assert.equal(member.role, 'caretaker');
  assert.equal(member.pendingPassword.createdBy, OWNER.uid);
  assert.deepEqual((await firestore.doc('aquariums/tank-a').get()).get('caretakerIds'), [result.uid]);
  assert.equal((await database.ref(`authorization/aquariums/tank-a/caretakerUids/${result.uid}`).get()).val(), true);
  assert.equal(sent[0].to, 'cara@example.test');
  assert.match(sent[0].text, /expires in 72 hours/);
  assert.match(sent[0].text, /change it on first login/);
  assert.match(sent[0].text, /\?view=login/);
  assert.equal(await canSignIn('cara@example.test', lastPassword()), true);
  const audit = await firestore.collection('audit_logs').where('action', '==', 'account.create').get();
  assert.equal(audit.docs[0].get('module'), 'accounts');
  const notified = (await firestore.collection('notifications').get()).docs.map((doc) => doc.get('recipientUid')).sort();
  assert.deepEqual(notified, [OWNER.uid, result.uid].sort());
  await rejects(newCaretaker(), 'already-exists', /already exists/);
});

test('role permissions', async () => {
  const base = { fullName: 'New Person', email: 'new@example.test' };
  await rejects(createUserAccount(deps(), OWNER, { ...base, role: 'owner', orgId: 'org-a' }), 'permission-denied');
  await rejects(createUserAccount(deps(), OWNER, { ...base, role: 'caretaker', orgId: 'org-b' }), 'permission-denied');
  await rejects(createUserAccount(deps(), OWNER, { ...base, role: 'caretaker', orgId: 'org-a', aquariumIds: ['tank-b'] }), 'permission-denied');
  await rejects(createUserAccount(deps(), actor('nobody'), { ...base, role: 'caretaker', orgId: 'org-a' }), 'permission-denied');
  await rejects(createUserAccount(deps(), ADMIN, { ...base, role: 'caretaker' }), 'invalid-argument');
  assert.equal((await auth.listUsers()).users.length, 3, 'nothing was created');

  const created = await createUserAccount(deps(), ADMIN, { ...base, role: 'owner', orgName: 'New Shop' });
  assert.equal(created.orgId, `org-${created.uid}`);
  assert.equal((await firestore.doc(`organizations/${created.orgId}`).get()).get('name'), 'New Shop');
  assert.equal((await firestore.doc(`organizations/${created.orgId}/members/${created.uid}`).get()).get('role'), 'owner');

  const coOwner = await createUserAccount(deps(), ADMIN, { ...base, email: 'co@example.test', role: 'owner', orgId: 'org-a' });
  assert.equal((await database.ref(`authorization/aquariums/tank-a/coOwnerUids/${coOwner.uid}`).get()).val(), true);
});

test('change: recent sign-in, rules, differs from temp; then claim and fields are cleared', async () => {
  const { uid } = await newCaretaker();
  const temp = lastPassword();
  await rejects(changeTempPassword(deps(), { ...caller(uid), mustChangePassword: false }, { newPassword: 'Another-pass-1' }), 'failed-precondition');
  await rejects(changeTempPassword(deps(), caller(uid, 11 * 60_000), { newPassword: 'Another-pass-1' }), 'failed-precondition', /sign in again/);
  await rejects(changeTempPassword(deps(), caller(uid), { newPassword: 'short1' }), 'invalid-argument');
  await rejects(changeTempPassword(deps(), caller(uid), { newPassword: temp }), 'invalid-argument', /different/);
  assert.deepEqual(await changeTempPassword(deps(), caller(uid), { newPassword: 'Another-pass-1' }), { changed: true });
  assert.equal(await canSignIn('cara@example.test', temp), false);
  assert.equal(await canSignIn('cara@example.test', 'Another-pass-1'), true);
  assert.equal((await auth.getUser(uid)).customClaims?.mustChangePassword, undefined);
  const profile = (await firestore.doc(`users/${uid}`).get()).data()!;
  assert.equal('mustChangePassword' in profile || 'tempPasswordExpiresAt' in profile, false);
  assert.equal((await firestore.doc(`organizations/org-a/members/${uid}`).get()).get('pendingPassword'), undefined);
  assert.equal((await firestore.doc(`temp_credentials/${uid}`).get()).exists, false);
  assert.equal((await firestore.collection('audit_logs').where('action', '==', 'account.password_changed').get()).size, 1);
  assert.equal((await firestore.collection('notifications').where('type', '==', 'security').get()).size, 1);
  await rejects(resendTempPassword(deps(), OWNER, { uid }), 'failed-precondition');
});

test('expiry: change refused after 72h, the daily job disables, resend re-enables and replaces', async () => {
  const { uid } = await newCaretaker();
  const first = lastPassword();
  assert.equal((await disableExpiredTempAccounts(deps())).disabled, 0);
  clock += TEMP_PASSWORD_TTL_MS + 1000;
  await rejects(changeTempPassword(deps(), caller(uid), { newPassword: 'Another-pass-1' }), 'failed-precondition', /resend/);
  assert.equal((await disableExpiredTempAccounts(deps())).disabled, 1);
  assert.equal((await auth.getUser(uid)).disabled, true);
  assert.equal((await disableExpiredTempAccounts(deps())).disabled, 0);

  const resent = await resendTempPassword(deps(), OWNER, { uid });
  assert.equal(resent.expiresAt, clock + TEMP_PASSWORD_TTL_MS);
  assert.equal((await auth.getUser(uid)).disabled, false);
  assert.equal(await canSignIn('cara@example.test', first), false);
  assert.equal(await canSignIn('cara@example.test', lastPassword()), true);
  // A session opened before the resend cannot set the password.
  await rejects(changeTempPassword(deps(), caller(uid, 5000), { newPassword: 'Another-pass-1' }), 'failed-precondition');
  clock += 1000;
  await changeTempPassword(deps(), caller(uid), { newPassword: 'Another-pass-1' });
});

test('resend: only the creator or a platform admin; revoked accounts stay closed', async () => {
  const { uid } = await newCaretaker();
  await rejects(resendTempPassword(deps(), OTHER_OWNER, { uid }), 'permission-denied');
  await rejects(resendTempPassword(deps(), actor(uid), { uid }), 'permission-denied');
  await resendTempPassword(deps(), ADMIN, { uid });
  await firestore.doc(`security_user_blocks/${uid}`).set({ at: clock });
  await rejects(resendTempPassword(deps(), ADMIN, { uid }), 'failed-precondition');
});

test('a failed email still creates the account and reports it', async () => {
  failSend = true;
  const result = await newCaretaker();
  assert.equal(result.emailSent, false);
  assert.equal((await auth.getUser(result.uid)).disabled, false);
});

test('emulator email transport logs to/subject/link and never calls Brevo', async () => {
  const lines: string[] = [];
  await sendEmail(
    { apiKey: '', fromName: 'x', fromEmail: '', emulator: { log: (line) => lines.push(line) }, fetchImpl: () => assert.fail('Brevo was called') },
    'a@example.test', 'Hi', '<p>secret</p>', 'Temporary password: secret\nSign in: http://localhost/?view=login'
  );
  assert.deepEqual(lines, ['[email:emulator] to=a@example.test subject="Hi" link=http://localhost/?view=login']);
});

test('email text is captured only inside the Functions emulator', () => {
  const capture = async () => undefined;
  for (const env of [{}, { FUNCTIONS_EMULATOR: 'false' }, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }]) {
    assert.equal(emulatorTransport(env, capture), undefined);
  }
  assert.equal(emulatorTransport({ FUNCTIONS_EMULATOR: 'true' }, capture)?.capture, capture);
});
