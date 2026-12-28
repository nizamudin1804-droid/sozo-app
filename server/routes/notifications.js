import express from 'express';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

// Get user's notifications and unread count
router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT n.*, u.avatar_url as actor_avatar, u.full_name as actor_name
    FROM notifications n
    LEFT JOIN users u ON u.id = n.actor_id
    WHERE n.user_id = ?
    ORDER BY n.created_at DESC
    LIMIT 60
  `).all(req.user.id);

  const unreadCount = rows.filter((r) => !r.is_read).length;

  return res.json({
    unreadCount,
    notifications: rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      body: r.body,
      actorId: r.actor_id || '',
      actorName: r.actor_name || '',
      actorAvatar: r.actor_avatar || '',
      linkId: r.link_id || '',
      isRead: Boolean(r.is_read),
      createdAt: r.created_at,
    })),
  });
});

// Mark single notification read
router.post('/:id/read', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  return res.json({ ok: true });
});

// Mark all notifications read
router.post('/read-all', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user.id);
  return res.json({ ok: true });
});

export default router;
