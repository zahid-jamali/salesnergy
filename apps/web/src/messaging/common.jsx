import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { io } from 'socket.io-client';
import { useAuth } from '../auth/AuthContext.jsx';
import { useUiConfig } from '../ui-config/UiConfigContext.jsx';

export const dataOf = (promise) => promise.then((response) => response.data);

export function useMessaging() {
  const { api, user, status } = useAuth();
  const { config } = useUiConfig();
  const chatHidden = config.hiddenModules.includes('chat');
  const inboxHidden = config.hiddenModules.includes('notifications');
  const query = useQuery({
    queryKey: ['messaging', user?.id, 'availability'],
    queryFn: () => dataOf(api.messagingAvailability()),
    enabled: status === 'signedIn' && (!chatHidden || !inboxHidden),
  });
  return { query, chatHidden, inboxHidden };
}

export function useInbox(enabled) {
  const { api, user } = useAuth();
  return useQuery({
    queryKey: ['messaging', user?.id, 'inbox'],
    queryFn: () => dataOf(api.notifications()),
    enabled,
    refetchInterval: enabled ? 30_000 : false,
  });
}

export function MessagingNav() {
  const { api, user } = useAuth();
  const client = useQueryClient();
  const { query, chatHidden, inboxHidden } = useMessaging();
  const chatEnabled = !chatHidden && query.data?.chat;
  const inboxEnabled = !inboxHidden && query.data?.inbox;
  const enabled = Boolean(chatEnabled || inboxEnabled);
  const inbox = useInbox(Boolean(inboxEnabled));
  const unread = inbox.data?.filter((item) => item.unread).length ?? 0;

  useEffect(() => {
    if (!enabled || !user?.id) return undefined;
    let stopped = false;
    let refreshAttempted = false;
    const socket = io({
      transports: ['websocket'],
      auth: (callback) => callback({ token: api.chatToken() }),
    });
    const invalidate = () => client.invalidateQueries({ queryKey: ['messaging', user.id] });
    async function refreshSocket() {
      if (stopped || refreshAttempted) return;
      refreshAttempted = true;
      try {
        if ((await api.refresh()) && !stopped) socket.connect();
      } catch {
        // The REST queries continue to poll and show access errors.
      }
    }
    socket.on('connect', () => {
      refreshAttempted = false;
      void invalidate();
    });
    socket.on('messaging:changed', invalidate);
    socket.on('connect_error', (error) => {
      if (error.message === 'Sign in again.') void refreshSocket();
    });
    socket.on('disconnect', (reason) => {
      if (reason === 'io server disconnect') void refreshSocket();
    });
    return () => {
      stopped = true;
      socket.disconnect();
    };
  }, [api, client, enabled, user?.id]);

  return (
    <>
      {chatEnabled && <Link to="/chat">Chat</Link>}
      {inboxEnabled && (
        <Link to="/notifications">Notifications{unread > 0 ? ` (${unread})` : ''}</Link>
      )}
    </>
  );
}
