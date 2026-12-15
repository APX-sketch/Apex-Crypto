// Read-only authenticated change signals. No ledger writes or market polling.
export function createAdminLive({ isAuthorized, heartbeatMs = 25000, coalesceMs = 600 } = {}) {
  const clients = new Set(), pending = new Set();
  let timer = null, revision = 0;
  function close(client) { clients.delete(client); clearInterval(client.heartbeat); if (!client.res.writableEnded) client.res.end(); }
  function write(client, frame) {
    try { if (client.res.destroyed || client.res.writableEnded || !client.authorized()) { close(client); return; }
      // A slow consumer reconnects and obtains current records; never buffer indefinitely.
      if (!client.res.write(frame)) close(client);
    } catch (_) { close(client); }
  }
  function publish(groups = ['all']) {
    if (!clients.size) return;
    for (const group of groups) pending.add(String(group));
    if (timer) return;
    timer = setTimeout(() => {
      timer = null; const groups = [...pending]; pending.clear();
      const frame = 'id: ' + (++revision) + '\nevent: invalidate\ndata: ' + JSON.stringify({ groups }) + '\n\n';
      for (const client of [...clients]) write(client, frame);
    }, coalesceMs); timer.unref?.();
  }
  function stream(req, res) {
    if (clients.size >= 100) return res.status(503).json({ error: 'live_capacity' });
    res.status(200); res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform'); res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.(); req.socket?.setKeepAlive?.(true); res.setTimeout?.(0);
    const client = { res, authorized: () => isAuthorized(req), heartbeat: null }; clients.add(client);
    const cleanup = () => { clients.delete(client); clearInterval(client.heartbeat); };
    res.once('close', cleanup); res.once('error', cleanup);
    client.heartbeat = setInterval(() => write(client, ': heartbeat\n\n'), heartbeatMs); client.heartbeat.unref?.();
    write(client, 'event: ready\ndata: {"groups":["all"]}\n\n');
  }
  function observe(req, res, next) {
    const path = String(req.path || '');
    if (path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      res.once('finish', () => { if (res.statusCode < 400) publish(['all']); });
    }
    next();
  }
  function fileChanged(name) {
    const file = String(name || '');
    const map = {
      'apex-data.json': ['accounts','money','orders','support','notifications'],
      'apex-orders.json': ['orders','money'], 'apex-futures.json': ['orders','money'],
      'apex-ops.json': ['logs','money'], 'apex-security.json': ['security'],
      'apex-orderalerts.json': ['orders'], 'apex-adminalerts.json': ['alerts'],
      'apex-commission.json': ['commission','money'], 'apex-copywallet.json': ['money'],
      'apex-balance-audit.json': ['money'], 'apex-recovery-audit.json': ['recover'],
      'apex-apx.json': ['apx']
    };
    if (map[file]) publish(map[file]);
  }
  function dispose() { clearTimeout(timer); timer = null; pending.clear(); for (const client of [...clients]) close(client); }
  return { publish, stream, observe, fileChanged, dispose, get clientCount() { return clients.size; } };
}
