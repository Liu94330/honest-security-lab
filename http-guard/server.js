'use strict';

const http = require('node:http');
const { performance } = require('node:perf_hooks');
const { validate, configId, createPolicy } = require('./policy');
const {
  LOOP, HEADER_BYTES, HEADERS, MAX_TARGET, route, localRequest, collect, localAgent, forward
} = require('./transport');

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: LOOP, port, exclusive: true }, () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

function stop(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

// No file serving, redirects, authentication, proxying or reflection of request data.
function exampleUpstream() {
  const server = http.createServer({
    maxHeaderSize: HEADER_BYTES, requestTimeout: 5000, headersTimeout: 5000,
    connectionsCheckingInterval: 500
  }, (req, res) => {
    req.on('error', () => res.destroy());
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8',
        'x-lab-upstream': 'synthetic', 'cache-control': 'no-store', connection: 'close' });
      res.end('OK\n');
    });
    req.resume();
  });
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 1;
  return server;
}

async function startGuard(raw, audit = event => console.log(JSON.stringify(event))) {
  const cfg = validate(raw);
  if (typeof audit !== 'function') throw new TypeError('需要审计回调');
  const digest = configId(cfg);
  const emit = fields => audit(Object.freeze({
    at: new Date().toISOString(), configId: digest, mode: cfg.mode, ...fields
  }));
  const decide = createPolicy(cfg);
  const limits = cfg.limits;
  const fixture = cfg.upstreamPort === 0 ? exampleUpstream() : null;
  const upstreamPort = fixture ? await listen(fixture, 0) : cfg.upstreamPort;
  const agent = localAgent(upstreamPort);
  const timers = new WeakMap();
  const pending = new Set();
  let active = 0;
  let serial = 0;
  let closing = null;

  // One request per socket. Separate, absolute budgets for headers, body,
  // upstream and response flushing. No activity resets the corresponding timer.
  function disarm(socket) {
    clearTimeout(timers.get(socket));
    timers.delete(socket);
  }
  function arm(socket, ms, onTimeout) {
    disarm(socket);
    const timer = setTimeout(onTimeout, ms);
    timer.unref();
    timers.set(socket, timer);
  }
  function early(socket, status, reason) {
    if (socket.destroyed || socket.writableEnded) return;
    emit({ event: 'transport', status, reason });
    disarm(socket);
    socket.end('HTTP/1.1 ' + status + ' ' + http.STATUS_CODES[status] +
      '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    arm(socket, limits.requestMs, () => socket.destroy());
  }

  function handle(req, res, unsupported = false) {
    const socket = req.socket;
    disarm(socket);
    const id = ++serial;
    const started = performance.now();
    let counted = false;
    let finished = false;
    let outgoing;
    let verdict;
    let sent = false;
    const headOnly = req.method === 'HEAD';
    function release() {
      if (counted) {
        counted = false;
        active--;
      }
    }

    // 499 is an audit marker only. Forwarded work may already have taken effect.
    function cancel() {
      finish(499, 'shutdown');
    }

    function finish(status, reason, reply) {
      if (finished) return;
      finished = true;
      pending.delete(cancel);
      disarm(socket);
      if (!reply) outgoing?.destroy();
      emit({
        event: 'request', id, rule: verdict?.rule || 'guard',
        proposed: verdict?.status || 0, used: verdict?.used ?? null,
        retryAfter: verdict?.retryAfter || 0,
        forwarded: sent, upstreamResponded: Boolean(reply),
        status, reason, elapsedMs: Math.round(performance.now() - started)
      });
      if (res.destroyed || socket.destroyed || status === 499) {
        release();
        return;
      }
      arm(socket, limits.requestMs, () => socket.destroy());
      if (reply) {
        res.writeHead(status, reply.headers);
        res.end(reply.bytes);
        return;
      }
      const body = Buffer.from(JSON.stringify({ error: reason, id }) + '\n');
      const headers = {
        connection: 'close', 'content-type': 'application/json; charset=utf-8',
        'content-length': String(body.length), 'cache-control': 'no-store'
      };
      if (status === 429) headers['retry-after'] = String(verdict.retryAfter);
      if (status === 405) headers.allow = cfg.methods.join(', ');
      res.writeHead(status, headers);
      res.end(headOnly ? undefined : body);
    }
    req.on('error', () => finish(400, 'request_stream'));
    res.on('error', () => { if (!finished) finish(499, 'client_closed'); socket.destroy(); });
    res.once('finish', release);
    res.once('close', () => {
      release();
      if (!finished) finish(499, 'client_closed');
    });

    if (unsupported) return finish(417, 'expectation');
    if (req.rawHeaders.length > HEADERS * 2) return finish(431, 'headers');
    if (req.url.length > MAX_TARGET) return finish(414, 'target_length');
    const path = route(req.url);
    if (!path || !localRequest(req)) return finish(400, 'request_format');
    if (active >= limits.maxInFlight) return finish(503, 'busy');
    active++;
    counted = true;
    pending.add(cancel);
    arm(socket, limits.requestMs, () => finish(408, 'body_timeout'));
    collect(req, limits.maxBodyBytes, bytes => {
      if (finished) return;
      // The application policy is charged on complete, admissible inputs only.
      verdict = decide(req.method, path, performance.now());
      if (cfg.mode === 'enforce' && verdict.status) return finish(verdict.status, 'policy');
      arm(socket, limits.upstreamMs, () => finish(504, 'upstream_timeout'));
      try {
        outgoing = forward(agent, upstreamPort, req, bytes, limits.maxResponseBytes,
          (status, headers, data) => finish(status, 'upstream', { headers, bytes: data }),
          reason => finish(502, reason));
        sent = true;
      } catch {
        finish(502, 'upstream_setup');
      }
    }, reason => {
      if (reason === 'size') finish(413, 'body_size');
      else finish(400, 'request_stream');
    });
  }

  const server = http.createServer({
    maxHeaderSize: HEADER_BYTES, insecureHTTPParser: false,
    // The parser can truncate Host at maxHeadersCount before checking it.
    // Handle excess count first, then require one exact local Host in localRequest.
    requireHostHeader: false,
    headersTimeout: 0, requestTimeout: 0, keepAlive: false
  }, handle);
  // Permit one extra parsed field to distinguish excess from exactly-at-limit.
  server.maxHeadersCount = HEADERS + 1;
  server.maxConnections = limits.maxConnections;
  server.maxRequestsPerSocket = 1;
  server.on('connection', socket => {
    arm(socket, limits.requestMs, () => early(socket, 408, 'header_timeout'));
    socket.once('close', () => disarm(socket));
  });
  server.on('checkContinue', (req, res) => handle(req, res, true));
  server.on('checkExpectation', (req, res) => handle(req, res, true));
  server.on('upgrade', (_, socket) => early(socket, 400, 'upgrade_disabled'));
  server.on('connect', (_, socket) => early(socket, 400, 'tunnel_disabled'));
  server.on('clientError', (error, socket) => {
    if (socket.bytesWritten || !socket.writable || error.code === 'ECONNRESET') {
      socket.destroy();
      return;
    }
    early(socket, error.code === 'HPE_HEADER_OVERFLOW' ? 431 : 400, 'parser');
  });
  server.on('drop', () => emit({ event: 'transport', reason: 'connection_limit' }));
  server.on('dropRequest', () => emit({ event: 'transport', status: 503, reason: 'one_per_socket' }));

  let port;
  try {
    port = await listen(server, cfg.listenPort);
    if (port === upstreamPort) throw new Error('监听端口与上游端口不能相同');
    // Only log reviewed fields. A configured route can identify a private service.
    const config = Object.freeze({
      version: cfg.version, methods: cfg.methods, denyPathCount: cfg.denyPaths.length,
      rate: cfg.rate, limits: cfg.limits
    });
    emit({ event: 'start', config, port, upstreamPort, builtIn: Boolean(fixture) });
  } catch (error) {
    agent.destroy();
    await Promise.all([stop(server), stop(fixture)]);
    throw error;
  }

  function close() {
    if (!closing) {
      closing = Promise.all([stop(server), stop(fixture)]).then(() => {
        emit({ event: 'stop', requests: serial });
      });
      // closeAllConnections can resolve before the socket close notifications.
      // Finalize each unanswered request exactly once, before the stop record.
      for (const cancel of pending) cancel();
      agent.destroy();
    }
    return closing;
  }
  return Object.freeze({ port, upstreamPort, configId: digest, close });
}

module.exports = { startGuard };
