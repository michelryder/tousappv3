import type { Server as HttpServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createRedisDuplicate, isRedisReady } from './redis.ts';
import { socketJoinSchema, socketMessageSchema, socketTypingSchema } from './schemas.ts';
import { findSessionByToken, loadDb, saveDb } from './store.ts';
import { getPrisma } from './prisma.ts';
import { isPostgresReady } from './postgres.ts';
import { decryptMessage, encryptMessage } from './messageCrypto.ts';
import type { ChatMessage } from '../../shared/types.ts';

function getAllowedOrigins(): string[] {
  return (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0 && o !== '*');
}

function nowShortAr(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function attachRealtimeServer(httpServer: HttpServer): SocketIOServer {
  const allowedOrigins = getAllowedOrigins();

  const io = new SocketIOServer(httpServer, {
    // WebSocket-only transport as required by architecture (no long-polling)
    transports: ['websocket'],
    cors: {
      origin: allowedOrigins.length > 0 ? allowedOrigins : false,
      methods: ['GET', 'POST'],
      credentials: false,
    },
    maxHttpBufferSize: 1_000_000,
    pingInterval: 25_000,
    pingTimeout: 20_000,
  });

  // Wire Redis adapter for horizontal scaling across nodes (Upstash / Docker Redis)
  if (isRedisReady()) {
    const pubClient = createRedisDuplicate();
    const subClient = createRedisDuplicate();
    if (pubClient && subClient) {
      Promise.all([pubClient.connect(), subClient.connect()])
        .then(() => {
          io.adapter(createAdapter(pubClient, subClient));
        })
        .catch(() => {
          pubClient.disconnect();
          subClient.disconnect();
          console.warn('[realtime] Redis adapter unavailable — running single-node adapter.');
        });
    }
  }

  // Authenticate every WebSocket handshake with SHA-256 backed Bearer session token
  io.use((socket, next) => {
    const authToken =
      typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token
        : undefined;
    const header = socket.handshake.headers.authorization;
    const bearerToken =
      authToken ||
      (header && header.startsWith('Bearer ') ? header.slice(7).trim() : undefined);

    const db = loadDb();
    const session = findSessionByToken(db, bearerToken);
    if (!session || session.role !== 'user' || !session.userId) {
      next(new Error('Sesión inválida para chat en tiempo real.'));
      return;
    }

    socket.data.userId = session.userId;
    socket.data.email = session.email;
    next();
  });

  io.on('connection', (socket) => {
    const userId = String(socket.data.userId || '');
    socket.join(`user:${userId}`);

    socket.on('chat:join', async (payload, ack) => {
      try {
      const parsed = socketJoinSchema.safeParse(payload);
      if (!parsed.success) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Sala de chat inválida.' });
        return;
      }
      const userId = String(socket.data.userId || '');
      if (!isPostgresReady()) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Base de datos no disponible.' });
        return;
      }
      const isMember = Boolean(await getPrisma().conversationMember.findUnique({
            where: { chatId_userId: { chatId: parsed.data.chatId, userId } },
            select: { id: true },
          }));
      if (!isMember) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Conversación no encontrada.' });
        return;
      }
      socket.join(`chat:${parsed.data.chatId}`);
      if (typeof ack === 'function') ack({ ok: true, chatId: parsed.data.chatId });
      } catch {
        if (typeof ack === 'function') ack({ ok: false, error: 'No se pudo abrir la conversación.' });
      }
    });

    socket.on('chat:typing', (payload) => {
      const parsed = socketTypingSchema.safeParse(payload);
      if (!parsed.success) return;
      if (!socket.rooms.has(`chat:${parsed.data.chatId}`)) return;
      socket.to(`chat:${parsed.data.chatId}`).emit('chat:typing', {
        chatId: parsed.data.chatId,
        userId,
        typing: parsed.data.typing,
      });
    });

    socket.on('chat:message', async (payload, ack) => {
      try {
      const parsed = socketMessageSchema.safeParse(payload);
      if (!parsed.success) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Mensaje inválido.' });
        return;
      }

      const { chatId, clientTempId, text } = parsed.data;
      if (!socket.rooms.has(`chat:${chatId}`)) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Unite a la conversación antes de enviar mensajes.' });
        return;
      }

      if (!isPostgresReady()) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Base de datos no disponible.' });
        return;
      }
      const db = loadDb();
      const prisma = getPrisma();
      const persistedChat = await prisma.chatThread.findFirst({
        where: { id: chatId, members: { some: { userId } } },
        select: { id: true },
      });
      if (!persistedChat) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Conversación no encontrada.' });
        return;
      }

      // Idempotency guard: prevent duplicate messages on reconnect/retry
      if (clientTempId) {
        const duplicate = await prisma.message.findUnique({ where: { clientTempId } });
        if (duplicate) {
          if (duplicate.chatId !== chatId || duplicate.senderId !== userId) {
            if (typeof ack === 'function') ack({ ok: false, error: 'Identificador de mensaje inválido.' });
            return;
          }
          if (typeof ack === 'function') {
            ack({
              ok: true,
              message: {
                id: duplicate.id,
                clientTempId,
                sender: 'me',
                senderId: userId,
                text: decryptMessage(duplicate),
                timestamp: duplicate.createdAt.toISOString(),
              },
              deduplicated: true,
            });
          }
          return;
        }
      }

      const author = db.users.find((u) => u.id === userId);
      const encrypted = encryptMessage(text);
      const message: ChatMessage & { senderId?: string } = await prisma.$transaction(async (tx) => {
          const created = await tx.message.create({
            data: {
              chatId,
              senderId: userId,
              senderRole: 'user',
              clientTempId,
              ...encrypted,
            },
          });
          await tx.chatThread.update({ where: { id: chatId }, data: { lastMessageAt: created.createdAt } });
          return {
            id: created.id,
            clientTempId: created.clientTempId || undefined,
            sender: 'me',
            senderId: userId,
            senderName: author?.name || 'Usuario',
            text,
            timestamp: created.createdAt.toISOString(),
          };
        });

      io.to(`chat:${chatId}`).emit('chat:message', { chatId, message });
      if (typeof ack === 'function') ack({ ok: true, message });
      } catch {
        if (typeof ack === 'function') ack({ ok: false, error: 'No se pudo guardar el mensaje.' });
      }
    });
  });

  return io;
}
