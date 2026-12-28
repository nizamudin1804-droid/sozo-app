import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import db from '../db.js';
import { requireAuth, sanitizeUser } from '../middleware/auth.js';
import { avatarUpload } from '../middleware/upload.js';
import { isValidEmail, isValidPhone, isValidUsername, normalizePhone, sanitizeText } from '../utils/validation.js';

const router = express.Router();

// Search & list people (contacts, online users, suggested users)
router.get('/', requireAuth, (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    const filter = String(req.query.filter || 'all');

    let sql = `
      SELECT u.*,
        EXISTS(SELECT 1 FROM blocked_users b WHERE b.blocker_id = ? AND b.blocked_id = u.id) as is_blocked_by_me,
        EXISTS(SELECT 1 FROM blocked_users b WHERE b.blocker_id = u.id AND b.blocked_id = ?) as has_blocked_me
      FROM users u
      WHERE u.id != ? AND u.status = 'active' AND u.role != 'admin'
    `;
    const params = [req.user.id, req.user.id, req.user.id];

    if (q) {
      sql += ` AND (LOWER(u.full_name) LIKE ? OR LOWER(u.username) LIKE ? OR LOWER(COALESCE(u.email, '')) LIKE ?)`;
      const like = `%${q}%`;
      params.push(like, like, like);
    }

    if (filter === 'online') {
      sql += ` AND u.is_online = 1`;
    }

    sql += ` ORDER BY u.is_online DESC, u.full_name ASC LIMIT 60`;
    const rows = db.prepare(sql).all(...params);

    const users = rows.map((row) => ({
      ...sanitizeUser(row),
      isBlocked: Boolean(row.is_blocked_by_me),
      hasBlockedMe: Boolean(row.has_blocked_me),
    }));

    return res.json({ users });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load users' });
  }
});

// Blocked users list
router.get('/blocked/list', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT u.*, b.created_at as blocked_at
    FROM blocked_users b
    JOIN users u ON u.id = b.blocked_id
    WHERE b.blocker_id = ?
    ORDER BY b.created_at DESC
  `).all(req.user.id);

  return res.json({
    blockedUsers: rows.map((r) => ({ ...sanitizeUser(r), blockedAt: r.blocked_at })),
  });
});

// Update my profile & preferences
router.put('/me/profile', requireAuth, avatarUpload.single('avatar'), (req, res) => {
  try {
    const fullName = sanitizeText(req.body.fullName, 60) || req.user.full_name;
    const username = req.body.username
      ? sanitizeText(req.body.username, 30).toLowerCase().replace(/^@/, '')
      : req.user.username;
    const bio = req.body.bio !== undefined ? sanitizeText(req.body.bio, 180) : req.user.bio;
    const email = req.body.email !== undefined ? sanitizeText(req.body.email, 100).toLowerCase() : req.user.email;
    const phone = req.body.phone !== undefined ? sanitizeText(req.body.phone, 30) : req.user.phone;

    if (!isValidUsername(username)) {
      return res.status(400).json({ error: 'Invalid username format' });
    }
    if (username !== req.user.username) {
      const taken = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(username, req.user.id);
      if (taken) return res.status(409).json({ error: 'Username is already taken' });
    }

    let finalEmail = req.user.email;
    if (email !== (req.user.email || '')) {
      if (email && !isValidEmail(email)) {
        return res.status(400).json({ error: 'Invalid email address' });
      }
      if (email) {
        const takenEmail = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, req.user.id);
        if (takenEmail) return res.status(409).json({ error: 'Email already in use' });
      }
      finalEmail = email || null;
    }

    let finalPhone = req.user.phone;
    if (phone !== (req.user.phone || '')) {
      if (phone && !isValidPhone(phone)) {
        return res.status(400).json({ error: 'Invalid phone number' });
      }
      const norm = phone ? normalizePhone(phone) : null;
      if (norm) {
        const takenPhone = db.prepare('SELECT id FROM users WHERE phone = ? AND id != ?').get(norm, req.user.id);
        if (takenPhone) return res.status(409).json({ error: 'Phone number already in use' });
      }
      finalPhone = norm;
    }

    const avatarUrl = req.file ? `/uploads/${req.file.filename}` : req.user.avatar_url;

    db.prepare(`
      UPDATE users
      SET full_name = ?, username = ?, bio = ?, email = ?, phone = ?, avatar_url = ?
      WHERE id = ?
    `).run(fullName, username, bio, finalEmail, finalPhone, avatarUrl, req.user.id);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    return res.json({ user: sanitizeUser(updated) });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to update profile' });
  }
});

// Update privacy & notification settings
router.put('/me/settings', requireAuth, (req, res) => {
  const privacyLastSeen = ['everyone', 'contacts', 'nobody'].includes(req.body.privacyLastSeen)
    ? req.body.privacyLastSeen
    : req.user.privacy_last_seen;
  const privacyReadReceipts =
    req.body.privacyReadReceipts !== undefined ? (req.body.privacyReadReceipts ? 1 : 0) : req.user.privacy_read_receipts;
  const notificationsEnabled =
    req.body.notificationsEnabled !== undefined ? (req.body.notificationsEnabled ? 1 : 0) : req.user.notifications_enabled;

  db.prepare(`
    UPDATE users
    SET privacy_last_seen = ?, privacy_read_receipts = ?, notifications_enabled = ?
    WHERE id = ?
  `).run(privacyLastSeen, privacyReadReceipts, notificationsEnabled, req.user.id);

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  return res.json({ user: sanitizeUser(updated) });
});

// Get single user profile
router.get('/:id', requireAuth, (req, res) => {
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const isBlocked = Boolean(
    db.prepare('SELECT 1 FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').get(req.user.id, target.id)
  );
  return res.json({ user: { ...sanitizeUser(target), isBlocked } });
});

// Block a user
router.post('/:id/block', requireAuth, (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot block yourself' });
  }
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });

  db.prepare('INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(
    req.user.id,
    target.id,
    new Date().toISOString()
  );
  return res.json({ ok: true, blocked: true });
});

// Unblock a user
router.delete('/:id/block', requireAuth, (req, res) => {
  db.prepare('DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').run(req.user.id, req.params.id);
  return res.json({ ok: true, blocked: false });
});

// Report a user or message
router.post('/report', requireAuth, (req, res) => {
  const reportedUserId = String(req.body.reportedUserId || '');
  const reportedMessageId = String(req.body.reportedMessageId || '');
  const reason = sanitizeText(req.body.reason, 120);
  const details = sanitizeText(req.body.details, 500);

  if (!reportedUserId || !reason) {
    return res.status(400).json({ error: 'Target user and reason are required' });
  }
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(reportedUserId);
  if (!target) return res.status(404).json({ error: 'Reported user not found' });

  const id = uuidv4();
  db.prepare(`
    INSERT INTO reports (id, reporter_id, reported_user_id, reported_message_id, reason, details, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(id, req.user.id, reportedUserId, reportedMessageId, reason, details, new Date().toISOString());

  return res.status(201).json({ ok: true, reportId: id, message: 'Report submitted to SOZO Safety Team' });
});

export default router;
