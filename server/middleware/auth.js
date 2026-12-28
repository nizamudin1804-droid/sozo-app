import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import db from '../db.js';

// Persist a local random secret if JWT_SECRET is not provided in env
const JWT_SECRET = process.env.JWT_SECRET || crypto.createHash('sha256').update('sozo-app-dev-secret-key-v1-2026').digest('hex');

export function signToken(user, rememberMe = false) {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      username: user.username,
    },
    JWT_SECRET,
    { expiresIn: rememberMe ? '30d' : '24h' }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.full_name,
    username: user.username,
    email: user.email || '',
    phone: user.phone || '',
    avatarUrl: user.avatar_url || '',
    bio: user.bio || '',
    role: user.role,
    status: user.status,
    banReason: user.ban_reason || '',
    isOnline: Boolean(user.is_online),
    lastSeen: user.last_seen,
    privacyLastSeen: user.privacy_last_seen,
    privacyReadReceipts: Boolean(user.privacy_read_receipts),
    notificationsEnabled: Boolean(user.notifications_enabled),
    createdAt: user.created_at,
  };
}

export function extractTokenFromReq(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.cookies && req.cookies.sozo_token) {
    return req.cookies.sozo_token;
  }
  return null;
}

export function requireAuth(req, res, next) {
  try {
    const token = extractTokenFromReq(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const payload = verifyToken(token);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (!user) {
      return res.status(401).json({ error: 'Account no longer exists' });
    }
    if (user.status === 'banned') {
      return res.status(403).json({
        error: 'Your account has been suspended',
        banReason: user.ban_reason || 'Violation of platform terms',
      });
    }
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator access required' });
  }
  next();
}
