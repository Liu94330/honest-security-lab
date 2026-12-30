'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { startGuard } = require('../server');
const { resolveOptions } = require('../start');
const defaults = require('../guard.json');

// Refuse an edited port before any listener or CLI instance is started.
assert.equal(defaults.listenPort, 0, '测试只使用临时入口');
assert.equal(defaults.upstreamPort, 0, '测试只使用进程内合成上游');

async function setup(t, limits = {}, handler = null, mode = 'enforce') {
  const events = [];
  const calls = [];
  let upstream;
  if (handler) {
    upstream = http.createServer((req, res) => {
      calls.push(req.url);
      req.resume();
      handler(req, res);
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    t.after(() => {
      upstream.closeAllConnections();
      upstream.close();
    });
  }
  const guard = await startGuard({
    ...defaults, mode,
    limits: { ...defaults.limits, ...limits }, rate: { ...defaults.rate, limit: 40 },
    upstreamPort: upstream ? upstream.address().port : 0
  }, record => events.push(record));
  t.after(guard.close);

  function send(path = '/ok', { method = 'GET', headers = {}, data, wait = false, setHost = true } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: guard.port, method, path, headers, setHost, agent: false
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers,
          data: Buffer.concat(chunks).toString('utf8') }));
      });
      req.once('error', reject);
      req.setTimeout(4000, () => req.destroy(new Error('本机客户端等待超时')));
      if (wait) return req.flushHeaders();
      if (Array.isArray(data)) {
        for (const part of data) req.write(part);
        req.end();
      } else req.end(data);
    });
  }
  return { events, calls, send, guard };
}

test('默认端口只启动临时合成上游，明确放行，关闭幂等', async t => {
  const {guard, events, send} = await setup(t);
  assert.ok(guard.port > 0 && guard.upstreamPort > 0);
  assert.notEqual(guard.port, guard.upstreamPort);
  assert.equal(events[0].builtIn, true);
  const result = await send();
  assert.equal(result.status, 200);
  assert.equal(result.headers['x-lab-upstream'], 'synthetic');
  assert.equal(result.data, 'OK\n');
  await guard.close();
  await guard.close();
  assert.deepEqual(events.map(e => e.event), ['start', 'request', 'stop']);
});

test('关停时先记在途请求已取消，stop 始终是最后一条审计', { timeout: 5000 }, async t => {
  let received;
  const pending = new Promise(resolve => { received = resolve; });
  const { guard, events } = await setup(t, {}, () => received());
  const client = http.get({host:'127.0.0.1', port:guard.port, path:'/pending', agent:false}, res => res.resume());
  client.on('error', () => {}); // Intentional shutdown can reset the client socket.
  t.after(() => client.destroy());
  const closed = new Promise(resolve => client.once('close', resolve));
  await pending;
  await Promise.all([guard.close(), guard.close()]);
  assert.deepEqual(events.map(r => r.event), ['start','request','stop']);
  assert.equal(events[1].status, 499);
  assert.equal(events[1].reason, 'shutdown');
  assert.equal(events[1].forwarded, true);
  assert.equal(events[1].upstreamResponded, false);
  assert.equal(events[2].requests, 1);
  await closed;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.length, 3);
});

test('请求体固定长度和分块均按实际字节限制，观察模式也保留硬上限', async t => {
  const {send, calls, events} = await setup(t, { maxBodyBytes: 8 }, (_, res) => res.end('ok'), 'observe');
  for (const [data, status] of [['12345678', 200], ['123456789', 413],
    [['1234','5678'], 200], [['中文', '甲'], 413]]) {
    assert.equal((await send('/body', {method:'POST', data})).status, status);
  }
  assert.deepEqual(calls, ['/body', '/body']);
  assert.ok(events.filter(e => e.status === 413).every(e => !e.forwarded && e.reason === 'body_size'));
});

test('上游响应超限时拒绝整个结果，恰好到达界限则透明返回', async t => {
  const { send, events } = await setup(t, { maxResponseBytes: 8 }, (req, res) => {
    if (req.url === '/ok') return res.end('12345678');
    if (req.url === '/chunks') {
      res.write('abcd');
      return res.end('efghi');
    }
    res.end('abcdefghi');
  });
  assert.equal((await send()).data, '12345678');
  for (const target of ['/chunks', '/fixed']) {
    const result = await send(target);
    assert.equal(result.status, 502);
    assert.equal(JSON.parse(result.data).error, 'upstream_size');
    assert.doesNotMatch(result.data, /abcd/);
    assert.equal(events.at(-1).upstreamResponded, false);
  }
});

test('未结束的请求体超时 408，不触达上游，随后释放并发名额', async t => {
  const {send, calls} = await setup(t, {requestMs: 150, maxInFlight: 1}, (_, res) => res.end('ok'));
  const result = await send('/wait', {method:'POST', headers:{'Content-Length':'1'}, wait:true});
  assert.equal(result.status, 408);
  assert.equal(calls.length, 0);
  assert.equal((await send()).status, 200);
});

test('已发起转发后上游超时 504，不重试，不归因于策略', async t => {
  const {send, calls, events} = await setup(t, {upstreamMs: 120, maxInFlight: 1}, (req, res) => {
    if (req.url === '/ok') res.end('done');
  });
  assert.equal((await send('/hold')).status, 504);
  assert.equal(events.at(-1).reason, 'upstream_timeout');
  assert.equal(events.at(-1).forwarded, true);
  assert.equal(events.at(-1).upstreamResponded, false);
  assert.equal((await send()).status, 200);
  assert.deepEqual(calls, ['/hold','/ok']);
});

test('单个并发槽占用时返回 503，原请求完成后恢复', {timeout:5000}, async t => {
  let ready;
  const started = new Promise(resolve => {ready = resolve;});
  const {send, calls} = await setup(t, {maxInFlight:1, maxConnections:3}, (req, res) => {
    if (req.url === '/hold') ready(res);
    else res.end('ok');
  });
  const pending = send('/hold');
  const res = await started;
  const busy = await send('/while-busy');
  res.end('done');
  assert.equal((await pending).data, 'done');
  assert.equal(busy.status, 503);
  assert.equal((await send()).status, 200);
  assert.deepEqual(calls, ['/hold','/ok']);
});

test('只接受明确的本机 HTTP/1.1 请求，路径、请求头和资源限制独立于策略', async t => {
  const {send, calls} = await setup(t, {}, (_, res) => res.end('ok'), 'observe');
  assert.equal((await send('/ok', {setHost:false})).status, 400);
  assert.equal((await send('/ok', {headers:{Host:'127.0.0.1:1'}})).status, 400);
  assert.equal((await send('/ok', {headers:{Origin:'null'}})).status, 400);
  assert.equal((await send('/two//parts')).status, 400);
  assert.equal((await send('/a%20b')).status, 400);
  assert.equal((await send('/' + 'a'.repeat(2048))).status, 414);
  const many = Object.fromEntries(Array.from({length:97}, (_, i) => ['X-Demo-'+i, 'test']));
  assert.equal((await send('/ok', { headers: many })).status, 431);
  assert.equal((await send('/ok', { headers: { 'X-Demo': 'x'.repeat(16384) } })).status, 431);
  assert.equal(calls.length, 0);
});

test('合成上游的拒绝与本地规则命中分开记录，重定向不自动跟随', async t => {
  const {send, calls, events} = await setup(t, {}, (req, res) => {
    if (req.url === '/decline') return res.writeHead(403).end('local fixture');
    if (req.url === '/more') return res.writeHead(302, {Location:'/next'}).end();
    res.writeHead(302, {Location:'http://127.0.0.1:1/other'}).end();
  });
  const upstream = await send('/decline');
  assert.equal(upstream.status,403);
  assert.equal(upstream.data,'local fixture');
  assert.equal(events.at(-1).reason,'upstream');
  assert.equal(events.at(-1).proposed,0);
  assert.equal((await send('/more')).headers.location,'/next');
  assert.equal((await send('/absolute')).status,502);
  assert.deepEqual(calls, ['/decline','/more','/absolute']);
});

test('配置错误不启动，覆盖观察模式不改默认文件，检查模式不发请求', async () => {
  const seen = [];
  await assert.rejects(startGuard({...defaults, upstreamHost:'invalid'}, e=>seen.push(e)), TypeError);
  assert.deepEqual(seen, []);
  const reference = resolveOptions(['--check']);
  const rollback = resolveOptions(['--observe','--check']);
  assert.equal(reference.check, true);
  assert.equal(reference.effective.mode,'enforce');
  assert.equal(rollback.effective.mode,'observe');
  assert.notEqual(rollback.selection.configId, reference.selection.configId);
  assert.equal(rollback.selection.fileId, reference.selection.configId);
  assert.throws(()=>resolveOptions(['--observe','--observe']));
  assert.throws(()=>resolveOptions(['--config']));
  assert.throws(()=>resolveOptions(['--config',__filename]));
  assert.throws(()=>resolveOptions(['--host']));
});

test('本机连接数硬上限与首部超时分别生效，套接字关闭后可继续服务', { timeout: 5000 }, async t => {
  const net = require('node:net');
  let started;
  const connected = new Promise(resolve => { started = resolve; });
  const records = [];
  const guard = await startGuard({
    ...defaults,
    limits: {...defaults.limits, maxInFlight:1, maxConnections:1, requestMs:400}
  }, x => {
    records.push(x);
    if (x.reason === 'connection_limit') started();
  });
  t.after(guard.close);
  const idle = net.createConnection({host:'127.0.0.1',port:guard.port, family:4});
  t.after(() => idle.destroy());
  let raw = '';
  idle.on('data', chunk => { raw += chunk; });
  const idleClosed = once(idle, 'close');
  await once(idle, 'connect');
  const another = net.createConnection({host:'127.0.0.1',port:guard.port, family:4});
  another.on('error', () => {});
  another.resume();
  t.after(() => another.destroy());
  await connected;
  await idleClosed;
  assert.match(raw, /^HTTP\/1\.1 408 /);
  assert.deepEqual(records.map(r=>r.reason).filter(Boolean), ['connection_limit', 'header_timeout']);
  const next = await new Promise((resolve,reject)=>{
    http.get({host:'127.0.0.1', port:guard.port, agent:false}, res=>{
      res.on('end',()=>resolve(res.statusCode));
      res.resume();
    }).on('error',reject);
  });
  assert.equal(next,200);
});

test('实际启动 CLI 并核对观察回退，仅使用同一进程的合成上游', {timeout:8000}, async t => {
  const { spawn } = require('node:child_process');
  const { createInterface } = require('node:readline');
  const entry = require.resolve('../start');
  for (const observe of [false, true]) {
    const child = spawn(process.execPath, [entry, ...(observe ? ['--observe'] : [])],
      { stdio: ['ignore','pipe','inherit'] });
    t.after(() => { if (child.exitCode === null && !child.killed) child.kill('SIGTERM'); });
    const ended = once(child, 'exit');
    const audit = createInterface({input: child.stdout})[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await audit.next()).value);
    const selection = await next();
    const start = await next();
    assert.equal(start.builtIn, true);
    assert.equal(start.config.denyPathCount, defaults.denyPaths.length);
    assert.doesNotMatch(JSON.stringify([selection,start]), /denyPaths|\/private/);
    assert.equal(start.mode, observe?'observe':'enforce');
    assert.equal(selection.configId, start.configId);
    assert.equal(selection.override, observe?'observe':null);
    const code = await new Promise((resolve, reject) => {
      http.get({host:'127.0.0.1', port:start.port, path:'/private', agent:false}, res=>{
        res.on('end',()=>resolve(res.statusCode));
        res.resume();
      }).on('error',reject);
    });
    assert.equal(code, observe?200:403);
    const hit = await next();
    assert.equal(hit.proposed,403);
    assert.equal(hit.forwarded,observe);
    child.kill('SIGTERM');
    assert.equal((await next()).event,'stop');
    assert.equal((await ended)[0],0);
  }
});

