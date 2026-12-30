'use strict';

// A deliberately small HTTP/1.1 subset. No address is derived from a request.
const http = require('node:http');
const net = require('node:net');
const LOOP = '127.0.0.1';
const HEADER_BYTES = 16 * 1024;
const HEADERS = 96;
const MAX_TARGET = 2048;
const hop = new Set([
  'connection', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate',
  'upgrade', 'transfer-encoding', 'te', 'trailer', 'keep-alive', 'http2-settings',
  'content-length', 'host', 'expect', 'forwarded', 'via', 'x-real-ip',
  'true-client-ip', 'cf-connecting-ip', 'alt-svc', 'refresh'
]);

function filteredHeaders(message) {
  const result = Object.create(null);
  const ignored = new Set(hop);
  for (const token of (message.headers.connection || '').split(',')) {
    ignored.add(token.toLowerCase().trim());
  }
  for (const [key, value] of Object.entries(message.headers)) {
    if (!ignored.has(key) && !key.startsWith('x-forwarded-')) result[key] = value;
  }
  result.connection = 'close';
  return result;
}

// Match only one spelling of a path. Do not decode then re-encode an ambiguous target.
function route(target) {
  if (!target || target.length > MAX_TARGET || /[^\x21-\x7e]|[\\#]/.test(target)) return null;
  const path = target.split('?', 1)[0];
  if (!/^\/[A-Za-z0-9._~/-]*$/.test(path) || path.includes('//') ||
      path.split('/').some(part => part === '.' || part === '..')) return null;
  return path;
}

function authority(port) { return LOOP + ':' + port; }

function localRequest(req) {
  if (req.httpVersion !== '1.1' || req.socket.remoteAddress !== LOOP ||
      req.headersDistinct.host?.length !== 1 ||
      req.headers.host !== authority(req.socket.localPort)) return false;
  // The demo is not a cross-origin API. Only local test clients may send it requests.
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== 'http://' + req.headers.host) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (req.headers['transfer-encoding'] && req.headers['transfer-encoding'].toLowerCase() !== 'chunked') return false;
  return true;
}

// Bound both number of bytes and per-chunk overhead. Never release a partial body.
function collect(message, maximum, receive, reject) {
  const declared = message.headers['content-length'];
  if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > maximum)) {
    reject('size');
    return;
  }
  let done = false;
  let storage;
  let bytes = 0;
  function fail(problem) {
    if (done) return;
    done = true;
    message.pause();
    reject(problem);
  }
  message.on('data', chunk => {
    if (done) return;
    if (bytes + chunk.length > maximum) return fail('size');
    storage ??= Buffer.alloc(declared === undefined ? maximum : Number(declared));
    chunk.copy(storage, bytes);
    bytes += chunk.length;
  });
  message.once('error', () => fail('stream'));
  message.once('aborted', () => fail('stream'));
  message.once('end', () => {
    if (done) return;
    if (!message.complete || (declared !== undefined && Number(declared) !== bytes)) return fail('stream');
    done = true;
    receive(storage ? storage.subarray(0, bytes) : Buffer.alloc(0));
  });
}

// The custom agent opens a direct IPv4 socket only to the selected local port.
// No proxy environment, DNS lookup, redirect following, retry, or tunnel.
function localAgent(port) {
  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = () => net.createConnection({ host: LOOP, port, family: 4 });
  return agent;
}

function forward(agent, port, req, body, maximum, success, failure) {
  const headers = filteredHeaders(req);
  headers.host = authority(port);
  if (body.length || req.headers['content-length'] !== undefined || req.headers['transfer-encoding']) {
    headers['content-length'] = String(body.length);
  }
  const outgoing = http.request({
    agent, host: LOOP, port, method: req.method, path: req.url, headers,
    maxHeaderSize: HEADER_BYTES, insecureHTTPParser: false
  });
  outgoing.maxHeadersCount = HEADERS + 1;
  outgoing.once('response', incoming => {
    incoming.on('error', () => failure('upstream_stream'));
    if (incoming.rawHeaders.length > HEADERS * 2) return failure('upstream_headers');
    const status = incoming.statusCode;
    if (!(status >= 200 && status <= 599)) return failure('upstream_status');
    // Only local absolute-path redirects can be passed to the test client.
    if (status >= 300 && status < 400 && incoming.headers.location !== undefined &&
        !route(incoming.headers.location)) return failure('upstream_location');
    const responseHeaders = filteredHeaders(incoming);
    if (req.method === 'HEAD' || status === 204 || status === 304) {
      if (status !== 204 && incoming.headers['content-length'] !== undefined) {
        responseHeaders['content-length'] = incoming.headers['content-length'];
      }
      incoming.resume();
      incoming.once('aborted', () => failure('upstream_stream'));
      incoming.once('end', () => success(status, responseHeaders, Buffer.alloc(0)));
      return;
    }
    collect(incoming, maximum, bytes => {
      responseHeaders['content-length'] = String(bytes.length);
      success(status, responseHeaders, bytes);
    }, reason => failure('upstream_' + reason));
  });
  outgoing.once('error', () => failure('upstream_error'));
  outgoing.once('upgrade', (_message, socket) => {
    socket.destroy();
    failure('upstream_upgrade');
  });
  outgoing.end(body);
  return outgoing;
}

module.exports = {
  LOOP, HEADER_BYTES, HEADERS, MAX_TARGET, route, localRequest, collect, localAgent, forward
};
