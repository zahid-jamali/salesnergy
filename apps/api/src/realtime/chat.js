import { Server } from 'socket.io';
import { createRateLimiter, rateKey } from '../modules/auth/rate-limit.js';

const roomOf = (tenantId, userId) => `t:${tenantId}:user:${userId}`;

export function attachChatRealtime(server, { verify, db, webUrl }) {
  const rate = createRateLimiter(db);
  const origin = new URL(webUrl).origin;
  const io = new Server(server, {
    transports: ['websocket'],
    maxHttpBufferSize: 8192,
    allowRequest: (req, done) => done(null, !req.headers.origin || req.headers.origin === origin),
  });
  io.use(async (socket, next) => {
    try {
      const ip = socket.handshake.address;
      const wait = await rate.hit(rateKey('chat:connect', ip), { max: 120, window: 60, block: 60 });
      if (wait) return next(new Error('Try again shortly.'));
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string' || !/^[A-Za-z0-9._-]{20,2000}$/.test(token))
        return next(new Error('Sign in again.'));
      const auth = await verify(token);
      if (!auth) return next(new Error('Sign in again.'));
      socket.data.auth = auth;
      socket.data.token = token;
      next();
    } catch {
      next(new Error('Chat is temporarily unavailable.'));
    }
  });
  io.on('connection', (socket) => {
    const { tenantId, userId } = socket.data.auth;
    socket.join(roomOf(tenantId, userId));
    // The API performs all client actions. Clients never choose rooms or send messages over the socket.
    socket.onAny(() => socket.disconnect(true));
  });

  return {
    notify(tenantId, userIds) {
      const ids = new Set(
        userIds.flatMap((userId) => [
          ...(io.sockets.adapter.rooms.get(roomOf(tenantId, userId)) ?? []),
        ]),
      );
      for (const id of ids) {
        const socket = io.sockets.sockets.get(id);
        if (!socket) continue;
        // A signal contains no conversation id, sender, message text or other record data.
        Promise.resolve(verify(socket.data.token))
          .then((auth) => {
            if (!auth) socket.disconnect(true);
            else if (auth.chatEnabled) socket.emit('messaging:changed');
          })
          .catch(() => socket.disconnect(true));
      }
    },
    close: () => io.close(),
  };
}
