'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { validate, readConfig, createPolicy, configId } = require('../policy.js');
const { resolveOptions } = require('../start.js');

const file = path.join(__dirname, '..', 'guard.json');
const defaults = readConfig(file);
const minimal = {
  ...defaults,
  rate: { limit: 1, windowMs: 100 },
  limits: { maxBodyBytes: 8, maxResponseBytes: 16, maxInFlight: 1, maxConnections: 3, requestMs: 100, upstreamMs: 50 }
};

// Test file failures in memory. Only the shipped guard.json is read from disk.
function memoryReader(t) {
  const target = path.join(__dirname, 'local-only.json');
  let bytes, offset, regular, open = false;
  const info = () => ({ dev: 1, ino: 2, size: bytes.length, isFile: () => regular });
  t.mock.method(fs, 'lstatSync', name => {
    if (name !== target) throw new Error('sensitive filename');
    return info();
  });
  t.mock.method(fs, 'openSync', () => { open = true; offset = 0; return 42; });
  t.mock.method(fs, 'fstatSync', info);
  t.mock.method(fs, 'readSync', (fd, buffer, start, size) => {
    const count = bytes.copy(buffer, start, offset, offset + Math.min(size, 4096));
    offset += count;
    return count;
  });
  t.mock.method(fs, 'closeSync', () => { open = false; });
  return (text, isFile = true) => {
    bytes = Buffer.from(text);
    regular = isFile;
    try {
      return readConfig(target);
    } finally {
      assert.equal(open, false);
    }
  };
}

test('shipped configuration is exact, standalone and deeply frozen', () => {
  assert.deepEqual(defaults, {
    version: 1, mode: 'enforce', listenPort: 0, upstreamPort: 0,
    methods: ['GET', 'HEAD', 'POST'], denyPaths: ['/private'],
    rate: { limit: 5, windowMs: 10000 },
    limits: { maxBodyBytes: 65536, maxResponseBytes: 262144, maxInFlight: 8, maxConnections: 32,
      requestMs: 3000, upstreamMs: 1500 }
  });
  const input = structuredClone(defaults);
  const copy = validate(input);
  for (const result of [defaults, copy]) {
    for (const obj of [result, result.rate, result.limits, result.methods, result.denyPaths]) {
      assert.ok(Object.isFrozen(obj));
    }
  }
  input.methods.pop();
  input.denyPaths.push('/changed');
  input.rate.limit = 99;
  input.limits.maxBodyBytes = 8;
  assert.deepEqual(copy, defaults);
  assert.deepEqual(validate(minimal), minimal);
});

test('configuration digest uses canonical field order and all validated values', () => {
  const reversed = obj => Object.fromEntries(Object.entries(obj).reverse());
  const reordered = reversed({ ...defaults, rate: reversed(defaults.rate), limits: reversed(defaults.limits) });
  const digest = configId(defaults);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, createHash('sha256').update(JSON.stringify(defaults)).digest('hex'));
  assert.equal(digest, configId(reordered));
  assert.notEqual(digest, configId({ ...defaults, mode: 'observe' }));
  assert.throws(() => configId({ ...defaults, extra: true }), TypeError);
});

test('schema rejects missing or additional fields, aliases and accessors', () => {
  const accessor = { ...defaults };
  Object.defineProperty(accessor, 'mode', { get() { assert.fail('accessor must not run'); } });
  for (const input of [null, 0, [], {}, accessor, Object.create(defaults)]) {
    assert.throws(() => validate(input), TypeError);
  }
  for (const patch of [
    { mode: 'monitor' }, { version: '1' }, { host: 'sensitive' }, { upstreamHost: 'sensitive' },
    { rate: { ...defaults.rate, extra: 1 } }, { limits: { ...defaults.limits, [Symbol()]: 1 } },
    { limits: { ...defaults.limits, maxConnections: 7 } }
  ]) {
    assert.throws(() => validate({ ...defaults, ...patch }), e => e instanceof TypeError && !e.message.includes('sensitive'));
  }
  for (const key of Object.keys(defaults)) {
    const input = { ...defaults };
    delete input[key];
    assert.throws(() => validate(input), TypeError);
  }
});

test('zero selects the built-in upstream, other loopback ports must differ from the listener', t => {
  const read = memoryReader(t);
  for (const mode of ['observe', 'enforce']) {
    for (const listenPort of [0, 1024, 3000, 65535]) {
      const input = { ...defaults, mode, listenPort, upstreamPort: 0 };
      assert.deepEqual(validate(input), input);
      assert.deepEqual(read(JSON.stringify(input)), input);
    }
    for (const upstreamPort of [1024, 8080, 65535]) {
      const input = { ...defaults, mode, listenPort: 3000, upstreamPort };
      assert.deepEqual(validate(input), input);
      assert.deepEqual(read(JSON.stringify(input)), input);
    }
    for (const upstreamPort of [-1, 0.1, 1, 1023, 3000, 65536, '0', '8080', null, false]) {
      const input = { ...defaults, mode, listenPort: 3000, upstreamPort };
      assert.throws(() => validate(input), TypeError);
      assert.throws(() => read(JSON.stringify(input)), TypeError);
    }
  }
  for (const listenPort of [-1, 1, 1023, 1024.5, 65536, '0', '1024', null, false]) {
    const input = { ...defaults, listenPort };
    assert.throws(() => validate(input), TypeError);
    assert.throws(() => read(JSON.stringify(input)), TypeError);
  }
});

test('配置校验不连接上游，非零端口实际启动要求使用者确认，观察模式也不例外', t => {
  const load = memoryReader(t);
  load(JSON.stringify({ ...defaults, upstreamPort: 4096 }));
  const args = ['--config', path.join(__dirname, 'local-only.json')];
  const inspection = resolveOptions([...args, '--check']);
  assert.equal(inspection.check, true);
  assert.equal(inspection.selection.operatorConfirmed, false);
  for (const options of [args, [...args,'--observe']]) {
    assert.throws(()=>resolveOptions(options), /无法核验授权/);
    const picked = resolveOptions([...options,'--local-fixture']);
    assert.equal(picked.selection.operatorConfirmed, true);
    assert.equal(picked.selection.upstream, 'configured-loopback');
    assert.equal(picked.effective.upstreamPort, 4096);
  }
});

test('all numeric bounds are inclusive and reject fractional or coerced values', () => {
  const baseline = { ...defaults.limits, maxConnections: 128, maxInFlight: 1 };
  for (const [section, key, min, max] of [
    ['rate', 'limit', 1, 10000], ['rate', 'windowMs', 100, 3600000],
    ['limits', 'maxBodyBytes', 1, 1048576], ['limits', 'maxResponseBytes', 1, 4194304],
    ['limits', 'maxInFlight', 1, 32], ['limits', 'maxConnections', 1, 128],
    ['limits', 'requestMs', 100, 30000], ['limits', 'upstreamMs', 50, 30000]
  ]) {
    const config = value => ({ ...defaults, [section]: {
      ...(section === 'rate' ? defaults.rate : baseline), [key]: value
    } });
    validate(config(min));
    validate(config(max));
    for (const invalid of [min - 1, max + 1, min + 0.5, String(min), false, NaN, Infinity]) {
      assert.throws(() => validate(config(invalid)), TypeError);
    }
  }
});

test('method and path lists accept only distinct entries within explicit limits', () => {
  for (const methods of [[], ['GET', 'GET'], ['get'], ['PUT'], [null], Array(1), 'GET']) {
    assert.throws(() => validate({ ...defaults, methods }), TypeError);
  }
  const prefixes = Array.from({ length: 64 }, (_, i) => '/item-' + i);
  validate({ ...defaults, methods: ['HEAD'], denyPaths: prefixes });
  validate({ ...defaults, denyPaths: [] });
  validate({ ...defaults, denyPaths: ['/', '/.well-known/~name_1', '/' + 'a'.repeat(255)] });
  for (const denyPaths of [['/x', '/x'], [''], ['x'], ['/x/'], ['/x//y'], ['/./x'], ['/x/..'],
    ['/x?q'], ['/x#z'], [123], ['/' + 'a'.repeat(256)], [...prefixes, '/last']]) {
    assert.throws(() => validate({ ...defaults, denyPaths }), TypeError);
  }
});

test('strict file handling, no diagnostic input echo, UTF-8 validation and byte cap', t => {
  const read = memoryReader(t);
  const sanitized = err => err instanceof TypeError &&
    !err.message.includes('local-only') && !err.message.includes('sensitive');
  for (const invalid of [undefined, null, '', 'missing.json', new URL('file:///local-only')]) {
    assert.throws(() => readConfig(invalid), sanitized);
  }
  const valid = JSON.stringify(defaults);
  assert.deepEqual(read(valid.padEnd(65536)), defaults);
  assert.throws(() => read(valid.padEnd(65537)), sanitized);
  assert.throws(() => read(valid, false), sanitized);
  for (const bad of ['', 'sensitive', '{"sensitive":', Buffer.from([0xc0, 0xaf])]) {
    assert.throws(() => read(bad), sanitized);
  }
});

test('duplicate keys at either level, including escaped aliases, are rejected', t => {
  const read = memoryReader(t);
  const base = JSON.stringify(defaults);
  for (const bad of [
    base.replace('{', '{"mode":"observe",'),
    base.replace('{', '{"mo\\u0064e":"enforce",'),
    base.replace('"limit":5', '"limit":4,"limit":5'),
    base.replace('"limits":{', '"limits":{"requestMs":150,'),
    base.replace('"rate":{', '"rate":{"a":[1,2]},"rate":{')
  ]) {
    assert.deepEqual(JSON.parse(bad), defaults);
    assert.throws(() => read(bad), TypeError);
  }
  assert.deepEqual(read(base.replace('"mode"', '"mo\\u0064e"')), defaults);
});

test('数值只接受非负十进制整数字面量，不将下溢和精度损失当作合法配置', t => {
  const read = memoryReader(t);
  const config = { ...defaults, denyPaths: ['/api-v1.0', '/zone/1e-400'] };
  const base = JSON.stringify(config);
  assert.deepEqual(read(base), config);
  for (const [field, replacement] of [
    ['"upstreamPort":0', '"upstreamPort":1e-400'],
    ['"listenPort":0', '"listenPort":-0'],
    ['"limit":5', '"limit":5.0000000000000000001'],
    ['"windowMs":10000', '"windowMs":1E4'],
    ['"version":1', '"version":1.0']
  ]) {
    const text = base.replace(field, replacement);
    assert.notEqual(text, base);
    assert.throws(() => read(text), TypeError);
  }
});

test('method and path precedence, segment boundaries, shared quota and expiry', () => {
  const decide = createPolicy(minimal);
  assert.deepEqual(decide('PUT', '/private', 0), { rule: 'method', status: 405, retryAfter: 0, used: 0 });
  for (const path of ['/private', '/private/', '/private/item']) {
    assert.deepEqual(decide('GET', path, 0), { rule: 'path', status: 403, retryAfter: 0, used: 0 });
  }
  assert.deepEqual(decide('HEAD', '/privateer', 1), { rule: 'allow', status: 0, retryAfter: 0, used: 1 });
  assert.deepEqual(decide('POST', '/', 100), { rule: 'rate', status: 429, retryAfter: 1, used: 1 });
  assert.equal(decide('GET', '/private', 100).status, 403);
  assert.equal(decide('POST', '/', 101).status, 0);
  assert.equal(decide('PUT', '/', 201).used, 0);
  const root = createPolicy({ ...minimal, denyPaths: ['/'] });
  assert.equal(root('GET', '/', 0).status, 403);
  assert.equal(root('GET', '/other', 1).status, 403);
});

test('simultaneous requests and rolling retries match in both modes', () => {
  for (const mode of ['observe', 'enforce']) {
    const decide = createPolicy({ ...defaults, mode });
    for (let i = 1; i <= 5; i++) {
      assert.deepEqual(decide('GET', '/', 0.5), { rule: 'allow', status: 0, retryAfter: 0, used: i });
    }
    assert.equal(decide('GET', '/', 0.5).retryAfter, 10);
    assert.equal(decide('GET', '/', 9000.25).retryAfter, 2);
    assert.equal(decide('GET', '/', 9000.5).retryAfter, 1);
    assert.equal(decide('GET', '/', 10000.25).status, 429);
    assert.deepEqual(decide('GET', '/', 10000.5), { rule: 'allow', status: 0, retryAfter: 0, used: 1 });
    for (const invalid of [1, -1, null, '10001', Infinity, NaN]) {
      assert.throws(() => decide('GET', '/', invalid), RangeError);
    }
    assert.equal(decide('GET', '/', 10000.5).used, 2);
  }
});

test('bounded rolling history matches independent recomputation over repeated wraparound', () => {
  const decide = createPolicy({ ...defaults, rate: { limit: 7, windowMs: 2073 } });
  const accepted = [];
  for (let step = 0; step < 1000; step++) {
    const time = Math.floor(step / 3) * 550;
    const live = accepted.filter(t => t > time - 2073);
    const got = decide('GET', '/', time);
    if (live.length === 7) {
      assert.deepEqual(got, { rule: 'rate', status: 429, used: 7, retryAfter: Math.ceil((live[0] + 2073 - time) / 1000) });
    } else {
      assert.deepEqual(got, { rule: 'allow', status: 0, used: live.length + 1, retryAfter: 0 });
      accepted.push(time);
    }
  }
});
