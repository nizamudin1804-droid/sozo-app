import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.SOZO_NO_LISTEN = '1';
const { createApp } = await import('../index.js');

let server;
let baseUrl;

async function req(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

describe('SOZO Full-Stack API & Security Flows', () => {
  before(async () => {
    const appObj = createApp();
    server = appObj.server;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  let newUserToken = '';
  let newUserId = '';
  let alexToken = '';
  let adminToken = '';

  it('health endpoint responds operational', async () => {
    const r = await req('/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.app, 'SOZO');
  });

  it('rejects weak password and registers valid new user', async () => {
    const uniqueSuffix = Date.now().toString().slice(-6);
    const bad = await req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Test User',
        username: `test_${uniqueSuffix}`,
        contact: `test_${uniqueSuffix}@sozo.app`,
        password: 'weak',
        confirmPassword: 'weak',
      }),
    });
    assert.equal(bad.status, 400);

    const good = await req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Test Runner',
        username: `runner_${uniqueSuffix}`,
        contact: `runner_${uniqueSuffix}@sozo.app`,
        password: 'Password1!',
        confirmPassword: 'Password1!',
      }),
    });
    assert.equal(good.status, 201);
    assert.ok(good.body.token);
    assert.equal(good.body.user.role, 'user');
    newUserToken = good.body.token;
    newUserId = good.body.user.id;
  });

  it('logs in seeded Alex user and blocks invalid credentials', async () => {
    const bad = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'alex@sozo.app', password: 'WrongPassword1!' }),
    });
    assert.equal(bad.status, 401);

    const good = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'alex@sozo.app', password: 'Sozo@1234', rememberMe: true }),
    });
    assert.equal(good.status, 200);
    assert.equal(good.body.user.username, 'alexmercer');
    alexToken = good.body.token;
  });

  it('supports forgot-password and reset-password flow', async () => {
    const forgot = await req('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'alex@sozo.app' }),
    });
    assert.equal(forgot.status, 200);
    assert.ok(forgot.body.devResetCode);

    const reset = await req('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        identifier: 'alex@sozo.app',
        code: forgot.body.devResetCode,
        newPassword: 'Sozo@1234',
      }),
    });
    assert.equal(reset.status, 200);
  });

  it('searches people, opens conversation, and sends real-time message', async () => {
    const search = await req('/api/users?q=emma', {
      headers: { Authorization: `Bearer ${alexToken}` },
    });
    assert.equal(search.status, 200);
    assert.ok(search.body.users.some((u) => u.username === 'emmabrown'));

    const openConv = await req('/api/chats', {
      method: 'POST',
      headers: { Authorization: `Bearer ${alexToken}` },
      body: JSON.stringify({ peerId: newUserId }),
    });
    assert.ok([200, 201].includes(openConv.status));
    const convId = openConv.body.conversationId;

    const send = await req(`/api/chats/${convId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alexToken}` },
      body: JSON.stringify({ type: 'text', content: 'Hello from automated test ⚡' }),
    });
    assert.equal(send.status, 201);
    assert.equal(send.body.message.content, 'Hello from automated test ⚡');

    const history = await req(`/api/chats/${convId}/messages`, {
      headers: { Authorization: `Bearer ${newUserToken}` },
    });
    assert.equal(history.status, 200);
    assert.equal(history.body.messages.length, 1);
  });

  it('enforces blocking and allows reporting', async () => {
    const block = await req(`/api/users/${newUserId}/block`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alexToken}` },
    });
    assert.equal(block.status, 200);

    const openConv = await req('/api/chats', {
      method: 'POST',
      headers: { Authorization: `Bearer ${alexToken}` },
      body: JSON.stringify({ peerId: newUserId }),
    });
    const blockedSend = await req(`/api/chats/${openConv.body.conversationId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newUserToken}` },
      body: JSON.stringify({ type: 'text', content: 'Should be blocked' }),
    });
    assert.equal(blockedSend.status, 403);

    await req(`/api/users/${newUserId}/block`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${alexToken}` },
    });

    const report = await req('/api/users/report', {
      method: 'POST',
      headers: { Authorization: `Bearer ${alexToken}` },
      body: JSON.stringify({ reportedUserId: newUserId, reason: 'Automated safety check' }),
    });
    assert.equal(report.status, 201);
  });

  it('enforces role-based access control on Admin Dashboard routes', async () => {
    const denied = await req('/api/admin/stats', {
      headers: { Authorization: `Bearer ${alexToken}` },
    });
    assert.equal(denied.status, 403);

    const adminLogin = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'admin@sozo.app', password: 'Admin@1234' }),
    });
    assert.equal(adminLogin.status, 200);
    adminToken = adminLogin.body.token;

    const stats = await req('/api/admin/stats', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(stats.status, 200);
    assert.ok(stats.body.stats.totalUsers >= 9);

    // Cleanup test user via admin delete endpoint
    const del = await req(`/api/admin/users/${newUserId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(del.status, 200);
  });
});
