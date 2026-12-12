// Task 1C on the emulators: notify() + the inbox, recordAuthEvent, and the
// audit -> notification fan-out (team, commands, settings, alerts).
// Run: npm run test:notifications-functions
import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getDatabase, type Database } from 'firebase-admin/database';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { syncUserAuthorization } from '../src/authorizationSync.js';
import { acceptInvite, claimDevice, createInvite, hashClaimCode, removeMember, setMemberRole, type OrgActor, type OrgDependencies } from '../src/orgAccess.js';
import { commandLogId, markUnansweredCommands, recordAck, recordCommand } from '../src/commandLog.js';
import { notify, notifyAlert, notificationId, tokenIdFor, type NotificationSender, type PushMessage } from '../src/notifications.js';
import { recordAuthEventCore, AuthEventError } from '../src/authEvents.js';
import { recordAquariumSettingsChange } from '../src/aquariumChanges.js';
import { hashOobCode } from '../src/email/authEmails.js';
import { clearRuleConfigCache } from '../src/ruleEngine.js';
import { ingestTelemetry } from '../src/telemetryIngest.js';
import { readApprovedTestSeed } from './testSeed.js';

const PROJECT_ID = 'demo-smartaqua-notifications-fn';
const PEPPER = 'emulator-test-pepper';
let app: App;
let auth: Auth;
let firestore: Firestore;
let database: Database;
let deps: OrgDependencies;
let sender: FakeSender;
let clockMs = Date.UTC(2026, 11, 1, 2, 0, 0);

const actor = (uid: string, platformAdmin = false): OrgActor => ({ uid, email: `${uid}@example.test`, emailVerified: true, platformAdmin });
const OWNER_A = actor('owner-a');
const CARE_X = actor('care-x');
const CARE_Y = actor('care-y');
const OWNER_B = actor('owner-b');

let orgId = '';
let tank1 = '';
let tank2 = '';

class FakeSender implements NotificationSender {
  sent: PushMessage[] = [];
  async send(messages: PushMessage[]) {
    this.sent.push(...messages);
    return messages.map(() => ({ ok: true as const }));
  }
}

async function seedUser(user: OrgActor) {
  await auth.createUser({ uid: user.uid, email: user.email ?? undefined, emailVerified: true, password: 'SmartAqua-Test-123!' });
  await firestore.doc(`users/${user.uid}`).set({ name: `Name ${user.uid}`, full_name: user.uid, email: user.email, role: 'User' });
  await syncUserAuthorization({ firestore, database }, user.uid, { cascadeAquariums: false });
}

async function inboxOf(uid: string) {
  const snapshot = await firestore.collection('notifications').where('recipientUid', '==', uid).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Record<string, unknown> & { id: string });
}

async function auditsWith(action: string) {
  return (await firestore.collection('audit_logs').where('action', '==', action).get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Record<string, unknown> & { id: string });
}

before(async () => {
  app = initializeApp({ projectId: PROJECT_ID, databaseURL: `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${PROJECT_ID}-default-rtdb` }, 'notifications-test');
  auth = getAuth(app);
  firestore = getFirestore(app);
  database = getDatabase(app);
});

after(async () => {
  await deleteApp(app);
});

beforeEach(async () => {
  clockMs = Date.UTC(2026, 11, 1, 2, 0, 0);
  sender = new FakeSender();
  deps = { firestore, database, auth, claimCodePepper: PEPPER, now: () => clockMs, sender };
  clearRuleConfigCache();
  for (const document of await firestore.listCollections()) await firestore.recursiveDelete(document);
  await database.ref().set(null);
  const users = await auth.listUsers(1000);
  if (users.users.length) await auth.deleteUsers(users.users.map((user) => user.uid));
  for (const user of [OWNER_A, CARE_X, CARE_Y, OWNER_B]) await seedUser(user);
  const seed = readApprovedTestSeed();
  const batch = firestore.batch();
  for (const [id, data] of Object.entries(seed.species)) batch.set(firestore.doc(`species/${id}`), data as Record<string, unknown>);
  for (const [id, data] of Object.entries(seed.rules)) batch.set(firestore.doc(`rules/${id}`), data as Record<string, unknown>);
  await batch.commit();
  for (const [id, code] of [['SAQ-AAAA-1111', 'ABCD2345'], ['SAQ-BBBB-2222', 'EFGH6789']]) {
    await firestore.doc(`device_registry/${id}`).set({
      claimCodeHash: hashClaimCode(PEPPER, id, code), status: 'unclaimed', deviceUid: `esp32-${id}`,
      orgId: null, aquariumId: null, claimedBy: null, claimedAt: null, createdAt: clockMs,
    });
  }
  const first = await claimDevice(deps, OWNER_A, { deviceId: 'SAQ-AAAA-1111', claimCode: 'ABCD2345', aquariumName: 'Tank 1', orgName: 'Shop' });
  orgId = first.orgId;
  tank1 = first.aquariumId;
  tank2 = (await claimDevice(deps, OWNER_A, { deviceId: 'SAQ-BBBB-2222', claimCode: 'EFGH6789', aquariumName: 'Tank 2' })).aquariumId;
  for (const [caretaker, tanks] of [[CARE_X, [tank1]], [CARE_Y, [tank2]]] as const) {
    const invite = await createInvite(deps, OWNER_A, { orgId, email: caretaker.email, aquariumIds: [...tanks] });
    await acceptInvite(deps, caretaker, { token: invite.token });
  }
  for (const id of [tank1, tank2]) {
    await firestore.doc(`aquariums/${id}`).update({
      species: ['Goldfish'], workingWaterVolumeLiters: 55, fishCount: 2, fishWeightsG: [40, 55], hasFiltrationSystem: true, status: 'active',
      createdAt: new Date(clockMs - 20 * 86_400_000).toISOString(),
    });
  }
  await firestore.doc(`users/${OWNER_A.uid}/fcmTokens/${tokenIdFor('tok-owner-a')}`).set({ token: 'tok-owner-a', platform: 'web', userAgent: 't', createdAt: 1, lastSeenAt: 1 });
  sender.sent = [];
});

// ---------------------------------------------------------------- notify()

test('NOTIFY-1C-01 notify writes one inbox doc per recipient with the contract fields, pushes it, and is idempotent', async () => {
  const payload = {
    orgId, type: 'activity' as const, title: 'Hello', body: 'World', severity: 'info' as const,
    link: { page: 'aquariums', aquariumId: tank1 }, sourceAuditId: 'audit-1', dedupeKey: 'test:1',
  };
  const result = await notify({ firestore, sender, now: () => clockMs }, [OWNER_A.uid, CARE_X.uid, OWNER_A.uid], payload);
  assert.deepEqual(result.created.sort(), [CARE_X.uid, OWNER_A.uid].sort());
  const doc = (await firestore.doc(`notifications/${notificationId('test:1', OWNER_A.uid)}`).get()).data()!;
  assert.deepEqual(doc, {
    recipientUid: OWNER_A.uid, orgId, type: 'activity', title: 'Hello', body: 'World', severity: 'info',
    link: { page: 'aquariums', aquariumId: tank1 }, sourceAlertId: null, sourceAuditId: 'audit-1', read: false, readAt: null, createdAt: clockMs,
  });
  assert.equal(sender.sent.length, 1, 'only owner-a has a token');
  assert.equal(sender.sent[0].data.notificationId, notificationId('test:1', OWNER_A.uid));
  assert.equal(sender.sent[0].data.page, 'aquariums');

  const retry = await notify({ firestore, sender, now: () => clockMs }, [OWNER_A.uid], payload);
  assert.deepEqual(retry.created, [], 'a retried call creates nothing');
  assert.equal(sender.sent.length, 1, 'and pushes nothing');
});

test('NOTIFY-1C-02 notify respects notificationPrefs (muted tank, device toggle) and works without a sender', async () => {
  await firestore.doc(`users/${OWNER_A.uid}/notificationPrefs/default`).set({ minSeverity: 'warning', mutedAquariumIds: [tank1], deviceAlerts: true, cleaningReminders: true, updatedAt: 1 });
  await firestore.doc(`users/${CARE_X.uid}/notificationPrefs/default`).set({ minSeverity: 'warning', mutedAquariumIds: [], deviceAlerts: false, cleaningReminders: true, updatedAt: 1 });
  const result = await notify({ firestore, sender: null }, [OWNER_A.uid, CARE_X.uid], {
    orgId, type: 'device', title: 'Offline', body: 'x', severity: 'critical', link: { page: 'alerts', aquariumId: tank1 },
    dedupeKey: 'test:2', prefs: { aquariumId: tank1, kind: { kind: 'alert', severity: 'critical', parameter: 'device' } },
  });
  assert.deepEqual(result.skippedByPrefs.sort(), [CARE_X.uid, OWNER_A.uid].sort());
  assert.equal((await inboxOf(OWNER_A.uid)).filter((item) => item.title === 'Offline').length, 0);
  const security = await notify({ firestore }, [OWNER_A.uid], {
    orgId: null, type: 'security', title: 'Password reset', body: 'x', severity: 'warning', link: { page: 'settings' }, dedupeKey: 'test:3',
  });
  assert.deepEqual(security.created, [OWNER_A.uid], 'security notices ignore prefs; no sender = inbox only');
});

test('NOTIFY-1C-03 an alert fans out to the inbox of the same recipients as push (owners + assigned caretaker)', async () => {
  const result = await ingestTelemetry({ firestore, now: () => clockMs }, tank1, {
    temperatureC: 28, temperatureReadingValid: true, waterLevelPercent: 85, waterPresent: true, ph: 7.0, phReadingValid: true,
    tdsPpm: 250, tdsReadingValid: true, turbidity: 2, turbidityReadingValid: true, filterState: 'Active',
    equipmentStatus: 'Normal', powerStatus: 'Online', online: true, updatedAt: clockMs,
  });
  assert.ok(result.ingested);
  const alert = (await firestore.collection('alert_records').where('aquarium_id', '==', tank1).get()).docs[0];
  await notifyAlert({ firestore, sender, now: () => clockMs }, alert.id);
  for (const uid of [OWNER_A.uid, CARE_X.uid]) {
    const items = (await inboxOf(uid)).filter((item) => item.sourceAlertId === alert.id);
    assert.equal(items.length, 1, uid);
    assert.equal(items[0].type, 'alert');
    assert.deepEqual(items[0].link, { page: 'alerts', aquariumId: tank1 });
  }
  assert.equal((await inboxOf(CARE_Y.uid)).filter((item) => item.sourceAlertId === alert.id).length, 0, 'not the tank-2 caretaker');
  assert.equal((await inboxOf(OWNER_B.uid)).length, 0, 'not another org');
});

// ------------------------------------------------------- audit -> notifications

test('FANOUT-01 claims and team changes write the new audit fields and notify the user + owners with sourceAuditId', async () => {
  const claim = (await auditsWith('device.claim')).find((entry) => String(entry.target).endsWith('SAQ-AAAA-1111'))!;
  assert.equal(claim.module, 'device');
  assert.equal(claim.actorUid, OWNER_A.uid);
  assert.equal(claim.actor, OWNER_A.uid, 'old field kept');
  assert.equal(claim.actorRole, 'owner');
  assert.equal(claim.status, 'success');
  assert.match(String(claim.description), /Claimed device SAQ-AAAA-1111/);

  const accepted = (await auditsWith('invite.accept')).find((entry) => entry.actorUid === CARE_X.uid)!;
  assert.ok((await inboxOf(CARE_X.uid)).some((item) => item.type === 'team' && item.sourceAuditId === accepted.id));
  assert.ok((await inboxOf(OWNER_A.uid)).some((item) => item.type === 'team' && item.sourceAuditId === accepted.id));

  await setMemberRole(deps, OWNER_A, { orgId, uid: CARE_X.uid, role: 'owner' });
  const [promote] = await auditsWith('member.promote');
  assert.match(String(promote.description), /from caretaker to owner/);
  assert.ok((await inboxOf(CARE_X.uid)).some((item) => item.title === 'Role changed' && item.sourceAuditId === promote.id));

  await removeMember(deps, OWNER_A, { orgId, uid: CARE_Y.uid });
  const [removed] = await auditsWith('member.remove');
  assert.ok((await inboxOf(CARE_Y.uid)).some((item) => item.title === 'Member removed' && item.sourceAuditId === removed.id), 'the removed user hears about it');
  assert.ok((await inboxOf(OWNER_A.uid)).some((item) => item.sourceAuditId === removed.id));
});

test('FANOUT-02 a failed claim is logged with status failed', async () => {
  await assert.rejects(claimDevice(deps, OWNER_B, { deviceId: 'SAQ-ZZZZ-9999', claimCode: 'ABCD2345', aquariumName: 'X' }));
  const failed = (await auditsWith('device.claim')).filter((entry) => entry.status === 'failed');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].actorUid, OWNER_B.uid);
});

test('FANOUT-03 commands: sent/acked logged; failed and unacknowledged commands notify the requester', async () => {
  const fs = { firestore, sender, now: () => clockMs };
  const command = (commandId: string) => ({ aquariumId: tank1, commandId, type: 'feed_now', requestedAt: clockMs, requestedBy: CARE_X.uid });
  await recordCommand(fs, tank1, command('c-ok'));
  await recordCommand(fs, tank1, command('c-ok'));
  await recordAck(fs, tank1, { commandId: 'c-ok', status: 'done', executedAt: clockMs });
  assert.equal((await auditsWith('command.sent')).length, 1, 'a retried command write is logged once');
  assert.equal((await auditsWith('command.acked')).length, 1);

  await recordCommand(fs, tank1, command('c-bad'));
  await recordAck(fs, tank1, { commandId: 'c-bad', status: 'failed', error: 'jammed', executedAt: clockMs });
  const [failed] = await auditsWith('command.failed');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.target, `command_logs/${commandLogId(tank1, 'c-bad')}`);
  const failedNotice = (await inboxOf(CARE_X.uid)).find((item) => item.sourceAuditId === failed.id)!;
  assert.equal(failedNotice.type, 'device');
  assert.equal(failedNotice.title, 'Command failed');

  await recordCommand(fs, tank1, command('c-silent'));
  clockMs += 60_000;
  await markUnansweredCommands(fs);
  const [silent] = await auditsWith('command.no_response');
  assert.ok((await inboxOf(CARE_X.uid)).some((item) => item.title === 'Command not acknowledged' && item.sourceAuditId === silent.id));
  assert.equal((await inboxOf(OWNER_A.uid)).filter((item) => String(item.title).startsWith('Command')).length, 0, 'only the requester');
});

test('FANOUT-04 a threshold change is logged (actor = updatedBy) and notifies owners + that tank\'s caretakers only', async () => {
  const ref = firestore.doc(`aquariums/${tank1}`);
  const before = (await ref.get()).data()!;
  const after = { ...before, maxTemp: 26, updatedBy: OWNER_A.uid };
  const result = await recordAquariumSettingsChange({ firestore, sender, now: () => clockMs }, tank1, before, after, 'evt-1');
  assert.ok(result.logged);
  const [entry] = await auditsWith('aquarium.thresholds.update');
  assert.equal(entry.actorUid, OWNER_A.uid);
  assert.equal(entry.module, 'aquarium');
  assert.deepEqual((entry.details as { thresholds: unknown }).thresholds, { maxTemp: { from: before.maxTemp ?? null, to: 26 } });
  assert.ok((await inboxOf(CARE_X.uid)).some((item) => item.sourceAuditId === entry.id));
  assert.ok((await inboxOf(OWNER_A.uid)).some((item) => item.sourceAuditId === entry.id));
  assert.equal((await inboxOf(CARE_Y.uid)).filter((item) => item.sourceAuditId === entry.id).length, 0);
  const repeat = await recordAquariumSettingsChange({ firestore, sender, now: () => clockMs }, tank1, before, after, 'evt-1');
  assert.equal(repeat.logged, false, 'a retried event is logged once');
  const unrelated = await recordAquariumSettingsChange({ firestore, sender }, tank1, before, { ...before, name: 'Renamed' }, 'evt-2');
  assert.equal(unrelated.logged, false, 'other profile edits are not settings changes');
});

// ----------------------------------------------------------- recordAuthEvent

test('AUTHEVT-01 login/logout need auth, are logged per org with the new fields, and are rate limited', async () => {
  const authDeps = { firestore, auth, sender, now: () => clockMs };
  await assert.rejects(recordAuthEventCore(authDeps, null, { type: 'login' }), (error: unknown) => error instanceof AuthEventError && error.code === 'unauthenticated');
  await assert.rejects(recordAuthEventCore(authDeps, { uid: CARE_X.uid }, { type: 'bogus' }), (error: unknown) => error instanceof AuthEventError && error.code === 'invalid-argument');
  await assert.rejects(recordAuthEventCore(authDeps, { uid: 'esp', principalType: 'device' }, { type: 'login' }), (error: unknown) => error instanceof AuthEventError && error.code === 'permission-denied');

  const result = await recordAuthEventCore(authDeps, { uid: CARE_X.uid }, { type: 'login' });
  assert.equal(result.recorded, true);
  const [login] = await auditsWith('auth.login');
  assert.equal(login.orgId, orgId);
  assert.equal(login.actorUid, CARE_X.uid);
  assert.equal(login.actorName, `Name ${CARE_X.uid}`);
  assert.equal(login.actorRole, 'caretaker');
  assert.equal(login.module, 'auth');
  assert.equal(login.description, 'Signed in');

  const lone = actor('lone');
  await seedUser(lone);
  await recordAuthEventCore(authDeps, { uid: lone.uid }, { type: 'logout' });
  const logout = (await auditsWith('auth.logout'))[0];
  assert.equal(logout.orgId, null, 'no org: platform-admin visible only');

  for (let index = 0; index < 29; index += 1) await recordAuthEventCore(authDeps, { uid: CARE_X.uid }, { type: 'login' });
  await assert.rejects(recordAuthEventCore(authDeps, { uid: CARE_X.uid }, { type: 'login' }), (error: unknown) => error instanceof AuthEventError && error.code === 'resource-exhausted');
});

test('AUTHEVT-02 password_reset_completed is verified through email_deliveries (signed out), logged once, and notifies the user (security)', async () => {
  const authDeps = { firestore, auth, sender, now: () => clockMs };
  const oobCode = 'reset-code-1234567890';
  const t = 'DeliveryId12345';
  await firestore.doc(`email_deliveries/${t}`).set({
    kind: 'action', mode: 'resetPassword', uid: OWNER_A.uid, email: OWNER_A.email, oobCodeHash: hashOobCode(oobCode),
    createdAt: clockMs, expiresAt: clockMs + 3_600_000, usedAt: null,
  });
  assert.deepEqual(await recordAuthEventCore(authDeps, null, { type: 'password_reset_completed', t, oobCode }), { recorded: false, reason: 'link_not_used' });
  assert.deepEqual(await recordAuthEventCore(authDeps, null, { type: 'password_reset_completed', t, oobCode: 'wrong-code-1234567890' }), { recorded: false, reason: 'invalid' });
  assert.deepEqual(await recordAuthEventCore(authDeps, null, { type: 'email_verified', t, oobCode }), { recorded: false, reason: 'invalid' }, 'mode must match');
  await assert.rejects(recordAuthEventCore(authDeps, null, { type: 'password_reset_completed' }), (error: unknown) => error instanceof AuthEventError && error.code === 'invalid-argument');

  await firestore.doc(`email_deliveries/${t}`).update({ usedAt: clockMs });
  const result = await recordAuthEventCore(authDeps, null, { type: 'password_reset_completed', t, oobCode });
  assert.equal(result.recorded, true);
  const [entry] = await auditsWith('auth.password_reset_completed');
  assert.equal(entry.actorUid, OWNER_A.uid);
  const notice = (await inboxOf(OWNER_A.uid)).find((item) => item.type === 'security')!;
  assert.equal(notice.sourceAuditId, entry.id);
  assert.ok(sender.sent.some((message) => message.title === 'Your password was reset'), 'pushed to the user');
  assert.deepEqual(await recordAuthEventCore(authDeps, null, { type: 'password_reset_completed', t, oobCode }), { recorded: false, reason: 'already_recorded' });
});

test('AUTHEVT-03 email_verified needs a used verify link and a verified Auth user', async () => {
  const authDeps = { firestore, auth, now: () => clockMs };
  const oobCode = 'verify-code-1234567890';
  const t = 'VerifyDelivery123';
  await auth.updateUser(CARE_Y.uid, { emailVerified: false });
  await firestore.doc(`email_deliveries/${t}`).set({
    kind: 'action', mode: 'verifyEmail', uid: CARE_Y.uid, email: CARE_Y.email, oobCodeHash: hashOobCode(oobCode),
    createdAt: clockMs, expiresAt: clockMs + 86_400_000, usedAt: clockMs,
  });
  assert.deepEqual(await recordAuthEventCore(authDeps, null, { type: 'email_verified', t, oobCode }), { recorded: false, reason: 'not_verified' });
  await auth.updateUser(CARE_Y.uid, { emailVerified: true });
  assert.equal((await recordAuthEventCore(authDeps, null, { type: 'email_verified', t, oobCode })).recorded, true);
  assert.equal((await auditsWith('auth.email_verified')).length, 1);
});
