// Task 1B: the mustChangePassword claim blocks Firestore, RTDB and Storage
// (emulator only). Run: npm run test:temp-accounts-rules
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { get, ref, set } from 'firebase/database';
import { getBytes, ref as storageRef, uploadString } from 'firebase/storage';

const PROJECT_ID = 'demo-smartaqua-temp-rules';
let environment;
const claims = (uid, pending) => ({ email: `${uid}@example.test`, email_verified: true, ...(pending ? { mustChangePassword: true } : {}) });
const context = (uid, pending = false) => environment.authenticatedContext(uid, claims(uid, pending));
const rules = (name) => readFile(new URL(`../../${name}`, import.meta.url), 'utf8');

before(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host: '127.0.0.1', port: 8080, rules: await rules('firestore.rules') },
    database: { host: '127.0.0.1', port: 9000, rules: await rules('database.rules.json') },
    storage: { host: '127.0.0.1', port: 9199, rules: await rules('storage.rules') },
  });
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (path, data) => setDoc(doc(db, path), data);
    await put('users/owner-a', { name: 'owner-a', role: 'User' });
    await put('users/care-x', { name: 'care-x', role: 'User', mustChangePassword: true });
    await put('organizations/org-a', { name: 'A', status: 'active' });
    await put('organizations/org-a/members/owner-a', { uid: 'owner-a', role: 'owner' });
    await put('organizations/org-a/members/care-x', { uid: 'care-x', role: 'caretaker' });
    await put('aquariums/tank-1', { name: 'Tank 1', orgId: 'org-a', caretakerIds: ['care-x'], ownerId: 'owner-a' });
    await put('species/goldfish', { name: 'Goldfish' });
    await put('notifications/n1', { recipientUid: 'care-x', orgId: 'org-a', read: false, createdAt: 1 });
    await put('temp_credentials/care-x', { hash: 'x' });
    await put('users/admin-p', { name: 'Admin', role: 'Admin' });
    await put('dev_email_outbox/m1', { to: 'care-x@example.test', text: 'x' });
    await set(ref(ctx.database()), {
      authorization: {
        users: { 'care-x': { role: 'User', emailVerificationRequired: true } },
        aquariums: { 'tank-1': { ownerUid: 'owner-a', orgId: 'org-a', state: 'active', caretakerUids: { 'care-x': true } } },
      },
      devices: { 'tank-1': { telemetry: { updatedAt: 1, online: true } } },
    });
    await uploadString(storageRef(ctx.storage(), 'reports/org-a/tank-1/r.csv'), 'a,b');
  });
});
after(async () => { await environment.cleanup(); });

test('blocked until changed: only the own user doc is readable', async () => {
  const db = context('care-x', true).firestore();
  await assertSucceeds(getDoc(doc(db, 'users/care-x')));
  await assertFails(getDoc(doc(db, 'users/owner-a')));
  await assertFails(updateDoc(doc(db, 'users/care-x'), { name: 'x', full_name: 'x', contact_number: '', updated_at: 'n', updatedAt: 'n' }));
  await assertFails(getDoc(doc(db, 'organizations/org-a')));
  await assertFails(getDoc(doc(db, 'aquariums/tank-1')));
  await assertFails(getDocs(query(collection(db, 'aquariums'), where('orgId', '==', 'org-a'), where('caretakerIds', 'array-contains', 'care-x'))));
  await assertFails(getDoc(doc(db, 'species/goldfish')));
  await assertFails(getDoc(doc(db, 'notifications/n1')));
  await assertFails(getDoc(doc(db, 'temp_credentials/care-x')));
  await assertFails(get(ref(context('care-x', true).database(), 'devices/tank-1/telemetry')));
  await assertFails(set(ref(context('care-x', true).database(), 'devices/tank-1/commands/latest'),
    { aquariumId: 'tank-1', commandId: 'c1', type: 'feed_now', requestedAt: 1, requestedBy: 'care-x', durationMs: 1 }));
  await assertFails(getBytes(storageRef(context('care-x', true).storage(), 'reports/org-a/tank-1/r.csv')));
});

test('after the change the same caretaker has access again', async () => {
  const db = context('care-x').firestore();
  await assertSucceeds(getDoc(doc(db, 'aquariums/tank-1')));
  await assertSucceeds(getDoc(doc(db, 'species/goldfish')));
  await assertSucceeds(get(ref(context('care-x').database(), 'devices/tank-1/telemetry')));
  await assertSucceeds(getBytes(storageRef(context('care-x').storage(), 'reports/org-a/tank-1/r.csv')));
  await assertFails(getDoc(doc(db, 'temp_credentials/care-x')));
});

test('dev_email_outbox is closed to every client', async () => {
  const clients = [
    environment.unauthenticatedContext(), context('care-x', true), context('care-x'), context('owner-a'),
    environment.authenticatedContext('admin-p', { ...claims('admin-p'), platformAdmin: true }),
  ];
  for (const client of clients) {
    const db = client.firestore();
    await assertFails(getDoc(doc(db, 'dev_email_outbox/m1')));
    await assertFails(getDocs(collection(db, 'dev_email_outbox')));
    await assertFails(setDoc(doc(db, 'dev_email_outbox/m2'), { to: 'a' }));
    await assertFails(updateDoc(doc(db, 'dev_email_outbox/m1'), { to: 'a' }));
    await assertFails(deleteDoc(doc(db, 'dev_email_outbox/m1')));
  }
});
