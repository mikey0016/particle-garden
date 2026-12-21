'use strict';

// Server-Sent Events hub for real-time updates.
// Every browser tab holds one /api/events connection. Global events go to all
// connections; personal events (notifications, orders) only to the owner's
// connections.
class Hub {
  constructor() {
    this.clients = new Map(); // res -> { userId, role }
  }

  add(res, user) {
    this.clients.set(res, { userId: user ? user.id : null, role: user ? user.role : 'guest' });
  }

  remove(res) {
    this.clients.delete(res);
  }

  write(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  }

  broadcast(event, data, except) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [res] of this.clients) {
      if (res === except) continue;
      try { res.write(payload); } catch {}
    }
  }

  toUser(userId, event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [res, info] of this.clients) {
      if (info.userId === userId) {
        try { res.write(payload); } catch {}
      }
    }
  }

  toAdmins(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [res, info] of this.clients) {
      if (info.role === 'admin') {
        try { res.write(payload); } catch {}
      }
    }
  }

  ping() {
    for (const res of this.clients.keys()) {
      try { res.write(': ping\n\n'); } catch {}
    }
  }

  closeAll() {
    for (const res of this.clients.keys()) {
      try { res.end(); } catch {}
    }
    this.clients.clear();
  }
}

module.exports = { Hub };
