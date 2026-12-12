// Task 1C: notifications inbox + activity logs, Firestore rules (emulator only).
// Run: npm run test:notifications-rules
import { readFile } from 'node:fs/promises';
import test, { after, before, beforeEach } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import {
  addDoc, collection, deleteDoc, doc, getDoc, getDocs, orderBy, query, setDoc, updateDoc, where,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-smartaqua-notifications-audit';
const ORG_A = 'org-a';
const ORG_B = 'org-b';
const NOW_ISO = '2026-12-01T00:00:00.000Z';
let environment;

function context(uid, claims = {}) {
  return environment.authenticatedContext(uid, { email: `${uid}@example.test`, email_verified: true, ...claims }).firestore();
}

function inbox(recipientUid, extra = {}) {
  return {
    recipientUid, orgId: ORG_A, type: 'alert', title: 'Warning: Tank 1', body: 'Temperature high', severity: 'warning',
    link: { page: 'alerts', aquariumId: 'tank-1' }, sourceAlertId: 'alert-1', sourceAuditId: null, read: false, readAt: null, createdAt: 1, ...extra,
  };
}

function audit(orgId, extra = {}) {
  return {
    actor: 'owner-a', actorUid: 'owner-a', actorName: 'Owner A', actorRole: 'owner', action: 'device.claim', module: 'device',
    description: 'Claimed device', status: 'success', target: 'device_registry/SAQ-AAAA-1111', orgId, details: {}, at: 5, ...extra,
  };
}

async function seed() {
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (path, data) => setDoc(doc(db, path), data);
    const writes = [];
    for (const uid of ['owner-a', 'care-x', 'owner-b']) {
      writes.push(put(`users/${uid}`, { name: uid, email: `${uid}@example.test`, role: 'User' }));
      writes.push(put(`authorization_user_policies/${uid}`, { emailVerificationRequired: true }));
    }
    writes.push(put('users/admin-p', { name: 'Admin', email: 'admin-p@example.test', role: 'Admin' }));
    writes.push(put('authorization_user_policies/admin-p', { emailVerificationRequired: true }));
    writes.push(put(`organizations/${ORG_A}`, { name: 'A', status: 'active' }));
    writes.push(put(`organizations/${ORG_B}`, { name: 'B', status: 'active' }));
    writes.push(put(`organizations/${ORG_A}/members/owner-a`, { uid: 'owner-a', role: 'owner' }));
    writes.push(put(`organizations/${ORG_A}/members/care-x`, { uid: 'care-x', role: 'caretaker' }));
    writes.push(put(`organizations/${ORG_B}/members/owner-b`, { uid: 'owner-b', role: 'owner' }));
    writes.push(put('aquariums/tank-1', {
      name: 'Tank 1', species: ['Goldfish'], tankType: 'Freshwater', status: 'active', orgId: ORG_A, caretakerIds: ['care-x'],
      ownerId: 'owner-a', ownerName: 'owner-a', minTemp: 20, maxTemp: 24, createdAt: NOW_ISO, updatedAt: NOW_ISO, directorySchemaVersion: 3,
    }));
    writes.push(put('aquarium_directory/tank-1', {
      name: 'Tank 1', ownerId: 'owner-a', ownerName: 'owner-a', species: ['Goldfish'], tankType: 'Freshwater', createdAt: NOW_ISO, updatedAt: NOW_ISO, schemaVersion: 3,
    }));
    writes.push(put('notifications/n-owner', inbox('owner-a')));
    writes.push(put('notifications/n-care', inbox('care-x')));
    writes.push(put('audit_logs/log-a', audit(ORG_A)));
    writes.push(put('audit_logs/log-b', audit(ORG_B, { actor: 'owner-b', actorUid: 'owner-b' })));
    writes.push(put('audit_logs/log-null', audit(null, { action: 'auth.login', module: 'auth' })));
    // Pre-1C entry: old fields only.
    writes.push(put('audit_logs/log-old', { actor: 'owner-a', action: 'invite.create', target: 'invites/x', orgId: ORG_A, details: {}, at: 1 }));
    await Promise.all(writes);
  });
}

before(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host: '127.0.0.1', port: 8080, rules: await readFile('firestore.rules', 'utf8') },
  });
});
beforeEach(async () => {
  await environment.clearFirestore();
  await seed();
});
after(async () => {
  await environment.cleanup();
});

// ---------------------------------------------------------------- notifications

test('NOTIF-R1 the recipient reads their own notification and lists them by recipientUid + createdAt', async () => {
  const owner = context('owner-a');
  await assertSucceeds(getDoc(doc(owner, 'notifications', 'n-owner')));
  await assertSucceeds(getDocs(query(collection(owner, 'notifications'), where('recipientUid', '==', 'owner-a'), orderBy('createdAt', 'desc'))));
  await assertSucceeds(getDocs(query(collection(owner, 'notifications'), where('recipientUid', '==', 'owner-a'), where('read', '==', false))));
});

test('NOTIF-R2 nobody else reads it: another member, another org, the platform admin, signed out', async () => {
  await assertFails(getDoc(doc(context('care-x'), 'notifications', 'n-owner')));
  await assertFails(getDoc(doc(context('owner-b'), 'notifications', 'n-owner')));
  await assertFails(getDoc(doc(context('admin-p', { platformAdmin: true }), 'notifications', 'n-owner')));
  await assertFails(getDoc(doc(environment.unauthenticatedContext().firestore(), 'notifications', 'n-owner')));
  await assertFails(getDocs(query(collection(context('care-x'), 'notifications'), where('recipientUid', '==', 'owner-a'))));
  await assertFails(getDocs(collection(context('owner-a'), 'notifications')));
});

test('NOTIF-R3 the recipient marks read and unread (read + readAt only)', async () => {
  const ref = doc(context('owner-a'), 'notifications', 'n-owner');
  await assertSucceeds(updateDoc(ref, { read: true, readAt: 1700000000000 }));
  await assertSucceeds(updateDoc(ref, { read: false, readAt: null }));
});

test('NOTIF-R4 the recipient cannot change anything else or write inconsistent read state', async () => {
  const ref = doc(context('owner-a'), 'notifications', 'n-owner');
  await assertFails(updateDoc(ref, { title: 'forged' }));
  await assertFails(updateDoc(ref, { read: true, readAt: 1, severity: 'info' }));
  await assertFails(updateDoc(ref, { recipientUid: 'care-x' }));
  await assertFails(updateDoc(ref, { read: true, readAt: null }));
  await assertFails(updateDoc(ref, { read: false, readAt: 5 }));
  await assertFails(updateDoc(ref, { read: 'yes', readAt: 5 }));
});

test('NOTIF-R5 no client creates or deletes notifications, and nobody marks another user\'s', async () => {
  const owner = context('owner-a');
  await assertFails(setDoc(doc(owner, 'notifications', 'forged'), inbox('owner-a')));
  await assertFails(addDoc(collection(owner, 'notifications'), inbox('owner-a')));
  await assertFails(deleteDoc(doc(owner, 'notifications', 'n-owner')));
  await assertFails(updateDoc(doc(owner, 'notifications', 'n-care'), { read: true, readAt: 1 }));
  await assertFails(updateDoc(doc(context('admin-p', { platformAdmin: true }), 'notifications', 'n-care'), { read: true, readAt: 1 }));
});

// ------------------------------------------------------------------- audit_logs

test('AUDIT-R1 the platform admin reads every entry, new and old format', async () => {
  const admin = context('admin-p', { platformAdmin: true });
  await assertSucceeds(getDocs(query(collection(admin, 'audit_logs'), orderBy('at', 'desc'))));
  await assertSucceeds(getDoc(doc(admin, 'audit_logs', 'log-null')));
  await assertSucceeds(getDoc(doc(admin, 'audit_logs', 'log-old')));
});

test('AUDIT-R2 an owner reads only their organization\'s entries (date-range query included)', async () => {
  const owner = context('owner-a');
  await assertSucceeds(getDocs(query(collection(owner, 'audit_logs'), where('orgId', '==', ORG_A), orderBy('at', 'desc'))));
  await assertSucceeds(getDocs(query(collection(owner, 'audit_logs'), where('orgId', '==', ORG_A), where('at', '>=', 0), where('at', '<=', 10), orderBy('at', 'desc'))));
  await assertSucceeds(getDoc(doc(owner, 'audit_logs', 'log-old')));
  await assertFails(getDoc(doc(owner, 'audit_logs', 'log-b')));
  await assertFails(getDoc(doc(owner, 'audit_logs', 'log-null')));
  await assertFails(getDocs(query(collection(owner, 'audit_logs'), where('orgId', '==', ORG_B))));
  await assertFails(getDocs(collection(owner, 'audit_logs')));
});

test('AUDIT-R3 a caretaker cannot read activity logs, even of their own org', async () => {
  const care = context('care-x');
  await assertFails(getDoc(doc(care, 'audit_logs', 'log-a')));
  await assertFails(getDocs(query(collection(care, 'audit_logs'), where('orgId', '==', ORG_A))));
});

test('AUDIT-R4 logs are read-only for everyone: no create, update or delete', async () => {
  for (const db of [context('owner-a'), context('admin-p', { platformAdmin: true }), context('care-x')]) {
    await assertFails(setDoc(doc(db, 'audit_logs', 'forged'), audit(ORG_A)));
    await assertFails(updateDoc(doc(db, 'audit_logs', 'log-a'), { description: 'edited' }));
    await assertFails(deleteDoc(doc(db, 'audit_logs', 'log-a')));
  }
});

// ------------------------------------------------- aquariums.updatedBy (audit actor)

test('AUDIT-R5 an owner may stamp updatedBy only with their own uid', async () => {
  const owner = context('owner-a');
  await assertSucceeds(updateDoc(doc(owner, 'aquariums', 'tank-1'), { maxTemp: 25, updatedBy: 'owner-a', updatedAt: NOW_ISO }));
  await assertFails(updateDoc(doc(owner, 'aquariums', 'tank-1'), { maxTemp: 26, updatedBy: 'care-x', updatedAt: NOW_ISO }));
});
