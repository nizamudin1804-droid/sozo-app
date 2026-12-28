import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import db from '../db.js';
import { requireAuth, sanitizeUser } from '../middleware/auth.js';
import { upload } from '../middleware/upload.js';
import { sanitizeText } from '../utils/validation.js';

const router = express.Router();

function formatMessage(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    type: row.type,
    content: row.content || '',
    mediaUrl: row.media_url || '',
    fileName: row.file_name || '',
    fileSize: row.file_size || 0,
    durationSec: row.duration_sec || 0,
    status: row.status,
    createdAt: row.created_at,
  };
}

// List user's conversations with peer details, last message, and unread count
router.get('/', requireAuth, (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();

    const rows = db.prepare(`
      SELECT
        c.id as conversation_id,
        c.updated_at,
        cp_me.unread_count,
        u.id as peer_id,
        u.full_name as peer_name,
        u.username as peer_username,
        u.avatar_url as peer_avatar,
        u.bio as peer_bio,
        u.email as peer_email,
        u.phone as peer_phone,
        u.is_online as peer_online,
        u.last_seen as peer_last_seen,
        u.status as peer_status,
        EXISTS(SELECT 1 FROM blocked_users b WHERE b.blocker_id = ? AND b.blocked_id = u.id) as is_blocked_by_me,
        EXISTS(SELECT 1 FROM blocked_users b WHERE b.blocker_id = u.id AND b.blocked_id = ?) as has_blocked_me,
        (SELECT m.id FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_msg_id,
        (SELECT m.content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_msg_content,
        (SELECT m.type FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_msg_type,
        (SELECT m.sender_id FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_msg_sender,
        (SELECT m.status FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_msg_status,
        (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_msg_at
      FROM conversation_participants cp_me
      JOIN conversations c ON c.id = cp_me.conversation_id
      JOIN conversation_participants cp_peer ON cp_peer.conversation_id = c.id AND cp_peer.user_id != cp_me.user_id
      JOIN users u ON u.id = cp_peer.user_id
      WHERE cp_me.user_id = ?
      ORDER BY COALESCE(last_msg_at, c.updated_at) DESC
    `).all(req.user.id, req.user.id, req.user.id);

    let conversations = rows.map((r) => ({
      id: r.conversation_id,
      updatedAt: r.last_msg_at || r.updated_at,
      unreadCount: r.unread_count || 0,
      isBlocked: Boolean(r.is_blocked_by_me),
      hasBlockedMe: Boolean(r.has_blocked_me),
      peer: {
        id: r.peer_id,
        fullName: r.peer_name,
        username: r.peer_username,
        avatarUrl: r.peer_avatar || '',
        bio: r.peer_bio || '',
        email: r.peer_email || '',
        phone: r.peer_phone || '',
        isOnline: Boolean(r.peer_online) && !r.is_blocked_by_me && !r.has_blocked_me,
        lastSeen: r.peer_last_seen,
        status: r.peer_status,
      },
      lastMessage: r.last_msg_id
        ? {
            id: r.last_msg_id,
            content: r.last_msg_content || '',
            type: r.last_msg_type,
            senderId: r.last_msg_sender,
            status: r.last_msg_status,
            createdAt: r.last_msg_at,
          }
        : null,
    }));

    if (q) {
      conversations = conversations.filter(
        (c) =>
          c.peer.fullName.toLowerCase().includes(q) ||
          c.peer.username.toLowerCase().includes(q) ||
          (c.lastMessage && c.lastMessage.content.toLowerCase().includes(q))
      );
    }

    return res.json({ conversations });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load conversations' });
  }
});

// Create or get existing 1-to-1 conversation with peerId
router.post('/', requireAuth, (req, res) => {
  try {
    const peerId = String(req.body.peerId || '');
    if (!peerId || peerId === req.user.id) {
      return res.status(400).json({ error: 'Valid recipient user is required' });
    }

    const peer = db.prepare('SELECT * FROM users WHERE id = ? AND status = ?').get(peerId, 'active');
    if (!peer) {
      return res.status(404).json({ error: 'Recipient not found or unavailable' });
    }

    const existing = db.prepare(`
      SELECT cp1.conversation_id as id
      FROM conversation_participants cp1
      JOIN conversation_participants cp2 ON cp1.conversation_id = cp2.conversation_id
      WHERE cp1.user_id = ? AND cp2.user_id = ?
      LIMIT 1
    `).get(req.user.id, peerId);

    if (existing) {
      return res.json({ conversationId: existing.id, peer: sanitizeUser(peer) });
    }

    const convId = `c-${uuidv4().slice(0, 12)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)').run(convId, now, now);
    db.prepare('INSERT INTO conversation_participants (conversation_id, user_id, unread_count, last_read_at) VALUES (?, ?, 0, ?)').run(
      convId,
      req.user.id,
      now
    );
    db.prepare('INSERT INTO conversation_participants (conversation_id, user_id, unread_count, last_read_at) VALUES (?, ?, 0, ?)').run(
      convId,
      peerId,
      now
    );

    return res.status(201).json({ conversationId: convId, peer: sanitizeUser(peer) });
  } catch {
    return res.status(500).json({ error: 'Failed to create conversation' });
  }
});

// Get messages for a conversation and mark incoming as read
router.get('/:id/messages', requireAuth, (req, res) => {
  try {
    const convId = req.params.id;
    const isMember = db
      .prepare('SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ?')
      .get(convId, req.user.id);
    if (!isMember) {
      return res.status(403).json({ error: 'Access denied to this conversation' });
    }

    const rows = db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC')
      .all(convId);

    // Mark unread messages from peer as read
    db.prepare(`
      UPDATE messages SET status = 'read'
      WHERE conversation_id = ? AND sender_id != ? AND status != 'read'
    `).run(convId, req.user.id);
    db.prepare('UPDATE conversation_participants SET unread_count = 0, last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(
      new Date().toISOString(),
      convId,
      req.user.id
    );

    const io = req.app.get('io');
    if (io) {
      io.to(`conv:${convId}`).emit('messages:read', { conversationId: convId, readerId: req.user.id });
    }

    return res.json({ messages: rows.map(formatMessage) });
  } catch {
    return res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

// Mark conversation read explicitly
router.post('/:id/read', requireAuth, (req, res) => {
  const convId = req.params.id;
  const isMember = db
    .prepare('SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ?')
    .get(convId, req.user.id);
  if (!isMember) return res.status(403).json({ error: 'Access denied' });

  db.prepare(`UPDATE messages SET status = 'read' WHERE conversation_id = ? AND sender_id != ? AND status != 'read'`).run(
    convId,
    req.user.id
  );
  db.prepare('UPDATE conversation_participants SET unread_count = 0, last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(
    new Date().toISOString(),
    convId,
    req.user.id
  );

  const io = req.app.get('io');
  if (io) {
    io.to(`conv:${convId}`).emit('messages:read', { conversationId: convId, readerId: req.user.id });
  }
  return res.json({ ok: true });
});

// Send message (supports text + uploaded media: image, video, file, voice)
router.post('/:id/messages', requireAuth, upload.single('file'), (req, res) => {
  try {
    const convId = req.params.id;
    const isMember = db
      .prepare('SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ?')
      .get(convId, req.user.id);
    if (!isMember) {
      return res.status(403).json({ error: 'Access denied to this conversation' });
    }

    const peerRow = db
      .prepare('SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND user_id != ?')
      .get(convId, req.user.id);
    if (!peerRow) {
      return res.status(404).json({ error: 'Conversation peer not found' });
    }

    // Check blocking in either direction
    const blocked = db
      .prepare(
        'SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)'
      )
      .get(req.user.id, peerRow.user_id, peerRow.user_id, req.user.id);
    if (blocked) {
      return res.status(403).json({ error: 'Messages cannot be sent because one user has blocked the other' });
    }

    let type = req.body.type || 'text';
    const content = sanitizeText(req.body.content || '', 4000);
    const durationSec = Number(req.body.durationSec || 0) || 0;
    let mediaUrl = '';
    let fileName = '';
    let fileSize = 0;

    if (req.file) {
      mediaUrl = `/uploads/${req.file.filename}`;
      fileName = req.file.originalname || req.file.filename;
      fileSize = req.file.size || 0;
      const mime = (req.file.mimetype || '').toLowerCase();
      if (type === 'voice' || mime.startsWith('audio/')) {
        type = 'voice';
      } else if (mime.startsWith('image/')) {
        type = 'image';
      } else if (mime.startsWith('video/')) {
        type = 'video';
      } else {
        type = 'file';
      }
    } else if (!content) {
      return res.status(400).json({ error: 'Message content or media attachment is required' });
    }

    if (!['text', 'image', 'video', 'file', 'voice'].includes(type)) {
      type = 'text';
    }

    const peerUser = db.prepare('SELECT is_online, notifications_enabled FROM users WHERE id = ?').get(peerRow.user_id);
    const initialStatus = peerUser && peerUser.is_online ? 'delivered' : 'sent';
    const msgId = uuidv4();
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO messages (id, conversation_id, sender_id, type, content, media_url, file_name, file_size, duration_sec, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(msgId, convId, req.user.id, type, content, mediaUrl, fileName, fileSize, durationSec, initialStatus, now);

    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, convId);
    db.prepare('UPDATE conversation_participants SET unread_count = unread_count + 1 WHERE conversation_id = ? AND user_id = ?').run(
      convId,
      peerRow.user_id
    );

    // Create notification for recipient
    const previewText =
      type === 'text'
        ? content.slice(0, 80)
        : type === 'image'
          ? '📷 Sent a photo'
          : type === 'video'
            ? '🎬 Sent a video'
            : type === 'voice'
              ? '🎤 Sent a voice message'
              : `📎 Sent ${fileName || 'a file'}`;

    const notifId = uuidv4();
    db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, body, actor_id, link_id, is_read, created_at)
      VALUES (?, ?, 'message', ?, ?, ?, ?, 0, ?)
    `).run(notifId, peerRow.user_id, `New message from ${req.user.full_name}`, previewText, req.user.id, convId, now);

    const saved = formatMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId));

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${req.user.id}`).to(`user:${peerRow.user_id}`).emit('message:new', saved);
      io.to(`user:${peerRow.user_id}`).emit('notification:new', {
        id: notifId,
        type: 'message',
        title: `New message from ${req.user.full_name}`,
        body: previewText,
        actorId: req.user.id,
        linkId: convId,
        isRead: false,
        createdAt: now,
      });
    }

    // Interactive seeded-contact smart reply for single-user testing when messaging demo contacts
    const demoBotIds = new Set(['u-emma', 'u-james', 'u-noah', 'u-liam']);
    if (demoBotIds.has(peerRow.user_id) && io) {
      scheduleDemoBotReply(io, convId, peerRow.user_id, req.user.id, content, type);
    }

    return res.status(201).json({ message: saved });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to send message' });
  }
});

function scheduleDemoBotReply(io, convId, botId, userId, incomingText, msgType) {
  const repliesByBot = {
    'u-emma': [
      'Got it! That looks awesome on SOZO ⚡',
      'Love the clean flow — let me review and ping you right back!',
      'Sounds great! See you on the design review shortly ✨',
    ],
    'u-james': [
      'Copy that! Running the WebSocket benchmark right now.',
      'Clean architecture — latency looks rock solid on my side too 🚀',
      'Acknowledged! Let me deploy the patch and verify.',
    ],
    'u-noah': [
      'Nice! Checking out your update now 🎧',
      'Sounds crisp! Just wrapped up the audio pass.',
      'Awesome, let us sync up on a quick call soon!',
    ],
    'u-liam': [
      'Verified and logged! Security posture looks solid 🛡️',
      'Thanks for the heads-up — zero anomalies detected.',
      'On it! Everything is encrypted and passing checks.',
    ],
  };

  setTimeout(() => {
    io.to(`user:${userId}`).emit('typing:update', { conversationId: convId, userId: botId, isTyping: true });
  }, 600);

  setTimeout(() => {
    try {
      const bot = db.prepare('SELECT id, full_name, status FROM users WHERE id = ?').get(botId);
      if (!bot || bot.status !== 'active') return;
      const blocked = db
        .prepare('SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)')
        .get(botId, userId, userId, botId);
      if (blocked) return;

      const options = repliesByBot[botId] || ['Thanks for reaching out on SOZO! ⚡'];
      const replyText =
        msgType !== 'text'
          ? `Received your ${msgType}! Looks great on SOZO ⚡`
          : options[Math.floor(Math.random() * options.length)];

      const msgId = uuidv4();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO messages (id, conversation_id, sender_id, type, content, status, created_at)
        VALUES (?, ?, ?, 'text', ?, 'delivered', ?)
      `).run(msgId, convId, botId, replyText, now);
      db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, convId);
      db.prepare('UPDATE conversation_participants SET unread_count = unread_count + 1 WHERE conversation_id = ? AND user_id = ?').run(
        convId,
        userId
      );

      const saved = formatMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId));
      io.to(`user:${userId}`).emit('typing:update', { conversationId: convId, userId: botId, isTyping: false });
      io.to(`user:${userId}`).emit('message:new', saved);
    } catch {
      // ignore background demo error
    }
  }, 1900);
}

export default router;
