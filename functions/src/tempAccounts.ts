// Task 1B: accounts created by an organization owner or platform admin with a
// temporary password that must be changed at first sign-in. The custom claim
// mustChangePassword is what the rules and callables block on.
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { FieldValue, type DocumentSnapshot } from 'firebase-admin/firestore';
import { syncUserAuthorization } from './authorizationSync.js';
import { addAudit, memberOrgIds, orgOwnerUids, takeAuditRateLimit, type AuditRole } from './audit.js';
import { APP_BASE_URL, renderEmail } from './email/layout.js';
import { isEmailAddress } from './email/sendEmail.js';
import { safeNotify } from './notifications.js';
import {
  assertOrgActive,
  memberRef,
  orgRef,
  syncAquariums,
  writeCaretaker,
  type OrgActor,
  type OrgDependencies,
} from './orgAccess.js';
import { passwordRuleError } from './shared/passwordRules.js';
import { MutationError } from './trustedMutations.js';

export const TEMP_PASSWORD_TTL_MS = 72 * 60 * 60_000;
export const RECENT_SIGN_IN_MS = 10 * 60_000;
export const MUST_CHANGE_MESSAGE = 'Change your temporary password first.';
export const EXPIRED_MESSAGE = 'Your temporary password has expired. Ask your owner/admin to resend it.';

export type TempAccountDependencies = OrgDependencies & {
  send: (to: string, subject: string, html: string, text: string) => Promise<unknown>;
  appBaseUrl?: string;
};

export type NewAccountRole = 'owner' | 'caretaker';

// No look-alike characters (0/O, 1/l/I): people retype this from an email.
const LETTERS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';

export function generateTempPassword(length = 14) {
  const alphabet = LETTERS + DIGITS;
  for (;;) {
    const password = Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('');
    if (!passwordRuleError(password)) return password;
  }
}

const hashPassword = (password: string, salt: string) => scryptSync(password, salt, 32).toString('hex');

const clock = (deps: TempAccountDependencies) => deps.now?.() ?? Date.now();
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
/** Server-only (no rules match): a hash of the current temporary password. */
const credentialRef = (deps: TempAccountDependencies, uid: string) => deps.firestore.doc(`temp_credentials/${uid}`);

async function actorName(deps: TempAccountDependencies, actor: OrgActor) {
  const profile = await deps.firestore.doc(`users/${actor.uid}`).get();
  return (profile.get('name') as string | undefined) || actor.email || actor.uid;
}

function requireVerifiedActor(actor: OrgActor) {
  if (!actor.emailVerified) throw new MutationError('permission-denied', 'Verify your email address first.');
}

async function takeAccountRateLimit(deps: TempAccountDependencies, actor: OrgActor) {
  if (!(await takeAuditRateLimit(deps.firestore, `temp-account:${actor.uid}`, clock(deps), 30))) {
    throw new MutationError('resource-exhausted', 'Too many account emails. Try again in an hour.');
  }
}

/** Sends the temporary password. A failed send is reported, not thrown: the account exists and can be resent. */
async function sendCredentials(deps: TempAccountDependencies, user: { uid: string; email: string; name: string }, password: string, kind: 'created' | 'resent') {
  const loginUrl = new URL('/?view=login', deps.appBaseUrl ?? APP_BASE_URL).toString();
  const rendered = renderEmail({
    preheader: 'Sign in with your temporary password.',
    heading: kind === 'created' ? 'Your SmartAqua Pro account' : 'Your new temporary password',
    paragraphs: [
      `Hello ${user.name}. ${kind === 'created' ? 'An account was created for you on SmartAqua Pro.' : 'A new temporary password was issued. The previous one no longer works.'}`,
      `Email: ${user.email}`,
      `Temporary password: ${password}`,
      "You'll be asked to change it on first login.",
    ],
    button: { label: 'Sign in', url: loginUrl },
    expiryNote: 'This temporary password expires in 72 hours.',
    footerNote: 'If you were not expecting this account, you can ignore this email.',
  });
  try {
    await deps.send(user.email, kind === 'created' ? 'Your SmartAqua Pro account' : 'Your new SmartAqua Pro temporary password', rendered.html, rendered.text);
    // Delivery record only: never the password.
    await deps.firestore.collection('email_deliveries').add({ kind: 'temp_password', uid: user.uid, email: user.email, sentAt: clock(deps) });
    return true;
  } catch (error) {
    console.error('Temporary password email failed.', { uid: user.uid, error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

async function storeCredential(deps: TempAccountDependencies, uid: string, password: string, now: number) {
  const salt = randomBytes(16).toString('hex');
  await credentialRef(deps, uid).set({ salt, hash: hashPassword(password, salt), issuedAt: now });
}

export type CreateUserAccountInput = {
  fullName: unknown;
  email: unknown;
  role: unknown;
  orgId?: unknown;
  orgName?: unknown;
  aquariumIds?: unknown;
};

export async function createUserAccount(deps: TempAccountDependencies, actor: OrgActor, input: CreateUserAccountInput) {
  const { firestore, auth } = deps;
  requireVerifiedActor(actor);
  const fullName = text(input.fullName);
  const email = text(input.email).toLowerCase();
  const orgName = text(input.orgName);
  const requestedOrgId = text(input.orgId);
  if (!fullName || fullName.length > 80) throw new MutationError('invalid-argument', 'Full name is required (at most 80 characters).');
  if (!isEmailAddress(email)) throw new MutationError('invalid-argument', 'Enter a valid email address.');
  if (input.role !== 'owner' && input.role !== 'caretaker') throw new MutationError('invalid-argument', 'Role must be owner or caretaker.');
  const role: NewAccountRole = input.role;
  if (requestedOrgId && !/^[A-Za-z0-9_-]{1,128}$/.test(requestedOrgId)) throw new MutationError('invalid-argument', 'Organization is invalid.');
  if (orgName.length > 80) throw new MutationError('invalid-argument', 'Organization name is at most 80 characters.');
  const rawIds = input.aquariumIds ?? [];
  if (!Array.isArray(rawIds) || rawIds.length > 50 || rawIds.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
    throw new MutationError('invalid-argument', 'Aquarium list is invalid.');
  }
  const aquariumIds = [...new Set(rawIds as string[])];
  if (role === 'owner' && aquariumIds.length) throw new MutationError('invalid-argument', 'Owners see every aquarium; do not assign tanks.');

  // Permission: owners add caretakers to their own org; platform admins add owners or caretakers.
  if (!actor.platformAdmin) {
    if (role !== 'caretaker' || !requestedOrgId) throw new MutationError('permission-denied', 'Organization owners can only create caretaker accounts.');
    const member = await memberRef(firestore, requestedOrgId, actor.uid).get();
    if (member.get('role') !== 'owner') throw new MutationError('permission-denied', 'Only an organization owner can do this.');
  } else if (role === 'caretaker' && !requestedOrgId) {
    throw new MutationError('invalid-argument', 'Choose the organization for this caretaker.');
  }
  if (requestedOrgId) assertOrgActive(await orgRef(firestore, requestedOrgId).get());
  if (aquariumIds.length) {
    const tanks = await firestore.getAll(...aquariumIds.map((id) => firestore.doc(`aquariums/${id}`)));
    if (tanks.some((tank) => tank.get('orgId') !== requestedOrgId)) {
      throw new MutationError('permission-denied', 'Every aquarium must belong to this organization.');
    }
  }
  await takeAccountRateLimit(deps, actor);

  const password = generateTempPassword();
  let uid: string;
  try {
    // emailVerified: receiving the password at this address proves it.
    uid = (await auth.createUser({ email, password, displayName: fullName, emailVerified: true })).uid;
  } catch (error) {
    if ((error as { code?: string }).code === 'auth/email-already-exists') {
      throw new MutationError('already-exists', 'An account with this email already exists.');
    }
    throw error;
  }

  const now = clock(deps);
  const nowIso = new Date(now).toISOString();
  const expiresAt = now + TEMP_PASSWORD_TTL_MS;
  const orgId = requestedOrgId || `org-${uid}`;
  try {
    await auth.setCustomUserClaims(uid, { mustChangePassword: true });
    await storeCredential(deps, uid, password, now);
    await firestore.runTransaction(async (transaction) => {
      const org = await transaction.get(orgRef(firestore, orgId));
      const tanks: DocumentSnapshot[] = aquariumIds.length
        ? await transaction.getAll(...aquariumIds.map((id) => firestore.doc(`aquariums/${id}`)))
        : [];
      if (requestedOrgId) assertOrgActive(org);
      else {
        transaction.create(org.ref, {
          name: orgName || fullName, type: orgName ? 'business' : 'personal', status: 'active', createdBy: actor.uid, createdAt: now,
        });
      }
      transaction.create(firestore.doc(`users/${uid}`), {
        full_name: fullName, name: fullName, email, contact_number: '', role: 'User', account_status: 'active',
        created_at: nowIso, updated_at: nowIso, createdAt: nowIso, updatedAt: nowIso,
        mustChangePassword: true, tempPasswordExpiresAt: expiresAt, createdBy: actor.uid,
      });
      const member = {
        uid, joinedAt: now, invitedBy: actor.uid, email, displayName: fullName,
        // Lets owners see which accounts are still pending (they cannot read users/{uid}).
        pendingPassword: { createdBy: actor.uid, expiresAt },
      };
      if (role === 'owner') transaction.create(memberRef(firestore, orgId, uid), { ...member, role });
      else writeCaretaker(transaction, memberRef(firestore, orgId, uid), tanks, member);
    });
  } catch (error) {
    await credentialRef(deps, uid).delete().catch(() => undefined);
    await auth.deleteUser(uid).catch(() => undefined);
    throw error;
  }

  await syncUserAuthorization(deps, uid, { cascadeAquariums: false });
  const tanksToSync = role === 'owner'
    ? (await firestore.collection('aquariums').where('orgId', '==', orgId).get()).docs.map((doc) => doc.id)
    : aquariumIds;
  await syncAquariums(deps, tanksToSync);

  const name = await actorName(deps, actor);
  const actorRole: AuditRole = actor.platformAdmin ? 'platform_admin' : 'owner';
  const audit = await addAudit(firestore, {
    actorUid: actor.uid, actorName: name, actorRole, action: 'account.create', module: 'accounts',
    description: `Created a ${role} account for ${fullName} (${email})`,
    target: `users/${uid}`, orgId, details: { email, role, aquariumIds }, at: now,
  });
  await safeNotify(deps, [uid, ...(await orgOwnerUids(firestore, orgId))], {
    orgId, type: 'team', title: 'Account created', body: `${name} created a ${role} account for ${fullName}.`,
    severity: 'info', link: { page: 'team' }, sourceAuditId: audit.id, dedupeKey: `audit:${audit.id}`,
  });
  const emailSent = await sendCredentials(deps, { uid, email, name: fullName }, password, 'created');
  return { uid, orgId, expiresAt, emailSent };
}

async function updateMemberships(deps: TempAccountDependencies, uid: string, pendingPassword: unknown) {
  for (const { orgId } of await memberOrgIds(deps.firestore, uid)) {
    await memberRef(deps.firestore, orgId, uid).update({ pendingPassword });
  }
}

export type TempPasswordCaller = { uid: string; mustChangePassword: boolean; authTimeMs: number };

export async function changeTempPassword(deps: TempAccountDependencies, caller: TempPasswordCaller, input: { newPassword: unknown }) {
  const { firestore, auth } = deps;
  const { uid } = caller;
  const userRef = firestore.doc(`users/${uid}`);
  const [profile, credential] = await firestore.getAll(userRef, credentialRef(deps, uid));
  if (!caller.mustChangePassword || profile.get('mustChangePassword') !== true) {
    throw new MutationError('failed-precondition', 'This account has no temporary password to change.');
  }
  const now = clock(deps);
  if (Number(profile.get('tempPasswordExpiresAt') ?? 0) <= now || !credential.exists) {
    throw new MutationError('failed-precondition', EXPIRED_MESSAGE);
  }
  // auth_time is in whole seconds. A session from before a resend used the old password.
  if (now - caller.authTimeMs > RECENT_SIGN_IN_MS || caller.authTimeMs < Math.floor(Number(credential.get('issuedAt')) / 1000) * 1000) {
    throw new MutationError('failed-precondition', 'Sign out, sign in again with your temporary password, then change it.');
  }
  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
  const ruleError = newPassword.length > 128 ? 'Password is at most 128 characters.' : passwordRuleError(newPassword);
  if (ruleError) throw new MutationError('invalid-argument', ruleError);
  const same = timingSafeEqual(
    Buffer.from(hashPassword(newPassword, String(credential.get('salt'))), 'hex'),
    Buffer.from(String(credential.get('hash')), 'hex')
  );
  if (same) throw new MutationError('invalid-argument', 'Choose a password different from the temporary one.');

  await auth.updateUser(uid, { password: newPassword });
  const claims = { ...(await auth.getUser(uid)).customClaims };
  delete claims.mustChangePassword;
  await auth.setCustomUserClaims(uid, claims);
  await userRef.update({
    mustChangePassword: FieldValue.delete(), tempPasswordExpiresAt: FieldValue.delete(), tempPasswordDisabledAt: FieldValue.delete(),
  });
  await updateMemberships(deps, uid, FieldValue.delete());
  await credential.ref.delete();
  await auth.revokeRefreshTokens(uid);

  const membership = (await memberOrgIds(firestore, uid))[0];
  const audit = await addAudit(firestore, {
    actorUid: uid, actorName: (profile.get('name') as string | undefined) ?? null, actorRole: membership?.role ?? 'user',
    action: 'account.password_changed', module: 'accounts', description: 'Password changed (temporary password replaced)',
    target: `users/${uid}`, orgId: membership?.orgId ?? null, at: now,
  });
  await safeNotify(deps, [uid], {
    orgId: membership?.orgId ?? null, type: 'security', title: 'Your password was changed',
    body: 'If this was not you, reset your password right away and contact your organization owner or SmartAqua support.',
    severity: 'warning', link: { page: 'settings' }, sourceAuditId: audit.id, dedupeKey: `audit:${audit.id}`,
  });
  return { changed: true as const };
}

export async function resendTempPassword(deps: TempAccountDependencies, actor: OrgActor, input: { uid: unknown }) {
  const { firestore, auth } = deps;
  requireVerifiedActor(actor);
  const uid = text(input.uid);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new MutationError('invalid-argument', 'User is invalid.');
  const userRef = firestore.doc(`users/${uid}`);
  const profile = await userRef.get();
  const memberships = await memberOrgIds(firestore, uid);
  if (!actor.platformAdmin) {
    // The creator, and only while they still own an organization the user is in.
    const owned = await Promise.all(memberships.map(({ orgId }) => memberRef(firestore, orgId, actor.uid).get()));
    if (profile.get('createdBy') !== actor.uid || !owned.some((member) => member.get('role') === 'owner')) {
      throw new MutationError('permission-denied', 'Only the person who created this account or a platform admin can resend it.');
    }
  }
  if (!profile.exists) throw new MutationError('not-found', 'Account not found.');
  if (profile.get('mustChangePassword') !== true) {
    throw new MutationError('failed-precondition', 'This user already chose their own password. They can use "Forgot password".');
  }
  if ((await firestore.doc(`security_user_blocks/${uid}`).get()).exists) {
    throw new MutationError('failed-precondition', 'This account was revoked.');
  }
  await takeAccountRateLimit(deps, actor);

  const now = clock(deps);
  const expiresAt = now + TEMP_PASSWORD_TTL_MS;
  const password = generateTempPassword();
  await storeCredential(deps, uid, password, now);
  const user = await auth.updateUser(uid, { password, disabled: false });
  await auth.setCustomUserClaims(uid, { ...user.customClaims, mustChangePassword: true });
  await auth.revokeRefreshTokens(uid);
  await userRef.update({ tempPasswordExpiresAt: expiresAt, tempPasswordDisabledAt: FieldValue.delete() });
  await updateMemberships(deps, uid, { createdBy: profile.get('createdBy') ?? actor.uid, expiresAt });

  await addAudit(firestore, {
    actorUid: actor.uid, actorName: await actorName(deps, actor), actorRole: actor.platformAdmin ? 'platform_admin' : 'owner',
    action: 'account.resend_password', module: 'accounts', description: `Resent a temporary password to ${String(profile.get('email'))}`,
    target: `users/${uid}`, orgId: memberships[0]?.orgId ?? null, details: { email: profile.get('email') }, at: now,
  });
  const emailSent = await sendCredentials(deps, { uid, email: String(profile.get('email')), name: String(profile.get('name') ?? '') }, password, 'resent');
  return { uid, expiresAt, emailSent };
}

/** Daily: disables accounts whose temporary password expired unchanged. resendTempPassword re-enables. */
export async function disableExpiredTempAccounts(deps: TempAccountDependencies) {
  const now = clock(deps);
  const pending = await deps.firestore.collection('users').where('mustChangePassword', '==', true).get();
  let disabled = 0;
  for (const doc of pending.docs) {
    if (doc.get('tempPasswordDisabledAt') || Number(doc.get('tempPasswordExpiresAt') ?? 0) > now) continue;
    try {
      await deps.auth.updateUser(doc.id, { disabled: true });
      await deps.auth.revokeRefreshTokens(doc.id);
    } catch (error) {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    }
    await doc.ref.update({ tempPasswordDisabledAt: now });
    await addAudit(deps.firestore, {
      actorUid: null, action: 'account.expired', module: 'accounts', description: `Disabled ${String(doc.get('email'))}: temporary password expired`,
      target: `users/${doc.id}`, orgId: (await memberOrgIds(deps.firestore, doc.id))[0]?.orgId ?? null, at: now,
    });
    disabled += 1;
  }
  return { disabled };
}
