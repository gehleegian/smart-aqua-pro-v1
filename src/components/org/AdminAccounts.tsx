import { useCallback, useEffect, useState } from 'react';
import Button from '../ui/Button';
import Input from '../ui/Input';
import StatusMessage from '../ui/StatusMessage';
import { Card, CardContent, CardHeader } from '../ui/Card';
import CreateAccountForm from './CreateAccountForm';
import {
  listOrgAquariums, listPendingAccounts, resendTempPassword,
  type AdminOrgRow, type OrgAquariumOption, type PendingAccount,
} from '../../services/orgService';

const selectClass = 'w-full rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-slate-100';

/** Task 1B, platform admin: create owner or caretaker accounts and resend temporary passwords. */
export default function AdminAccounts({ orgs, onChanged }: { orgs: AdminOrgRow[]; onChanged: () => void }) {
  const [role, setRole] = useState<'owner' | 'caretaker'>('owner');
  const [orgId, setOrgId] = useState('');
  const [orgName, setOrgName] = useState('');
  const [tanks, setTanks] = useState<OrgAquariumOption[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState<PendingAccount[]>([]);
  const [status, setStatus] = useState<{ message: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    try {
      setPending(await listPendingAccounts());
      setNow(Date.now());
    } catch (err) {
      setStatus({ failed: true, message: err instanceof Error ? err.message : 'Pending accounts could not be loaded.' });
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void (role === 'caretaker' && orgId ? listOrgAquariums(orgId) : Promise.resolve([])).then((rows) => {
      if (!cancelled) {
        setTanks(rows);
        setSelected([]);
      }
    });
    return () => { cancelled = true; };
  }, [role, orgId]);

  const resend = async (account: PendingAccount) => {
    setBusy(account.uid);
    try {
      const result = await resendTempPassword(account.uid);
      setStatus(result.emailSent
        ? { failed: false, message: `A new temporary password was emailed to ${account.email}.` }
        : { failed: true, message: 'The password was reset, but the email could not be sent. Try again.' });
      await load();
    } catch (err) {
      setStatus({ failed: true, message: err instanceof Error ? err.message : 'That did not work. Try again.' });
    } finally {
      setBusy('');
    }
  };

  return (
    <Card>
      <CardHeader><h3 className="text-lg font-semibold text-white">Create account</h3></CardHeader>
      <CardContent className="space-y-4">
        {status && <StatusMessage variant={status.failed ? 'error' : 'success'}>{status.message}</StatusMessage>}
        <CreateAccountForm
          disabled={role === 'caretaker' && !orgId}
          details={() => ({ role, ...(orgId ? { orgId } : { orgName: orgName.trim() }), ...(role === 'caretaker' ? { aquariumIds: selected } : {}) })}
          onDone={(result) => { setStatus(result); void load(); onChanged(); }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-medium text-slate-200">Role
              <select className={selectClass} value={role} onChange={(event) => setRole(event.target.value as 'owner' | 'caretaker')}>
                <option value="owner">Owner</option>
                <option value="caretaker">Caretaker</option>
              </select>
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-200">Organization
              <select className={selectClass} value={orgId} onChange={(event) => setOrgId(event.target.value)}>
                <option value="">{role === 'owner' ? 'New organization' : 'Choose an organization'}</option>
                {orgs.map((org) => <option key={org.id} value={org.id}>{org.name}</option>)}
              </select>
            </label>
          </div>
          {role === 'owner' && !orgId && <Input label="New organization name (optional)" value={orgName} onChange={(event) => setOrgName(event.target.value)} />}
          {role === 'caretaker' && orgId && (
            <fieldset className="flex flex-wrap gap-3 text-sm text-slate-200">
              <legend className="mb-1 font-medium">Tanks they can see</legend>
              {tanks.length === 0 && <span className="text-slate-400">No aquariums.</span>}
              {tanks.map((tank) => (
                <label key={tank.id} className="flex items-center gap-2">
                  <input type="checkbox" className="accent-teal-500" checked={selected.includes(tank.id)}
                    onChange={(event) => setSelected(event.target.checked ? [...selected, tank.id] : selected.filter((id) => id !== tank.id))} />
                  {tank.name}
                </label>
              ))}
            </fieldset>
          )}
        </CreateAccountForm>
        {pending.length > 0 && (
          <div className="divide-y divide-slate-700/40 border-t border-slate-700/40">
            <p className="pt-3 text-sm font-medium text-slate-200">Waiting for first sign-in</p>
            {pending.map((account) => (
              <div key={account.uid} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <p className="text-sm text-white">{account.name} <span className="text-slate-400">{account.email} · {account.expiresAt <= now ? 'expired' : `expires ${new Date(account.expiresAt).toLocaleString()}`}</span></p>
                <Button size="sm" variant="secondary" disabled={busy === account.uid} onClick={() => void resend(account)}>Resend temporary password</Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
