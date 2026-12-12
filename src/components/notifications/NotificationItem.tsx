import { AlertCircle, AlertTriangle, Bell, CalendarClock, Cpu, FileBarChart, ShieldAlert, Users, Activity, type LucideIcon } from 'lucide-react';
import type { InboxNotification, InboxType } from '../../services/notificationsService';

const ICONS: Record<InboxType, LucideIcon> = {
  alert: AlertTriangle,
  reminder: CalendarClock,
  activity: Activity,
  team: Users,
  device: Cpu,
  security: ShieldAlert,
  report: FileBarChart,
};

export const TYPE_LABELS: Record<InboxType, string> = {
  alert: 'Alert',
  reminder: 'Reminder',
  activity: 'Activity',
  team: 'Team',
  device: 'Device',
  security: 'Security',
  report: 'Report',
};

function NotificationIcon({ item, className }: { item: InboxNotification; className: string }) {
  if (item.severity === 'critical') return <AlertCircle className={className} aria-hidden="true" />;
  const Icon = ICONS[item.type] ?? Bell;
  return <Icon className={className} aria-hidden="true" />;
}

function tone(item: InboxNotification) {
  if (item.severity === 'critical') return 'text-rose-300';
  if (item.severity === 'warning') return 'text-amber-300';
  return 'text-teal-300';
}

/** One inbox row: open on click; a separate button toggles read / unread. */
export default function NotificationItem({
  item, onOpen, onToggleRead, compact = false,
}: {
  item: InboxNotification;
  onOpen: () => void;
  onToggleRead: () => void;
  compact?: boolean;
}) {
  return (
    <li className={`flex items-start gap-3 border-b border-slate-600/25 px-4 py-3 ${item.read ? '' : 'bg-teal-500/5'}`}>
      <NotificationIcon item={item} className={`mt-0.5 h-4 w-4 flex-shrink-0 ${tone(item)}`} />
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 rounded text-left focus-visible:outline-2 focus-visible:outline-teal-300">
        <p className={`text-sm ${item.read ? 'text-slate-300' : 'font-medium text-white'}`}>{item.title}</p>
        <p className={`mt-0.5 text-xs text-slate-400 ${compact ? 'line-clamp-2' : ''}`}>{item.body}</p>
        <p className="mt-1 text-[11px] text-slate-500">
          {TYPE_LABELS[item.type]} · <time dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleString()}</time>
        </p>
      </button>
      <button
        type="button"
        onClick={onToggleRead}
        aria-label={item.read ? `Mark "${item.title}" unread` : `Mark "${item.title}" read`}
        title={item.read ? 'Mark unread' : 'Mark read'}
        className="mt-1 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-teal-300"
      >
        <span className={`h-2 w-2 rounded-full ${item.read ? 'border border-slate-500' : 'bg-teal-300'}`} />
      </button>
    </li>
  );
}
