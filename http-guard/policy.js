'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');

const FILE_LIMIT = 65536;
const ROOT_KEYS = ['version', 'mode', 'listenPort', 'upstreamPort', 'methods', 'denyPaths', 'rate', 'limits'];
const RATE = { limit: [1, 10000], windowMs: [100, 3600000] };
const LIMITS = {
  maxBodyBytes: [1, 1048576],
  maxResponseBytes: [1, 4194304],
  maxInFlight: [1, 32],
  maxConnections: [1, 128],
  requestMs: [100, 30000],
  upstreamMs: [50, 30000]
};

function requireValid(condition) {
  if (!condition) throw new TypeError('HTTP 防御配置无效。');
}

function record(value, keys) {
  requireValid(value && typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === keys.length);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    requireValid(field?.enumerable && Object.hasOwn(field, 'value'));
  }
}

function bounded(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function numbers(value, ranges) {
  record(value, Object.keys(ranges));
  const copy = {};
  for (const [key, range] of Object.entries(ranges)) {
    requireValid(bounded(value[key], ...range));
    copy[key] = value[key];
  }
  return Object.freeze(copy);
}

function list(value, min, max, accepts) {
  requireValid(Array.isArray(value) && bounded(value.length, min, max) &&
    Reflect.ownKeys(value).length === value.length + 1);
  const seen = new Set();
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, i);
    requireValid(item?.enumerable && typeof item.value === 'string' &&
      accepts(item.value) && !seen.has(item.value));
    seen.add(item.value);
  }
  return Object.freeze([...seen]);
}

function prefixAllowed(prefix) {
  if (prefix === '/') return true;
  return prefix.length <= 256 && prefix.startsWith('/') &&
    prefix.slice(1).split('/').every(part => part !== '.' && part !== '..' && /^[A-Za-z0-9._~-]+$/.test(part));
}

function validate(raw) {
  record(raw, ROOT_KEYS);
  const { version, mode, listenPort, upstreamPort } = raw;
  requireValid(version === 1 && ['enforce', 'observe'].includes(mode));
  // The host is fixed by the transport. Only the local TCP ports are configurable.
  for (const port of [listenPort, upstreamPort]) {
    requireValid(port === 0 || bounded(port, 1024, 65535));
  }
  requireValid(listenPort === 0 || listenPort !== upstreamPort);
  const methods = list(raw.methods, 1, 3, method => ['GET', 'HEAD', 'POST'].includes(method));
  const denyPaths = list(raw.denyPaths, 0, 64, prefixAllowed);
  const rate = numbers(raw.rate, RATE);
  const limits = numbers(raw.limits, LIMITS);
  requireValid(limits.maxInFlight <= limits.maxConnections);
  return Object.freeze({ version, mode, listenPort, upstreamPort, methods, denyPaths, rate, limits });
}

// Called after JSON.parse and schema validation. Only nonnegative integer
// literals are allowed outside strings. Check the source as parsing can round
// a fraction to an integer or underflow a small exponent to port zero.
function checkLiterals(text) {
  let quoted = false;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') count++;
    else if (!quoted) requireValid(!'.-eE'.includes(text[i]));
  }
  // Repeated keys, including escape aliases, collapse in JSON.parse but
  // produce extra colons compared with this fixed schema.
  requireValid(count === ROOT_KEYS.length + Object.keys(RATE).length + Object.keys(LIMITS).length);
}

function readLocal(file) {
  requireValid(typeof file === 'string' && file.length && !/^[\\/]{2}|^[a-z][a-z0-9+.-]*:\/\//i.test(file));
  const before = fs.lstatSync(file);
  requireValid(before.isFile() && bounded(before.size, 1, FILE_LIMIT));
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const current = fs.fstatSync(fd);
    requireValid(current.isFile() && current.dev === before.dev &&
      current.ino === before.ino && current.size === before.size);
    // Bound actual reads even if the file grows after the size check.
    const bytes = Buffer.alloc(current.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!n) break;
      length += n;
    }
    requireValid(length === current.size);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } finally {
    fs.closeSync(fd);
  }
}

function readConfig(file) {
  try {
    const text = readLocal(file);
    const config = validate(JSON.parse(text));
    checkLiterals(text);
    return config;
  } catch {
    // Filesystem errors and JSON diagnostics may contain sensitive paths or data.
    throw new TypeError('无法读取有效的 HTTP 防御配置。');
  }
}

function configId(config) {
  return createHash('sha256').update(JSON.stringify(validate(config))).digest('hex');
}

function createPolicy(config) {
  const { methods, denyPaths, rate: { limit, windowMs } } = validate(config);
  const times = new Float64Array(limit);
  let first = 0;
  let used = 0;
  let previous = -1;

  // The caller supplies one canonical path and a monotonic millisecond clock.
  // Both modes compute identical decisions. The proxy chooses how to apply them.
  return function decide(method, path, nowMs) {
    if (!Number.isFinite(nowMs) || nowMs < 0 || nowMs < previous || nowMs > Number.MAX_SAFE_INTEGER) {
      throw new RangeError('策略时钟必须是非负、单调不减的毫秒值。');
    }
    previous = nowMs;
    while (used && nowMs - times[first] >= windowMs) {
      first = (first + 1) % limit;
      used--;
    }
    if (!methods.includes(method)) return { rule: 'method', status: 405, retryAfter: 0, used };
    if (denyPaths.some(prefix => prefix === '/' || path === prefix || path.startsWith(prefix + '/'))) {
      return { rule: 'path', status: 403, retryAfter: 0, used };
    }
    if (used === limit) {
      const retryAfter = Math.ceil((windowMs - (nowMs - times[first])) / 1000);
      return { rule: 'rate', status: 429, retryAfter, used };
    }
    times[(first + used) % limit] = nowMs;
    used++;
    return { rule: 'allow', status: 0, retryAfter: 0, used };
  };
}

module.exports = { validate, readConfig, createPolicy, configId };
