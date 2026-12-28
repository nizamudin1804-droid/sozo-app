import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { ensureSeedAvatars } from './seedAvatars.js';

const DATA_DIR = process.env.SOZO_DATA_DIR
  ? path.resolve(process.env.SOZO_DATA_DIR)
  : path.resolve(process.cwd(), 'server', 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'sozo.db');
const db = new DatabaseSync(DB_PATH);

// Enable WAL mode and foreign keys for reliability and concurrency
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      email TEXT UNIQUE,
      phone TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      avatar_url TEXT DEFAULT '',
      bio TEXT DEFAULT 'Hey there! I am using SOZO.',
      role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'banned')),
      ban_reason TEXT DEFAULT '',
      is_online INTEGER NOT NULL DEFAULT 0,
      last_seen TEXT NOT NULL,
      privacy_last_seen TEXT NOT NULL DEFAULT 'everyone',
      privacy_read_receipts INTEGER NOT NULL DEFAULT 1,
      notifications_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversation_participants (
      conversation_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      unread_count INTEGER NOT NULL DEFAULT 0,
      last_read_at TEXT,
      PRIMARY KEY (conversation_id, user_id),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'text' CHECK(type IN ('text', 'image', 'video', 'file', 'voice')),
      content TEXT DEFAULT '',
      media_url TEXT DEFAULT '',
      file_name TEXT DEFAULT '',
      file_size INTEGER DEFAULT 0,
      duration_sec INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'sent' CHECK(status IN ('sent', 'delivered', 'read')),
      created_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      caller_id TEXT NOT NULL,
      callee_id TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'voice' CHECK(type IN ('voice', 'video')),
      status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('completed', 'missed', 'declined', 'ongoing')),
      duration_sec INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (caller_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (callee_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS blocked_users (
      blocker_id TEXT NOT NULL,
      blocked_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (blocker_id, blocked_id),
      FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      reporter_id TEXT NOT NULL,
      reported_user_id TEXT NOT NULL,
      reported_message_id TEXT DEFAULT '',
      reason TEXT NOT NULL,
      details TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'reviewed', 'resolved', 'dismissed')),
      created_at TEXT NOT NULL,
      FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (reported_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('message', 'contact', 'incoming_call', 'missed_call', 'security', 'system')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      actor_id TEXT DEFAULT '',
      link_id TEXT DEFAULT '',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_conv_time ON messages(conversation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_time ON notifications(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_calls_users ON calls(caller_id, callee_id, created_at);
  `);

  seedInitialData();
}

function seedInitialData() {
  ensureSeedAvatars();
  const countRow = db.prepare('SELECT COUNT(*) as count FROM users').get();
  if (countRow.count > 0) {
    // Reset all online statuses on fresh server boot until socket connects (keep demo bots online)
    db.prepare("UPDATE users SET is_online = 0 WHERE username NOT IN ('emmabrown', 'jamessmith', 'noahjohnson', 'liamdavis')").run();
    return;
  }

  const now = Date.now();
  const iso = (offsetMs = 0) => new Date(now + offsetMs).toISOString();

  const userPassHash = bcrypt.hashSync('Sozo@1234', 10);
  const adminPassHash = bcrypt.hashSync('Admin@1234', 10);

  const users = [
    {
      id: 'u-alex',
      full_name: 'Alex Mercer',
      username: 'alexmercer',
      email: 'alex@sozo.app',
      phone: '+14158902341',
      password_hash: userPassHash,
      avatar_url: '/avatars/alex.svg',
      bio: 'Product Architect & Futuristic Tech Enthusiast ⚡',
      role: 'user',
      status: 'active',
      is_online: 1,
      last_seen: iso(-60_000),
    },
    {
      id: 'u-admin',
      full_name: 'SOZO Admin',
      username: 'sozoadmin',
      email: 'admin@sozo.app',
      phone: '+14158000001',
      password_hash: adminPassHash,
      avatar_url: '/avatars/admin.svg',
      bio: 'Platform Security & Trust Operations',
      role: 'admin',
      status: 'active',
      is_online: 1,
      last_seen: iso(-30_000),
    },
    {
      id: 'u-emma',
      full_name: 'Emma Brown',
      username: 'emmabrown',
      email: 'emma.brown@sozo.app',
      phone: '+14155550142',
      password_hash: userPassHash,
      avatar_url: '/avatars/emma.svg',
      bio: 'UI/UX Designer at Nova Studio ✨ Crafting dark-mode interfaces',
      role: 'user',
      status: 'active',
      is_online: 1,
      last_seen: iso(-10_000),
    },
    {
      id: 'u-james',
      full_name: 'James Smith',
      username: 'jamessmith',
      email: 'james.smith@sozo.app',
      phone: '+14155550189',
      password_hash: userPassHash,
      avatar_url: '/avatars/james.svg',
      bio: 'Distributed Systems Engineer | Coffee & Code',
      role: 'user',
      status: 'active',
      is_online: 1,
      last_seen: iso(-20_000),
    },
    {
      id: 'u-olivia',
      full_name: 'Olivia Wilson',
      username: 'oliviawilson',
      email: 'olivia.wilson@sozo.app',
      phone: '+14155550127',
      password_hash: userPassHash,
      avatar_url: '/avatars/olivia.svg',
      bio: 'Creative Director • San Francisco',
      role: 'user',
      status: 'active',
      is_online: 0,
      last_seen: iso(-7_200_000),
    },
    {
      id: 'u-noah',
      full_name: 'Noah Johnson',
      username: 'noahjohnson',
      email: 'noah.johnson@sozo.app',
      phone: '+14155550164',
      password_hash: userPassHash,
      avatar_url: '/avatars/noah.svg',
      bio: 'Audio Producer & Synth Explorer 🎧',
      role: 'user',
      status: 'active',
      is_online: 1,
      last_seen: iso(-5_000),
    },
    {
      id: 'u-ava',
      full_name: 'Ava Martinez',
      username: 'avamartinez',
      email: 'ava.martinez@sozo.app',
      phone: '+14155550193',
      password_hash: userPassHash,
      avatar_url: '/avatars/ava.svg',
      bio: 'Mobile Developer • Building tomorrow',
      role: 'user',
      status: 'active',
      is_online: 0,
      last_seen: iso(-900_000),
    },
    {
      id: 'u-liam',
      full_name: 'Liam Davis',
      username: 'liamdavis',
      email: 'liam.davis@sozo.app',
      phone: '+14155550175',
      password_hash: userPassHash,
      avatar_url: '/avatars/liam.svg',
      bio: 'Cybersecurity Analyst 🛡️',
      role: 'user',
      status: 'active',
      is_online: 1,
      last_seen: iso(-15_000),
    },
    {
      id: 'u-spammer',
      full_name: 'Marcus Vance',
      username: 'marcusv',
      email: 'marcus.v@example.com',
      phone: '+14155550999',
      password_hash: userPassHash,
      avatar_url: '/avatars/marcus.svg',
      bio: 'Crypto promo links',
      role: 'user',
      status: 'banned',
      ban_reason: 'Repeated unsolicited promotional spam',
      is_online: 0,
      last_seen: iso(-86_400_000),
    },
  ];

  const insertUser = db.prepare(`
    INSERT INTO users (id, full_name, username, email, phone, password_hash, avatar_url, bio, role, status, ban_reason, is_online, last_seen, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const u of users) {
    insertUser.run(
      u.id,
      u.full_name,
      u.username,
      u.email,
      u.phone,
      u.password_hash,
      u.avatar_url,
      u.bio,
      u.role,
      u.status,
      u.ban_reason || '',
      u.is_online,
      u.last_seen,
      iso(-86_400_000 * 7)
    );
  }

  // Seed conversations between Alex and the 6 main contacts
  const convPairs = [
    { id: 'c-emma', peer: 'u-emma', unread: 2, updatedOffset: -120_000 },
    { id: 'c-james', peer: 'u-james', unread: 0, updatedOffset: -1_500_000 },
    { id: 'c-olivia', peer: 'u-olivia', unread: 1, updatedOffset: -3_600_000 },
    { id: 'c-noah', peer: 'u-noah', unread: 3, updatedOffset: -5_400_000 },
    { id: 'c-ava', peer: 'u-ava', unread: 0, updatedOffset: -14_400_000 },
    { id: 'c-liam', peer: 'u-liam', unread: 0, updatedOffset: -43_200_000 },
  ];

  const insertConv = db.prepare('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)');
  const insertPart = db.prepare('INSERT INTO conversation_participants (conversation_id, user_id, unread_count, last_read_at) VALUES (?, ?, ?, ?)');

  for (const cp of convPairs) {
    insertConv.run(cp.id, iso(-86_400_000 * 2), iso(cp.updatedOffset));
    insertPart.run(cp.id, 'u-alex', cp.unread, iso(cp.updatedOffset - 600_000));
    insertPart.run(cp.id, cp.peer, 0, iso(cp.updatedOffset));
  }

  const seedMessages = [
    // Emma Brown
    { id: uuidv4(), conv: 'c-emma', sender: 'u-emma', type: 'text', content: 'Hey Alex! Have you checked the new SOZO interface prototypes? ⚡', status: 'read', offset: -86_000_000 },
    { id: uuidv4(), conv: 'c-emma', sender: 'u-alex', type: 'text', content: 'Yes! The dark navy palette with the electric cyan glow looks super clean.', status: 'read', offset: -85_400_000 },
    { id: uuidv4(), conv: 'c-emma', sender: 'u-emma', type: 'text', content: 'Just pushed the updated onboarding flow and chat bubbles.', status: 'delivered', offset: -180_000 },
    { id: uuidv4(), conv: 'c-emma', sender: 'u-emma', type: 'text', content: 'Are we still on for the design sync at 4 PM? 🚀', status: 'delivered', offset: -120_000 },

    // James Smith
    { id: uuidv4(), conv: 'c-james', sender: 'u-alex', type: 'text', content: 'How is the WebSocket presence engine holding up under load?', status: 'read', offset: -2_400_000 },
    { id: uuidv4(), conv: 'c-james', sender: 'u-james', type: 'text', content: 'Latency is under 18ms across all rooms. Zero dropped packets so far.', status: 'read', offset: -1_500_000 },

    // Olivia Wilson
    { id: uuidv4(), conv: 'c-olivia', sender: 'u-olivia', type: 'text', content: 'Loved the brand guidelines! Can you share the final icon pack when ready?', status: 'delivered', offset: -3_600_000 },

    // Noah Johnson
    { id: uuidv4(), conv: 'c-noah', sender: 'u-noah', type: 'text', content: 'Yo Alex, check out this notification chime I synthesized for SOZO 🎧', status: 'read', offset: -6_000_000 },
    { id: uuidv4(), conv: 'c-noah', sender: 'u-noah', type: 'text', content: 'Crystal clear high-end shimmer without being distracting.', status: 'delivered', offset: -5_600_000 },
    { id: uuidv4(), conv: 'c-noah', sender: 'u-noah', type: 'text', content: 'Let me know what you think!', status: 'delivered', offset: -5_400_000 },

    // Ava Martinez
    { id: uuidv4(), conv: 'c-ava', sender: 'u-ava', type: 'text', content: 'Mobile bottom nav transitions feel silky smooth on iOS Safari.', status: 'read', offset: -15_000_000 },
    { id: uuidv4(), conv: 'c-ava', sender: 'u-alex', type: 'text', content: 'Awesome! Safe-area insets are dialed in perfectly too.', status: 'read', offset: -14_400_000 },

    // Liam Davis
    { id: uuidv4(), conv: 'c-liam', sender: 'u-liam', type: 'text', content: 'Completed the security audit on auth routes and upload MIME checks. All green 🛡️', status: 'read', offset: -43_200_000 },
  ];

  const insertMsg = db.prepare(`
    INSERT INTO messages (id, conversation_id, sender_id, type, content, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const m of seedMessages) {
    insertMsg.run(m.id, m.conv, m.sender, m.type, m.content, m.status, iso(m.offset));
  }

  // Seed Calls
  const seedCalls = [
    { id: uuidv4(), caller: 'u-emma', callee: 'u-alex', type: 'video', status: 'completed', dur: 485, offset: -7_200_000 },
    { id: uuidv4(), caller: 'u-alex', callee: 'u-james', type: 'voice', status: 'completed', dur: 214, offset: -18_000_000 },
    { id: uuidv4(), caller: 'u-noah', callee: 'u-alex', type: 'voice', status: 'missed', dur: 0, offset: -32_000_000 },
    { id: uuidv4(), caller: 'u-alex', callee: 'u-olivia', type: 'video', status: 'declined', dur: 0, offset: -64_000_000 },
    { id: uuidv4(), caller: 'u-liam', callee: 'u-alex', type: 'voice', status: 'completed', dur: 632, offset: -120_000_000 },
  ];
  const insertCall = db.prepare(`
    INSERT INTO calls (id, caller_id, callee_id, type, status, duration_sec, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const c of seedCalls) {
    insertCall.run(c.id, c.caller, c.callee, c.type, c.status, c.dur, iso(c.offset));
  }

  // Seed Notifications
  const seedNotifs = [
    { id: uuidv4(), user: 'u-alex', type: 'message', title: 'New message from Emma Brown', body: 'Are we still on for the design sync at 4 PM? 🚀', actor: 'u-emma', link: 'c-emma', read: 0, offset: -120_000 },
    { id: uuidv4(), user: 'u-alex', type: 'missed_call', title: 'Missed voice call', body: 'Noah Johnson tried calling you', actor: 'u-noah', link: 'calls', read: 0, offset: -32_000_000 },
    { id: uuidv4(), user: 'u-alex', type: 'contact', title: 'New contact joined SOZO', body: 'Ava Martinez is now connected on SOZO', actor: 'u-ava', link: 'people', read: 1, offset: -86_400_000 },
    { id: uuidv4(), user: 'u-alex', type: 'security', title: 'New sign-in detected', body: 'Signed in from Windows Chrome • Session verified', actor: '', link: 'profile', read: 1, offset: -90_000_000 },
  ];
  const insertNotif = db.prepare(`
    INSERT INTO notifications (id, user_id, type, title, body, actor_id, link_id, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const n of seedNotifs) {
    insertNotif.run(n.id, n.user, n.type, n.title, n.body, n.actor, n.link, n.read, iso(n.offset));
  }

  // Seed Reports for Admin Dashboard
  const insertReport = db.prepare(`
    INSERT INTO reports (id, reporter_id, reported_user_id, reported_message_id, reason, details, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertReport.run(
    uuidv4(),
    'u-emma',
    'u-spammer',
    '',
    'Spam / Unsolicited links',
    'Sent repeated suspicious promotional URLs via direct message.',
    'resolved',
    iso(-86_400_000)
  );
  insertReport.run(
    uuidv4(),
    'u-liam',
    'u-noah',
    '',
    'Suspicious account check',
    'Flagged automated audio test message for quick verification.',
    'pending',
    iso(-7_200_000)
  );

  // App Settings
  const insertSetting = db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)');
  insertSetting.run('registration_enabled', 'true');
  insertSetting.run('maintenance_mode', 'false');
  insertSetting.run('max_upload_mb', '25');
  insertSetting.run('platform_notice', 'Welcome to SOZO v1.0 — End-to-End Protected Real-Time Messaging');
}

export default db;
