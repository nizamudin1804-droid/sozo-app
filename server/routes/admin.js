import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import db from '../db.js';
import { requireAdmin, requireAuth, sanitizeUser } from '../middleware/auth.js';
import { sanitizeText } from '../utils/validation.js';

const router = express.Router();

// Protect every admin route
router.use(requireAuth, requireAdmin);

// Dashboard overview stats
router.get('/stats', (_req, res) => {
  const totalUsers = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
  const onlineUsers = db.prepare("SELECT COUNT(*) as c FROM users WHERE is_online = 1 AND status = 'active'").get().c;
  const totalMessages = db.prepare('SELECT COUNT(*) as c FROM messages').get().c;
  const totalReports = db.prepare("SELECT COUNT(*) as c FROM reports WHERE status = 'pending'").get().c;
  const allReports = db.prepare('SELECT COUNT(*) as c FROM reports').get().c;
  const bannedUsers = db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'banned'").get().c;

  const recentActivity = db.prepare(`
    SELECT m.id, m.type, m.content, m.created_at, u.full_name as sender_name, u.username as sender_username
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    ORDER BY m.created_at DESC
    LIMIT 8
  `).all();

  return res.json({
    stats: {
      totalUsers,
      onlineUsers,
      totalMessages,
      pendingReports: totalReports,
      totalReports: allReports,
      bannedUsers,
    },
    recentActivity,
  });
});

// List/search all users (including banned)
router.get('/users', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const status = String(req.query.status || 'all');

  let sql = 'SELECT * FROM users WHERE 1=1';
  const params = [];

  if (q) {
    sql += " AND (LOWER(full_name) LIKE ? OR LOWER(username) LIKE ? OR LOWER(COALESCE(email, '')) LIKE ? OR COALESCE(phone, '') LIKE ?)";
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (status === 'banned' || status === 'active') {
    sql += ' AND status = ?';
    params.push(status);
  }

  sql += ' ORDER BY created_at DESC';
  const rows = db.prepare(sql).all(...params);
  return res.json({ users: rows.map(sanitizeUser) });
});

// Edit user
router.put('/users/:id', (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const fullName = sanitizeText(req.body.fullName, 60) || target.full_name;
  const role = ['user', 'admin'].includes(req.body.role) ? req.body.role : target.role;
  const bio = req.body.bio !== undefined ? sanitizeText(req.body.bio, 180) : target.bio;

  db.prepare('UPDATE users SET full_name = ?, role = ?, bio = ? WHERE id = ?').run(fullName, role, bio, target.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(target.id);
  return res.json({ user: sanitizeUser(updated) });
});

// Ban user
router.post('/users/:id/ban', (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot ban your own admin account' });
  }
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const reason = sanitizeText(req.body.reason, 200) || 'Violation of SOZO Community Guidelines';
  db.prepare("UPDATE users SET status = 'banned', ban_reason = ?, is_online = 0 WHERE id = ?").run(reason, target.id);

  // Disconnect active sockets of banned user immediately
  const io = req.app.get('io');
  if (io) {
    io.to(`user:${target.id}`).emit('account:banned', { reason });
  }

  return res.json({ ok: true, user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id)) });
});

// Unban user
router.post('/users/:id/unban', (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  db.prepare("UPDATE users SET status = 'active', ban_reason = '' WHERE id = ?").run(target.id);
  return res.json({ ok: true, user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id)) });
});

// Delete user
router.delete('/users/:id', (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'Cannot delete your own admin account' });
  }
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
  return res.json({ ok: true });
});

// Recent messages monitor
router.get('/messages', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  let sql = `
    SELECT m.*, u.full_name as sender_name, u.username as sender_username, u.avatar_url as sender_avatar
    FROM messages m
    JOIN users u ON u.id = m.sender_id
  `;
  const params = [];
  if (q) {
    sql += ' WHERE LOWER(m.content) LIKE ? OR LOWER(u.full_name) LIKE ? OR LOWER(u.username) LIKE ?';
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  sql += ' ORDER BY m.created_at DESC LIMIT 80';

  const rows = db.prepare(sql).all(...params);
  return res.json({ messages: rows });
});

// Delete a message as admin moderation
router.delete('/messages/:id', (req, res) => {
  db.prepare('DELETE FROM messages WHERE id = ?').run(req.params.id);
  return res.json({ ok: true });
});

// List reports
router.get('/reports', (_req, res) => {
  const rows = db.prepare(`
    SELECT
      r.*,
      rep.full_name as reporter_name,
      rep.username as reporter_username,
      tgt.full_name as reported_name,
      tgt.username as reported_username,
      tgt.status as reported_status,
      m.content as reported_message_content
    FROM reports r
    JOIN users rep ON rep.id = r.reporter_id
    JOIN users tgt ON tgt.id = r.reported_user_id
    LEFT JOIN messages m ON m.id = r.reported_message_id
    ORDER BY r.created_at DESC
  `).all();

  return res.json({ reports: rows });
});

// Take action on a report
router.post('/reports/:id/action', (req, res) => {
  const action = String(req.body.action || '');
  const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id);
  if (!report) return res.status(404).json({ error: 'Report not found' });

  if (action === 'ban') {
    db.prepare("UPDATE users SET status = 'banned', ban_reason = ?, is_online = 0 WHERE id = ?").run(
      report.reason,
      report.reported_user_id
    );
    db.prepare("UPDATE reports SET status = 'resolved' WHERE id = ?").run(report.id);
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${report.reported_user_id}`).emit('account:banned', { reason: report.reason });
    }
  } else if (action === 'resolve') {
    db.prepare("UPDATE reports SET status = 'resolved' WHERE id = ?").run(report.id);
  } else if (action === 'dismiss') {
    db.prepare("UPDATE reports SET status = 'dismissed' WHERE id = ?").run(report.id);
  } else {
    return res.status(400).json({ error: 'Invalid report action' });
  }

  return res.json({ ok: true });
});

// Broadcast system notification to all active users
router.post('/notifications/broadcast', (req, res) => {
  const title = sanitizeText(req.body.title, 100);
  const body = sanitizeText(req.body.body, 300);
  if (!title || !body) {
    return res.status(400).json({ error: 'Title and message are required' });
  }

  const users = db.prepare("SELECT id FROM users WHERE status = 'active'").all();
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO notifications (id, user_id, type, title, body, actor_id, link_id, is_read, created_at)
    VALUES (?, ?, 'system', ?, ?, ?, '', 0, ?)
  `);

  const io = req.app.get('io');
  for (const u of users) {
    const id = uuidv4();
    insert.run(id, u.id, title, body, req.user.id, now);
    if (io) {
      io.to(`user:${u.id}`).emit('notification:new', {
        id,
        type: 'system',
        title,
        body,
        actorId: req.user.id,
        linkId: '',
        isRead: false,
        createdAt: now,
      });
    }
  }

  return res.json({ ok: true, deliveredTo: users.length });
});

// Get & update platform settings
router.get('/settings', (_req, res) => {
  const rows = db.prepare('SELECT key, value FROM app_settings').all();
  const settings = {};
  for (const r of rows) settings[r.key] = r.value;
  return res.json({ settings });
});

router.put('/settings', (req, res) => {
  const allowedKeys = ['registration_enabled', 'maintenance_mode', 'max_upload_mb', 'platform_notice'];
  const upsert = db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)');
  for (const key of allowedKeys) {
    if (req.body[key] !== undefined) {
      upsert.run(key, String(req.body[key]).slice(0, 300));
    }
  }
  const rows = db.prepare('SELECT key, value FROM app_settings').all();
  const settings = {};
  for (const r of rows) settings[r.key] = r.value;
  return res.json({ settings });
});

export default router;
