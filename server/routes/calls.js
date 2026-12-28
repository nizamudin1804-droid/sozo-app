import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

// List call history for authenticated user
router.get('/', requireAuth, (req, res) => {
  try {
    const filter = String(req.query.filter || 'all');

    const rows = db.prepare(`
      SELECT
        c.*,
        caller.full_name as caller_name,
        caller.username as caller_username,
        caller.avatar_url as caller_avatar,
        caller.is_online as caller_online,
        callee.full_name as callee_name,
        callee.username as callee_username,
        callee.avatar_url as callee_avatar,
        callee.is_online as callee_online
      FROM calls c
      JOIN users caller ON caller.id = c.caller_id
      JOIN users callee ON callee.id = c.callee_id
      WHERE c.caller_id = ? OR c.callee_id = ?
      ORDER BY c.created_at DESC
      LIMIT 80
    `).all(req.user.id, req.user.id);

    let calls = rows.map((r) => {
      const isOutgoing = r.caller_id === req.user.id;
      const direction = r.status === 'missed' && !isOutgoing ? 'missed' : isOutgoing ? 'outgoing' : 'incoming';
      const peer = isOutgoing
        ? {
            id: r.callee_id,
            fullName: r.callee_name,
            username: r.callee_username,
            avatarUrl: r.callee_avatar || '',
            isOnline: Boolean(r.callee_online),
          }
        : {
            id: r.caller_id,
            fullName: r.caller_name,
            username: r.caller_username,
            avatarUrl: r.caller_avatar || '',
            isOnline: Boolean(r.caller_online),
          };

      return {
        id: r.id,
        type: r.type,
        status: r.status,
        direction,
        durationSec: r.duration_sec,
        createdAt: r.created_at,
        peer,
      };
    });

    if (['incoming', 'outgoing', 'missed'].includes(filter)) {
      calls = calls.filter((c) => c.direction === filter);
    }

    return res.json({ calls });
  } catch {
    return res.status(500).json({ error: 'Failed to load calls' });
  }
});

// Log a new call
router.post('/', requireAuth, (req, res) => {
  try {
    const calleeId = String(req.body.calleeId || '');
    const type = req.body.type === 'video' ? 'video' : 'voice';
    const status = ['completed', 'missed', 'declined', 'ongoing'].includes(req.body.status)
      ? req.body.status
      : 'completed';
    const durationSec = Math.max(0, Number(req.body.durationSec || 0));

    if (!calleeId || calleeId === req.user.id) {
      return res.status(400).json({ error: 'Valid recipient is required' });
    }

    const peer = db.prepare('SELECT id, full_name FROM users WHERE id = ?').get(calleeId);
    if (!peer) return res.status(404).json({ error: 'User not found' });

    const id = uuidv4();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO calls (id, caller_id, callee_id, type, status, duration_sec, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, req.user.id, calleeId, type, status, durationSec, now);

    // Notify callee on missed or incoming call
    if (status === 'missed') {
      const notifId = uuidv4();
      db.prepare(`
        INSERT INTO notifications (id, user_id, type, title, body, actor_id, link_id, is_read, created_at)
        VALUES (?, ?, 'missed_call', ?, ?, ?, 'calls', 0, ?)
      `).run(notifId, calleeId, `Missed ${type} call`, `${req.user.full_name} tried calling you`, req.user.id, now);
    }

    return res.status(201).json({ id, createdAt: now });
  } catch {
    return res.status(500).json({ error: 'Failed to record call' });
  }
});

export default router;
