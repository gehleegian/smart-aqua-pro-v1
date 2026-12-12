// Task 1B through the real callables: what an account on a temporary password
// may still call. Run: npm run test:temp-accounts-callables
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const PROJECT_ID = 'demo-smartaqua-temp-callables';
const EMAIL = 'temp@example.test';
const PASSWORD = 'SmartAqua-Test-123';
let app: App;
let idToken = '';

async function call(name: string, data: Record<string, unknown>) {
  const response = await fetch(`http://127.0.0.1:5001/${PROJECT_ID}/asia-southeast1/${name}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` }, body: JSON.stringify({ data }),
  });
  return await response.json() as { result?: { recorded?: boolean }; error?: { status: string; message: string } };
}

before(async () => {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error('Local emulators required.');
  app = initializeApp({ projectId: PROJECT_ID }, 'temp-callables');
  const auth = getAuth(app);
  const { uid } = await auth.createUser({ email: EMAIL, password: PASSWORD, emailVerified: true });
  await auth.setCustomUserClaims(uid, { mustChangePassword: true });
  await getFirestore(app).doc(`users/${uid}`).set({ name: 'Temp User', email: EMAIL, role: 'User', mustChangePassword: true });
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }),
  });
  idToken = (await response.json() as { idToken: string }).idToken;
});
after(async () => { await deleteApp(app); });

test('login and logout are logged while the temporary password is pending', async () => {
  for (const type of ['login', 'logout']) {
    assert.equal((await call('recordAuthEvent', { type })).result?.recorded, true, type);
  }
  const actions = (await getFirestore(app).collection('audit_logs').get()).docs.map((doc) => doc.get('action')).sort();
  assert.deepEqual(actions, ['auth.login', 'auth.logout']);
});

test('everything else stays blocked', async () => {
  const blocked: Array<[string, Record<string, unknown>]> = [
    ['recordAuthEvent', { type: 'password_changed' }],
    ['recordAuthEvent', { type: 'email_verified' }],
    ['recordAuthEvent', { type: 'password_reset_completed' }],
    ['recordAuthEvent', {}],
    ['logMaintenance', {}],
    ['createInvite', {}],
    ['createUserAccount', {}],
    ['resendTempPassword', {}],
    ['revokeUserAccount', {}],
    ['sendVerificationEmail', {}],
  ];
  for (const [name, data] of blocked) {
    const { error } = await call(name, data);
    assert.equal(error?.status, 'PERMISSION_DENIED', `${name} ${JSON.stringify(data)}`);
    assert.match(error!.message, /temporary password/, name);
  }
});
