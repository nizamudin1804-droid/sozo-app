import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { Server as SocketIOServer } from 'socket.io';
import db, { initDatabase } from './db.js';
import { verifyToken } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import chatRoutes from './routes/chats.js';
import callRoutes from './routes/calls.js';
import notificationRoutes from './routes/notifications.js';
import adminRoutes from './routes/admin.js';

initDatabase();

export function createApp() {
  const app = express();
  const server = http.createServer(app);

  const io = new SocketIOServer(server, {
    cors: {
      origin: true,
      credentials: true,
    },
  });

  app.set('io', io);
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Rate limiting for auth & API security
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again shortly.' },
  });

  app.use('/api/auth', authLimiter, authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/chats', chatRoutes);
  app.use('/api/calls', callRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/admin', adminRoutes);

  // Serve uploaded files safely
  const uploadDir = process.env.SOZO_UPLOAD_DIR
    ? path.resolve(process.env.SOZO_UPLOAD_DIR)
    : path.resolve(process.cwd(), 'server', 'uploads');
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
  app.use('/uploads', express.static(uploadDir));

  // Public avatars
  const publicDir = path.resolve(process.cwd(), 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
  }

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, app: 'SOZO', status: 'operational' });
  });

  // Production build static serving
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Multer & global error handler
  app.use((err, _req, res, _next) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Request failed' });
    }
  });

  // Socket.IO presence, messaging rooms, typing, and call signaling
  const onlineSockets = new Map(); // userId -> Set<socketId>

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Unauthorized'));
      const payload = verifyToken(token);
      const user = db.prepare('SELECT id, status, role FROM users WHERE id = ?').get(payload.sub);
      if (!user || user.status === 'banned') return next(new Error('Forbidden'));
      socket.userId = user.id;
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.userId;
    socket.join(`user:${userId}`);

    if (!onlineSockets.has(userId)) onlineSockets.set(userId, new Set());
    onlineSockets.get(userId).add(socket.id);

    db.prepare('UPDATE users SET is_online = 1, last_seen = ? WHERE id = ?').run(new Date().toISOString(), userId);
    io.emit('presence:update', { userId, isOnline: true, lastSeen: new Date().toISOString() });

    // Join user's existing conversations
    const convs = db.prepare('SELECT conversation_id FROM conversation_participants WHERE user_id = ?').all(userId);
    for (const c of convs) {
      socket.join(`conv:${c.conversation_id}`);
    }

    socket.on('conversation:join', (convId) => {
      const member = db
        .prepare('SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ?')
        .get(convId, userId);
      if (member) socket.join(`conv:${convId}`);
    });

    socket.on('typing:start', ({ conversationId }) => {
      socket.to(`conv:${conversationId}`).emit('typing:update', { conversationId, userId, isTyping: true });
    });

    socket.on('typing:stop', ({ conversationId }) => {
      socket.to(`conv:${conversationId}`).emit('typing:update', { conversationId, userId, isTyping: false });
    });

    socket.on('call:invite', ({ calleeId, type, caller }) => {
      io.to(`user:${calleeId}`).emit('call:incoming', { calleeId, type, caller });
    });

    socket.on('call:end', ({ peerId }) => {
      if (peerId) io.to(`user:${peerId}`).emit('call:ended', { by: userId });
    });

    socket.on('disconnect', () => {
      const set = onlineSockets.get(userId);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) {
          onlineSockets.delete(userId);
          const now = new Date().toISOString();
          db.prepare('UPDATE users SET is_online = 0, last_seen = ? WHERE id = ?').run(now, userId);
          io.emit('presence:update', { userId, isOnline: false, lastSeen: now });
        }
      }
    });
  });

  return { app, server, io };
}

// Start server directly when not imported by tests
if (process.env.SOZO_NO_LISTEN !== '1') {
  const PORT = Number(process.env.PORT || 3001);
  const { server } = createApp();
  server.listen(PORT, () => {
    console.log(`SOZO server listening on http://localhost:${PORT}`);
  });
}
