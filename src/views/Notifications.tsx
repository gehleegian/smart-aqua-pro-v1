import { useMemo, useState } from 'react';
import { Bell } from 'lucide-react';
import Pagination from '../components/ui/Pagination';
import StatusMessage from '../components/ui/StatusMessage';
import { Card, CardContent, CardHeader } from '../components/ui/Card';
import NotificationItem, { TYPE_LABELS } from '../components/notifications/NotificationItem';
import { openNotification, useNotifications } from '../hooks/useNotifications';
import { useClientPagination } from '../hooks/useClientPagination';
import type { InboxType } from '../services/notificationsService';

const MAX_LOADED = 500;

/** Task 1C: the full inbox. Live; filter by read state and type; mark read/unread. */
export default function Notifications({ onNavigate }: { onNavigate?: (page: string) => void }) {
  const inbox = useNotifications(MAX_LOADED);
  const [show, setShow] = useState<'all' | 'unread'>('all');
  const [type, setType] = useState<'all' | InboxType>('all');
  const filtered = useMemo(
    () => (inbox.items ?? []).filter((item) => (show === 'all' || !item.read) && (type === 'all' || item.type === type)),
    [inbox.items, show, type]
  );
  const pagination = useClientPagination(filtered, `notifications:${show}:${type}`, 20);

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-lg font-semibold text-white">
          <Bell className="h-5 w-5 text-teal-300" aria-hidden="true" /> Notifications
          {inbox.unread > 0 ? <span className="text-sm font-normal text-slate-400">({inbox.unread > 99 ? '99+' : inbox.unread} unread)</span> : null}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Show" value={show} onChange={(event) => setShow(event.target.value as 'all' | 'unread')}
            className="rounded-lg border border-slate-600/50 bg-slate-900/45 px-3 py-1.5 text-sm text-slate-100">
            <option value="all" className="bg-slate-900">All</option>
            <option value="unread" className="bg-slate-900">Unread</option>
          </select>
          <select aria-label="Filter by type" value={type} onChange={(event) => setType(event.target.value as 'all' | InboxType)}
            className="rounded-lg border border-slate-600/50 bg-slate-900/45 px-3 py-1.5 text-sm text-slate-100">
            <option value="all" className="bg-slate-900">All types</option>
            {(Object.keys(TYPE_LABELS) as InboxType[]).map((key) => <option key={key} value={key} className="bg-slate-900">{TYPE_LABELS[key]}</option>)}
          </select>
          <button type="button" disabled={inbox.unread === 0} onClick={() => void inbox.markAllRead()}
            className="rounded-lg border border-teal-400/40 px-3 py-1.5 text-sm text-teal-200 hover:bg-teal-500/10 disabled:opacity-40">
            Mark all read
          </button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {inbox.error ? <div className="p-6"><StatusMessage variant="error">{inbox.error}</StatusMessage></div> : null}
        {inbox.items === null && !inbox.error ? <p className="px-6 py-4 text-sm text-slate-400">Loading…</p> : null}
        {inbox.items !== null && filtered.length === 0 ? <p className="px-6 py-4 text-sm text-slate-400">No notifications match.</p> : null}
        <ul>
          {pagination.items.map((item) => (
            <NotificationItem
              key={item.id}
              item={item}
              onOpen={() => openNotification(item, onNavigate)}
              onToggleRead={() => void inbox.setRead(item.id, !item.read)}
            />
          ))}
        </ul>
        <div className="px-4 pb-4">
          <Pagination label="Notifications" itemLabel="notifications" total={filtered.length} page={pagination.page}
            pageCount={pagination.pageCount} pageSize={pagination.pageSize} start={pagination.start} end={pagination.end}
            onPageChange={pagination.onPageChange} onPageSizeChange={pagination.onPageSizeChange} />
        </div>
      </CardContent>
    </Card>
  );
}
