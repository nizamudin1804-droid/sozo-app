# SOZO — Connect Instantly

A complete, real-time, dark-mode messaging web application built with **React + TypeScript + Tailwind CSS**, **Node.js + Express**, **Socket.IO**, and **SQLite (`node:sqlite`)**.

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Run development mode (Vite client + Node/Socket.IO server)
npm run dev

# Or build & run in production mode
npm run build
npm start
```

Open `http://localhost:5173` (dev) or `http://localhost:3001` (production).

## Demo Accounts

- **Standard User:** `alex@sozo.app` / `Sozo@1234`
- **Admin User:** `admin@sozo.app` / `Admin@1234`

## Features Implemented

- **Splash, Login, Sign Up & Password Reset:** Animated SOZO logo & digital wave splash, JWT auth with HTTP-only cookies, `bcryptjs` password hashing, live username availability check, avatar upload, and 6-digit password recovery.
- **Real-Time Messaging & Search:** Live Socket.IO delivery, typing indicators, read/delivered receipts, date separators, emojis, image lightbox, video/file attachments, and voice message recording/playback.
- **Calls, People, Profile & Notifications:** Voice/Video call modal with call history logging, People directory with search/online filters, Profile management (edit profile, privacy, notifications, blocked users, password change), and live unread notifications drawer.
- **Protected Admin Dashboard (`/admin`):** Role-based admin analytics (Total Users, Online Users, Total Messages, Reports, Banned Users), user moderation (edit, ban/unban, delete), message moderation, safety report actions, broadcast notifications, and platform settings.

## Running Automated Tests

```bash
npm test
```
