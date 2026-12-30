'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { algorithms, available, testHost } = require('../src/probe.js');

const methods = {
  'ML-KEM-768': ['generateKey', 'encapsulateBits', 'decapsulateBits'],
  'ML-DSA-65': ['generateKey', 'sign', 'verify']
};

// These stubs only throw. All successful cryptographic operations use Node.
function rejectingHost(error, calls) {
  const host = {};
  for (const method of new Set(Object.values(methods).flat())) {
    host[method] = async () => {
      calls.push(method);
      throw error;
    };
  }
  return host;
}

for (const [name, required] of Object.entries(methods)) {
  test(name + ' 在 Node 原生 Web Crypto 中完成往返', async t => {
    const host = webcrypto?.subtle;
    const missing = required.filter(method => typeof host?.[method] !== 'function');
    if (missing.length) return t.skip('当前宿主缺少 ' + missing.join('、'));
    assert.equal(available(host, name), true);
    const state = await testHost(host, name);
    if (state === 'unavailable') {
      // Older hosts may expose the methods without implementing this algorithm.
      const api = host.constructor;
      if (!api.supports || required.some(method => !api.supports(method, name))) {
        return t.skip('当前宿主不支持 ' + name + ' 的原生往返');
      }
    }
    assert.equal(state, 'passed');
  });

  test(name + ' 缺少任一必需 API 时不发起操作', async () => {
    const calls = [];
    for (const method of required) {
      const host = rejectingHost(new Error(), calls);
      delete host[method];
      assert.equal(available(host, name), false);
      assert.equal(await testHost(host, name), 'unavailable');
    }
    assert.equal(await testHost(undefined, name), 'unavailable');
    assert.deepEqual(calls, []);
  });

  test(name + ' 区分宿主不支持与运行异常', async () => {
    for (const [type, state] of [['NotSupportedError', 'unavailable'], ['OperationError', 'failed'], ['Error', 'failed']]) {
      const calls = [];
      const error = Object.assign(new Error('测试异常'), { name: type });
      const host = rejectingHost(error, calls);
      assert.equal(await testHost(host, name), state);
      assert.deepEqual(calls, ['generateKey']);
    }
  });
}

test('白名单以外的算法、大小写变体和非字符串输入在调用宿主前被拒绝', async () => {
  assert.deepEqual(algorithms, Object.keys(methods));
  const calls = [];
  const host = rejectingHost(new Error(), calls);
  for (const name of ['ML-KEM-1024', 'ML-DSA-44', 'AES-GCM', 'ml-kem-768', 'ML-DSA-65 ', '', null, { name: 'ML-DSA-65' }]) {
    assert.equal(available(host, name), false);
    assert.equal(await testHost(host, name), 'unavailable');
  }
  assert.deepEqual(calls, []);
});
