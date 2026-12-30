'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { startGuard } = require('../server.js');
const defaults = require('../guard.json');

const cookies = ['theme=local-blue; Path=/', 'view=local-list; Path=/'];

async function fixture(t, options = {}) {
  const seen = [];
  const logs = [];
  const origin = http.createServer((req, res) => {
    const row = { method: req.method, url: req.url, headers: req.headers, body: '' };
    seen.push(row);
    req.setEncoding('utf8');
    req.on('data', chunk => { row.body += chunk; });
    req.on('end', () => {
      res.writeHead(req.method === 'POST' ? 201 : 200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Result': 'local-only',
        'Set-Cookie': cookies,
        'Connection': 'close, X-Origin-Hop',
        'X-Origin-Hop': 'single-hop'
      });
      res.end('来自合成上游');
    });
  });
  origin.listen(0, '127.0.0.1');
  await once(origin, 'listening');
  let guard;
  t.after(async () => {
    try {
      if (guard) await guard.close();
    } finally {
      await new Promise((resolve, reject) => origin.close(err => err ? reject(err) : resolve()));
    }
  });

  const config = structuredClone(defaults);
  config.listenPort = 0;
  config.upstreamPort = origin.address().port;
  if (options.mode) config.mode = options.mode;
  if (options.denyPaths) config.denyPaths = options.denyPaths;
  if (options.rate) Object.assign(config.rate, options.rate);
  guard = await startGuard(config, record => logs.push(record));

  function send(method, path, headers = {}, body = '') {
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1', port: guard.port, agent: false, method, path, headers
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('本机测试请求超时')));
      req.end(body);
    });
  }

  function checkLog(expected) {
    const records = logs.filter(entry => entry.event === 'request');
    assert.deepEqual(records.map(({ rule, proposed, forwarded, status }) =>
      [rule, proposed, forwarded, status]), expected);
    for (const record of records) {
      assert.ok(record.configId);
      assert.equal(record.configId, records[0].configId);
      assert.equal(record.mode, config.mode);
    }
  }
  return { send, seen, logs, checkLog, upstreamPort: config.upstreamPort };
}

test('GET 保留查询串和多值响应头，重写 Host，清除逐跳头和伪造的转发信息', async t => {
  const { send, seen, checkLog, upstreamPort } = await fixture(t);
  const path = '/items?part=blue&part=green&label=a%20b';
  const result = await send('GET', path, {
    'Connection': 'close, X-Client-Hop',
    'X-Client-Hop': 'single-hop',
    'Proxy-Authorization': 'Synthetic local-marker',
    'Forwarded': 'for=local-marker',
    'X-Forwarded-For': 'local-marker',
    'X-Forwarded-Host': 'local-marker',
    'X-Forwarded-Proto': 'local-marker',
    'X-Real-IP': 'local-marker',
    'X-Trace': 'trace-demo'
  });
  assert.equal(result.status, 200);
  assert.equal(result.body, '来自合成上游');
  assert.equal(result.headers['x-result'], 'local-only');
  assert.deepEqual(result.headers['set-cookie'], cookies);
  assert.equal(result.headers['x-origin-hop'], undefined);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].url, path);
  const headers = seen[0].headers;
  assert.equal(headers.host, '127.0.0.1:' + upstreamPort);
  assert.equal(headers['x-trace'], 'trace-demo');
  assert.equal(headers['x-client-hop'], undefined);
  assert.equal(headers['proxy-authorization'], undefined);
  assert.doesNotMatch(JSON.stringify(headers), /local-marker/);
  checkLog([['allow', 0, true, 200]]);
});

test('HEAD 无响应正文，POST 保留多字节正文和上游状态，日志排除身份与内容', async t => {
  const { send, seen, logs, checkLog } = await fixture(t);
  const head = await send('HEAD', '/sample-page');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['x-result'], 'local-only');
  const body = '本机样本 local-body-marker';
  const post = await send('POST', '/sample-submit?ref=local-query-marker', {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cookie': 'demo=local-cookie-marker',
    'Authorization': 'Synthetic local-user-marker'
  }, body);
  assert.equal(post.status, 201);
  assert.equal(post.body, '来自合成上游');
  assert.deepEqual(seen.map(item => item.method), ['HEAD', 'POST']);
  assert.equal(seen[1].body, body);
  assert.equal(seen[1].url, '/sample-submit?ref=local-query-marker');
  checkLog([['allow', 0, true, 200], ['allow', 0, true, 201]]);
  const json = JSON.stringify(logs);
  assert.doesNotMatch(json, /sample-page|sample-submit|local-(body|query|cookie|user)-marker|local-blue|local-list/);
  assert.doesNotMatch(json, /"(path|url|query|body|cookie|authorization|headers)"\s*:/i);
});

test('启动和请求审计只保留拒绝路径数量，命中及未命中的自定义前缀均不回显', async t => {
  const denyPaths = ['/route-marker-a', '/route-marker-b'];
  const { send, seen, logs, checkLog } = await fixture(t, { denyPaths });
  const start = logs[0];
  assert.equal(start.event, 'start');
  assert.equal(start.config.denyPathCount, 2);
  assert.deepEqual(Object.keys(start.config).sort(), ['denyPathCount','limits','methods','rate','version']);
  assert.equal((await send('GET', denyPaths[0] + '/local-item?ref=local-query-marker')).status, 403);
  assert.equal(seen.length, 0);
  checkLog([['path', 403, false, 403]]);
  assert.doesNotMatch(JSON.stringify(logs), /denyPaths|route-marker|local-item|local-query-marker/);
});

test('执行模式拒绝禁用路径、子路径和 PUT，允许相似路径，拒绝的请求未到达上游', async t => {
  const { send, seen, checkLog } = await fixture(t);
  assert.equal((await send('GET', '/private')).status, 403);
  assert.equal((await send('GET', '/private/orders')).status, 403);
  assert.equal((await send('PUT', '/items')).status, 405);
  assert.equal(seen.length, 0);
  assert.equal((await send('GET', '/privately')).status, 200);
  assert.deepEqual(seen.map(item => item.url), ['/privately']);
  checkLog([
    ['path', 403, false, 403], ['path', 403, false, 403],
    ['method', 405, false, 405], ['allow', 0, true, 200]
  ]);
});

test('达到滑窗限额后返回 429 和 Retry-After，窗口过后恢复转发', async t => {
  const rate = { limit: 2, windowMs: 1000 };
  const { send, seen, checkLog } = await fixture(t, { rate });
  assert.equal((await send('GET', '/first')).status, 200);
  assert.equal((await send('GET', '/second')).status, 200);
  const blocked = await send('GET', '/third');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['retry-after'], '1');
  assert.deepEqual(seen.map(item => item.url), ['/first', '/second']);
  await delay(rate.windowMs + 50);
  assert.equal((await send('GET', '/later')).status, 200);
  assert.deepEqual(seen.map(item => item.url), ['/first', '/second', '/later']);
  checkLog([
    ['allow', 0, true, 200], ['allow', 0, true, 200],
    ['rate', 429, false, 429], ['allow', 0, true, 200]
  ]);
});

test('观察模式记录路径和方法建议，仍按上游响应返回', async t => {
  const { send, seen, logs, checkLog } = await fixture(t, { mode: 'observe' });
  assert.equal((await send('POST', '/private/sample-hidden')).status, 201);
  assert.equal((await send('PUT', '/sample-put')).status, 200);
  assert.deepEqual(seen.map(item => item.method), ['POST', 'PUT']);
  checkLog([['path', 403, true, 201], ['method', 405, true, 200]]);
  assert.doesNotMatch(JSON.stringify(logs), /sample-hidden|sample-put/);
});

test('观察模式在超额后仍转发并记录建议的 429', async t => {
  const { send, seen, checkLog } = await fixture(t, { mode: 'observe', rate: { limit: 2 } });
  for (let i = 0; i < 3; i++) assert.equal((await send('GET', '/items')).status, 200);
  assert.equal(seen.length, 3);
  checkLog([['allow', 0, true, 200], ['allow', 0, true, 200], ['rate', 429, true, 200]]);
});
