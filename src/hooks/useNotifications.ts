import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase';
import { markAlertRead } from '../services/alertRecordsService';
import {
  markAllNotificationsRead,
  setNotificationRead,
  subscribeToNotifications,
  subscribeToUnreadCount,
  type InboxNotification,
} from '../services/notificationsService';
import { requestTankFocus } from '../services/tankFocus';

function useUid() {
  const [uid, setUid] = useState(() => auth.currentUser?.uid ?? '');
  useEffect(() => onAuthStateChanged(auth, (user) => setUid(user?.uid ?? '')), []);
  return uid;
}

/** Live inbox for the signed-in user: the newest `max` items and the unread count. */
export function useNotifications(max = 20) {
  const uid = useUid();
  const [items, setItems] = useState<InboxNotification[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!uid) return;
    const stopList = subscribeToNotifications(uid, max, (next) => { setItems(next); setError(''); },
      (err) => setError(err.message || 'Notifications could not be loaded.'));
    const stopCount = subscribeToUnreadCount(uid, setUnread);
    return () => {
      stopList();
      stopCount();
      setItems(null);
      setUnread(0);
    };
  }, [uid, max]);

  return {
    items,
    unread,
    error,
    setRead: (id: string, read: boolean) => setNotificationRead(id, read).catch((err) => console.warn('Could not update the notification.', err)),
    markAllRead: () => (uid ? markAllNotificationsRead(uid).catch((err) => console.warn('Could not mark all read.', err)) : Promise.resolve()),
  };
}

/** Click: mark read (and its alert, keeping alert isRead in step), focus the tank, open the page. */
export function openNotification(item: InboxNotification, onNavigate?: (page: string) => void) {
  if (!item.read) void setNotificationRead(item.id, true).catch((err) => console.warn('Could not mark read.', err));
  if (item.sourceAlertId) void markAlertRead(item.sourceAlertId).catch(() => undefined);
  if (item.link.aquariumId) requestTankFocus(item.link.aquariumId);
  onNavigate?.(item.link.page);
}
