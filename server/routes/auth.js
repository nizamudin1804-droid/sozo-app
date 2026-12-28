import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import db from '../db.js';
import { requireAuth, sanitizeUser, signToken } from '../middleware/auth.js';
import { avatarUpload } from '../middleware/upload.js';
import {
  isValidEmail,
  isValidPhone,
  isValidUsername,
  normalizePhone,
  sanitizeText,
  validatePasswordStrength,
} from '../utils/validation.js';

const router = express.Router();

const COOKIE_OPTIONS = (rememberMe) => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  maxAge: rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000,
});

// Check username availability live
router.get('/check-username', (req, res) => {
  const username = String(req.query.username || '').trim().toLowerCase();
  if (!isValidUsername(username)) {
    return res.json({ available: false, reason: '3-24 chars: letters, numbers, underscores only' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  return res.json({ available: !existing });
});

// Register new user
router.post('/register', avatarUpload.single('avatar'), (req, res) => {
  try {
    const setting = db.prepare("SELECT value FROM app_settings WHERE key = 'registration_enabled'").get();
    if (setting && setting.value === 'false') {
      return res.status(403).json({ error: 'New registrations are currently paused by admin' });
    }

    const fullName = sanitizeText(req.body.fullName, 60);
    const username = sanitizeText(req.body.username, 30).toLowerCase().replace(/^@/, '');
    const contact = sanitizeText(req.body.contact || req.body.emailOrPhone, 100);
    const password = String(req.body.password || '');
    const confirmPassword = String(req.body.confirmPassword || '');

    if (!fullName || fullName.length < 2) {
      return res.status(400).json({ error: 'Full name must be at least 2 characters' });
    }
    if (!isValidUsername(username)) {
      return res.status(400).json({ error: 'Username must be 3-24 characters (letters, numbers, underscores)' });
    }

    let email = null;
    let phone = null;
    if (isValidEmail(contact)) {
      email = contact.toLowerCase();
    } else if (isValidPhone(contact)) {
      phone = normalizePhone(contact);
    } else {
      return res.status(400).json({ error: 'Enter a valid email address or phone number (e.g. +14155550100)' });
    }

    const pwdError = validatePasswordStrength(password);
    if (pwdError) {
      return res.status(400).json({ error: pwdError });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match' });
    }

    const existingUsername = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existingUsername) {
      return res.status(409).json({ error: 'Username is already taken' });
    }

    if (email) {
      const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existingEmail) {
        return res.status(409).json({ error: 'An account with this email already exists' });
      }
    }
    if (phone) {
      const existingPhone = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
      if (existingPhone) {
        return res.status(409).json({ error: 'An account with this phone number already exists' });
      }
    }

    const avatarUrl = req.file ? `/uploads/${req.file.filename}` : '';
    const passwordHash = bcrypt.hashSync(password, 12);
    const id = `u-${uuidv4().slice(0, 12)}`;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO users (id, full_name, username, email, phone, password_hash, avatar_url, bio, role, status, is_online, last_seen, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', 'active', 1, ?, ?)
    `).run(id, fullName, username, email, phone, passwordHash, avatarUrl, 'Hey there! I am using SOZO.', now, now);

    // Welcome notification
    db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, body, actor_id, link_id, is_read, created_at)
      VALUES (?, ?, 'system', 'Welcome to SOZO ⚡', 'Your account is protected and ready. Connect instantly!', '', 'people', 0, ?)
    `).run(uuidv4(), id, now);

    const newUser = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const token = signToken(newUser, true);
    res.cookie('sozo_token', token, COOKIE_OPTIONS(true));

    return res.status(201).json({
      token,
      user: sanitizeUser(newUser),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Registration failed' });
  }
});

// Login with email or phone
router.post('/login', (req, res) => {
  try {
    const identifier = sanitizeText(req.body.identifier || req.body.emailOrPhone, 100);
    const password = String(req.body.password || '');
    const rememberMe = Boolean(req.body.rememberMe);

    if (!identifier || !password) {
      return res.status(400).json({ error: 'Email/phone and password are required' });
    }

    let user = null;
    if (isValidEmail(identifier)) {
      user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(identifier.toLowerCase());
    } else if (isValidPhone(identifier)) {
      user = db.prepare('SELECT * FROM users WHERE phone = ?').get(normalizePhone(identifier));
    } else {
      user = db.prepare('SELECT * FROM users WHERE LOWER(username) = ?').get(identifier.toLowerCase().replace(/^@/, ''));
    }

    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials. Please check your details and try again.' });
    }

    if (user.status === 'banned') {
      return res.status(403).json({
        error: `Account suspended: ${user.ban_reason || 'Violation of terms'}`,
      });
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE users SET is_online = 1, last_seen = ? WHERE id = ?').run(now, user.id);

    // Record login security notification
    db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, body, actor_id, link_id, is_read, created_at)
      VALUES (?, ?, 'security', 'New sign-in activity', 'Signed in to your SOZO account just now.', '', 'profile', 0, ?)
    `).run(uuidv4(), user.id, now);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    const token = signToken(updated, rememberMe);
    res.cookie('sozo_token', token, COOKIE_OPTIONS(rememberMe));

    return res.json({
      token,
      user: sanitizeUser(updated),
    });
  } catch (err) {
    return res.status(500).json({ error: 'Login failed' });
  }
});

// Logout
router.post('/logout', (req, res) => {
  res.clearCookie('sozo_token');
  return res.json({ ok: true });
});

// Current authenticated user
router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: sanitizeUser(req.user) });
});

// Forgot password: issue 6-digit verification code
router.post('/forgot-password', (req, res) => {
  try {
    const identifier = sanitizeText(req.body.identifier || req.body.emailOrPhone, 100);
    if (!identifier) {
      return res.status(400).json({ error: 'Please enter your email or phone number' });
    }

    let user = null;
    if (isValidEmail(identifier)) {
      user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(identifier.toLowerCase());
    } else if (isValidPhone(identifier)) {
      user = db.prepare('SELECT * FROM users WHERE phone = ?').get(normalizePhone(identifier));
    }

    if (!user) {
      return res.status(404).json({ error: 'No SOZO account found matching that email or phone' });
    }

    const code = String(crypto.randomInt(100000, 999999));
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const now = Date.now();
    const expiresAt = new Date(now + 15 * 60 * 1000).toISOString();

    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    db.prepare(`
      INSERT INTO password_resets (id, user_id, code_hash, expires_at, used, created_at)
      VALUES (?, ?, ?, ?, 0, ?)
    `).run(uuidv4(), user.id, codeHash, expiresAt, new Date(now).toISOString());

    // Return devResetCode for local interactive verification without external SMTP
    return res.json({
      message: 'A 6-digit verification code has been issued (expires in 15 minutes).',
      devResetCode: code,
    });
  } catch {
    return res.status(500).json({ error: 'Could not process password reset request' });
  }
});

// Reset password using 6-digit verification code
router.post('/reset-password', (req, res) => {
  try {
    const identifier = sanitizeText(req.body.identifier || req.body.emailOrPhone, 100);
    const code = String(req.body.code || '').trim();
    const newPassword = String(req.body.newPassword || '');

    const pwdError = validatePasswordStrength(newPassword);
    if (pwdError) {
      return res.status(400).json({ error: pwdError });
    }

    let user = null;
    if (isValidEmail(identifier)) {
      user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(identifier.toLowerCase());
    } else if (isValidPhone(identifier)) {
      user = db.prepare('SELECT * FROM users WHERE phone = ?').get(normalizePhone(identifier));
    }

    if (!user) {
      return res.status(404).json({ error: 'Account not found' });
    }

    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const resetRow = db.prepare(`
      SELECT * FROM password_resets
      WHERE user_id = ? AND code_hash = ? AND used = 0
      ORDER BY created_at DESC LIMIT 1
    `).get(user.id, codeHash);

    if (!resetRow || new Date(resetRow.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Invalid or expired reset code' });
    }

    const passwordHash = bcrypt.hashSync(newPassword, 12);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, user.id);
    db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(resetRow.id);

    return res.json({ message: 'Password reset successfully. You can now log in.' });
  } catch {
    return res.status(500).json({ error: 'Failed to reset password' });
  }
});

// Change password while logged in
router.post('/change-password', requireAuth, (req, res) => {
  try {
    const currentPassword = String(req.body.currentPassword || '');
    const newPassword = String(req.body.newPassword || '');

    if (!bcrypt.compareSync(currentPassword, req.user.password_hash)) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }
    const pwdError = validatePasswordStrength(newPassword);
    if (pwdError) {
      return res.status(400).json({ error: pwdError });
    }

    const passwordHash = bcrypt.hashSync(newPassword, 12);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, req.user.id);

    db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, body, actor_id, link_id, is_read, created_at)
      VALUES (?, ?, 'security', 'Password updated', 'Your SOZO password was changed successfully.', '', 'profile', 0, ?)
    `).run(uuidv4(), req.user.id, new Date().toISOString());

    return res.json({ message: 'Password updated successfully' });
  } catch {
    return res.status(500).json({ error: 'Failed to update password' });
  }
});

export default router;
