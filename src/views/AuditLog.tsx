import { useEffect, useMemo, useState } from 'react';
import { Lock, ScrollText, Search } from 'lucide-react';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import Badge from '../components/ui/Badge';
import Pagination from '../components/ui/Pagination';
import StatusMessage from '../components/ui/StatusMessage';
import { Card, CardContent, CardHeader } from '../components/ui/Card';
import { useOrg } from '../hooks/useOrg';
import { useClientPagination } from '../hooks/useClientPagination';
import {
  auditActionLabel, dedupeFanout, fetchAuditPage, fetchSecurityEvents, filterAudit, ROLE_LABELS,
  type AuditEntry, type AuditFilters,
} from '../services/auditService';
import { listOrganizationsForAdmin, listOrgAquariums, listTeam } from '../services/orgService';
import { getAllUsers } from '../services/userService';

const selectClass = 'rounded-lg border border-slate-600/50 bg-slate-900/45 px-3 py-1.5 text-sm text-slate-100';
const MODULE_LABELS: Record<string, string> = {
  auth: 'Authentication', accounts: 'Accounts', team: 'Team', device: 'Device', command: 'Device commands', aquarium: 'Aquarium settings',
  maintenance: 'Maintenance', rules: 'Rules', organization: 'Organization', security: 'Security', other: 'Other',
};

function dayStart(value: string) {
  return value ? new Date(`${value}T00:00:00`).getTime() : null;
}
function dayEnd(value: string) {
  return value ? new Date(`${value}T23:59:59.999`).getTime() : null;
}

/**
 * FR22 / Task 1C Activity Logs. Platform admin: every organization plus the
 * security events. Owner: their organization. Caretaker: access denied.
 * Read-only (firestore.rules deny every client write). Date range is applied
 * in the query; search and the other filters over the loaded entries.
 */
export default function AuditLog({ platformAdmin = false }: { platformAdmin?: boolean; onNavigate?: (page: string) => void }) {
  const { active, isOwner } = useOrg();
  const orgId = active?.orgId ?? '';
  const allowed = platformAdmin || isOwner;
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [cursor, setCursor] = useState<QueryDocumentSnapshot | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [orgNames, setOrgNames] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filters, setFilters] = useState<AuditFilters>({ text: '', role: 'all', module: 'all', action: 'all', status: 'all' });
  const range = useMemo(() => ({ from: dayStart(from), to: dayEnd(to) }), [from, to]);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    const load = async () => {
      setEntries(null);
      setError('');
      try {
        if (platformAdmin) {
          const [page, security, users, orgs] = await Promise.all([
            fetchAuditPage(null, range, null), fetchSecurityEvents(range), getAllUsers(), listOrganizationsForAdmin(),
          ]);
          if (cancelled) return;
          setEntries(dedupeFanout([...page.entries, ...security]).sort((a, b) => b.at - a.at));
          setCursor(page.cursor);
          setHasMore(page.hasMore);
          setNames(Object.fromEntries(users.map((user) => [user.id ?? '', user.name || user.email])));
          setOrgNames(Object.fromEntries(orgs.map((org) => [org.id, org.name])));
        } else if (orgId) {
          const [page, team] = await Promise.all([fetchAuditPage(orgId, range, null), listOrgAquariums(orgId).then((tanks) => listTeam(orgId, tanks))]);
          if (cancelled) return;
          setEntries(page.entries);
          setCursor(page.cursor);
          setHasMore(page.hasMore);
          setNames(Object.fromEntries(team.map((member) => [member.uid, member.displayName])));
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'The activity log could not be loaded.');
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [orgId, platformAdmin, allowed, range]);

  const loadOlder = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await fetchAuditPage(platformAdmin ? null : orgId, range, cursor);
      setEntries((previous) => {
        const merged = [...(previous ?? []), ...page.entries];
        return (platformAdmin ? dedupeFanout(merged) : merged).sort((a, b) => b.at - a.at);
      });
      setCursor(page.cursor);
      setHasMore(page.hasMore);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Older entries could not be loaded.');
    } finally {
      setLoadingMore(false);
    }
  };

  const who = (entry: AuditEntry) => entry.actorName ?? names[entry.actor] ?? (entry.actor ? `${entry.actor.slice(0, 8)}…` : 'System');
  const loaded = useMemo(() => entries ?? [], [entries]);
  const options = useMemo(() => ({
    actions: [...new Set(loaded.map((entry) => entry.action))].sort(),
    modules: [...new Set(loaded.map((entry) => entry.module))].sort(),
    roles: [...new Set(loaded.map((entry) => entry.actorRole).filter(Boolean))].sort(),
  }), [loaded]);
  const shown = filterAudit(loaded, filters, who);
  const pagination = useClientPagination(shown, `audit:${JSON.stringify(filters)}:${from}:${to}`, 20);
  const set = (key: keyof AuditFilters) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setFilters((previous) => ({ ...previous, [key]: event.target.value }));

  if (!allowed) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
          <Lock className="h-10 w-10 text-rose-300" aria-hidden="true" />
          <h3 className="text-lg font-semibold text-white">Access denied</h3>
          <p className="max-w-md text-sm text-slate-400">Activity logs are available to organization owners and platform administrators only.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="space-y-3">
        <h3 className="flex items-center gap-2 text-lg font-semibold text-white">
          <ScrollText className="h-5 w-5 text-teal-300" aria-hidden="true" /> {platformAdmin ? 'Activity logs (all organizations)' : 'Activity logs'}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search actor, action or description</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
            <input type="search" value={filters.text} onChange={set('text')} placeholder="Search actor, action, description"
              className={`${selectClass} w-64 pl-8`} />
          </label>
          <select aria-label="Filter by role" value={filters.role} onChange={set('role')} className={selectClass}>
            <option value="all" className="bg-slate-900">All roles</option>
            {options.roles.map((role) => <option key={role} value={role} className="bg-slate-900">{ROLE_LABELS[role] ?? role}</option>)}
          </select>
          <select aria-label="Filter by module" value={filters.module} onChange={set('module')} className={selectClass}>
            <option value="all" className="bg-slate-900">All modules</option>
            {options.modules.map((module) => <option key={module} value={module} className="bg-slate-900">{MODULE_LABELS[module] ?? module}</option>)}
          </select>
          <select aria-label="Filter by action" value={filters.action} onChange={set('action')} className={selectClass}>
            <option value="all" className="bg-slate-900">All actions</option>
            {options.actions.map((action) => <option key={action} value={action} className="bg-slate-900">{auditActionLabel(action)}</option>)}
          </select>
          <select aria-label="Filter by status" value={filters.status} onChange={set('status')} className={selectClass}>
            <option value="all" className="bg-slate-900">Any status</option>
            <option value="success" className="bg-slate-900">Success</option>
            <option value="failed" className="bg-slate-900">Failed</option>
          </select>
          <label className="flex items-center gap-1 text-xs text-slate-400">From
            <input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} className={selectClass} />
          </label>
          <label className="flex items-center gap-1 text-xs text-slate-400">To
            <input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} className={selectClass} />
          </label>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {error ? <div className="p-6"><StatusMessage variant="error">{error}</StatusMessage></div> : null}
        {entries === null && !error ? <p className="px-6 py-4 text-sm text-slate-400">Loading…</p> : null}
        {entries !== null && shown.length === 0 ? <p className="px-6 py-4 text-sm text-slate-400">No entries match.</p> : null}
        <ul className="divide-y divide-slate-700/40">
          {pagination.items.map((entry) => (
            <li key={`${entry.source}-${entry.id}`} className="flex flex-wrap items-start justify-between gap-2 px-6 py-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm text-white">
                  <span className="font-medium">{who(entry)}</span>
                  {entry.actorRole ? <Badge>{ROLE_LABELS[entry.actorRole] ?? entry.actorRole}</Badge> : null}
                  <span className="text-slate-300">{entry.description}</span>
                  {entry.status === 'failed' ? <Badge variant="danger">Failed</Badge> : null}
                  {entry.source === 'security' ? <Badge variant="warning">Security</Badge> : null}
                  {platformAdmin && entry.orgId ? <Badge>{orgNames[entry.orgId] ?? entry.orgId}</Badge> : null}
                </p>
                <p className="truncate text-xs text-slate-400">
                  {MODULE_LABELS[entry.module] ?? entry.module} · {auditActionLabel(entry.action)} · {entry.target}
                </p>
              </div>
              <time className="text-xs text-slate-400" dateTime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleString()}</time>
            </li>
          ))}
        </ul>
        <div className="px-4 pb-4">
          <Pagination label="Activity logs" itemLabel="entries" total={shown.length} page={pagination.page}
            pageCount={pagination.pageCount} pageSize={pagination.pageSize} start={pagination.start} end={pagination.end}
            onPageChange={pagination.onPageChange} onPageSizeChange={pagination.onPageSizeChange} />
          {hasMore ? (
            <button type="button" onClick={() => void loadOlder()} disabled={loadingMore}
              className="mt-3 w-full rounded-lg border border-slate-600/50 py-2 text-sm text-teal-200 hover:bg-slate-800 disabled:opacity-50">
              {loadingMore ? 'Loading…' : 'Load older entries'}
            </button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

/** The platform admin's page: every organization plus security events. */
export function AdminAuditLog() {
  return <AuditLog platformAdmin />;
}
