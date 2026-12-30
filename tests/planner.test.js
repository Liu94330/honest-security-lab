'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/planner.js');

function item (id, extras = {}) {
  return {
    id, name: '资产 ' + id, use: 'exchange', algorithm: '占位名', secrecy: 0, lead: 0,
    protocol: '协议甲', peer: 'ready', requires: [], ...extras
  };
}
const assess = extras => P.plan([item('A', extras)])[0];

test('five independent samples and no mutation of source data', () => {
  const samples = P.samples();
  const rows = P.plan(samples);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map(r => r.status), ['testing', 'blocked', 'ready', 'ready', 'incomplete']);
  assert.deepEqual(rows.map(r => r.priority), ['p1', 'p2', 'p3', 'separate', 'pending']);
  assert.deepEqual(samples, P.samples());
  rows[0].requires.push('B');
  samples[0].requires.push('C');
  assert.deepEqual(P.samples()[0].requires, ['A-003']);
  assert.deepEqual(P.plan([]), []);
});

test('key establishment compares both inclusive planning thresholds', () => {
  const cases = [
    [0, 0, 'p3'], [23, 5, 'p3'], [24, 0, 'p2'], [59, 5, 'p2'],
    [60, 5, 'p1'], [0, 6, 'p2'], [0, 11, 'p2'], [0, 12, 'p1'],
    [24, 12, 'p1'], [60, 6, 'p1'], [61, 13, 'p1']
  ];
  for (const [secrecy, lead, expected] of cases) {
    const row = assess({ secrecy, lead });
    assert.equal(row.priority, expected, 'secrecy=' + secrecy + ', lead=' + lead);
    assert.equal(row.status, 'ready');
    assert.ok(row.reason);
  }
});

test('signature uses lead only, regardless of algorithm label or secrecy', () => {
  for (const [lead, expected] of [[0, 'p3'], [5, 'p3'], [6, 'p2'], [11, 'p2'], [12, 'p1']]) {
    for (const secrecy of [null, 121]) {
      const row = assess({ use: 'signature', algorithm: '<test>', lead, secrecy });
      assert.equal(row.priority, expected);
      assert.equal(row.status, 'ready');
    }
  }
  assert.equal(assess({ use: 'signature', secrecy: 120, lead: null }).priority, 'pending');
});

test('unknown, symmetric and partial inputs have explicit separate outcomes', () => {
  const separate = assess({ use: 'symmetric', lead: 120, secrecy: 240 });
  assert.equal(separate.priority, 'separate');
  assert.equal(separate.status, 'ready');
  const unknown = assess({ use: 'unknown', lead: 24, secrecy: 72 });
  assert.equal(unknown.priority, 'pending');
  assert.equal(unknown.status, 'incomplete');
  for (const [secrecy, lead, expected] of [
    [null, null, 'pending'], [null, 0, 'pending'], [24, null, 'pending'],
    [null, 11, 'pending'], [60, null, 'p1'], [null, 12, 'p1']
  ]) {
    const row = assess({ secrecy, lead });
    assert.equal(row.priority, expected);
    assert.equal(row.status, 'incomplete');
  }
});

test('blank input differs from zero and invalid values are rejected', () => {
  assert.equal(assess({ lead: '  ' }).lead, null);
  assert.equal(assess({ secrecy: ' 0 ' }).secrecy, 0);
  for (const lead of [-1, 1.5, '8月', '2e1', Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => assess({ lead }), RangeError);
  }
  assert.throws(() => assess({ name: '  ' }), /名称/);
  assert.throws(() => P.plan([item('A'), item('A')]), /重复/);
  assert.equal(assess({ use: 'toString', peer: 'constructor' }).use, 'unknown');
});

test('peer compatibility and absent fields independently drive readiness', () => {
  for (const [peer, status] of [
    ['unknown', 'incomplete'], ['testing', 'testing'], ['unsupported', 'blocked'], ['ready', 'ready']
  ]) {
    const row = assess({ peer });
    assert.equal(row.status, status);
    assert.equal(row.checks.every(check => check.done), status === 'ready');
    assert.equal(row.issues.length === 0, status === 'ready');
  }
  for (const extras of [{ protocol: ' ' }, { algorithm: '' }, { lead: null }, { secrecy: null }]) {
    assert.equal(assess(extras).status, 'incomplete');
  }
  assert.equal(assess({ peer: 'testing', protocol: '' }).status, 'incomplete');
  assert.equal(assess({ peer: 'unsupported', protocol: '' }).status, 'blocked');
});

test('missing links and self references are invalid, duplicates counted once', () => {
  const row = assess({ requires: ['X', ' X ', 'A', 'A'], peer: 'unsupported' });
  assert.equal(row.status, 'invalid');
  assert.deepEqual(row.missing, ['X']);
  assert.deepEqual(row.cycle, ['A']);
  assert.deepEqual(row.requires, ['X', 'A']);
  assert.equal(row.wave, null);
  assert.ok(row.issues.some(issue => issue.includes('缺失引用')));
  assert.ok(row.issues.some(issue => issue.includes('循环')));
});

test('cycles flag only participating assets, blocked dependents retain their priority', () => {
  const [d, b, a, c, e] = P.plan([
    item('D', { requires: ['C'], secrecy: 60 }),
    item('B', { requires: ['C'] }),
    item('A', { requires: ['B'] }),
    item('C', { requires: ['A', 'E'] }),
    item('E')
  ]);
  for (const row of [a, b, c]) {
    assert.equal(row.status, 'invalid');
    assert.deepEqual([...row.cycle].sort(), ['A', 'B', 'C']);
  }
  assert.deepEqual(d.cycle, []);
  assert.deepEqual(d.waiting, ['C']);
  assert.equal(d.status, 'blocked');
  assert.equal(d.priority, 'p1');
  assert.equal(e.status, 'ready');
});

test('blocked chain recovers after peer confirmation, then records missing links on removal', () => {
  const inputs = [
    item('D', { requires: ['A', 'C'] }), item('C', { requires: ['B'] }),
    item('B', { requires: ['A'] }), item('A', { peer: 'testing' })
  ];
  const blocked = P.plan(inputs);
  assert.deepEqual(blocked.map(r => r.status), ['blocked', 'blocked', 'blocked', 'testing']);
  assert.deepEqual(blocked[2].waiting, ['A']);
  assert.deepEqual(blocked[3].dependents, ['D', 'B']);
  inputs[3].peer = 'ready';
  const ready = P.plan(inputs);
  assert.deepEqual(ready.map(r => r.wave), [4, 3, 2, 1]);
  const removed = P.plan(inputs.slice(0, -1));
  assert.deepEqual(removed.map(r => r.status), ['invalid', 'blocked', 'invalid']);
  assert.deepEqual(removed[2].missing, ['A']);
});

test('cycle membership agrees with reachability for all 512 directed three-asset graphs', () => {
  const ids = ['a', 'b', 'c'];
  for (let mask = 0; mask < 512; mask++) {
    const inputs = ids.map((id, i) => item(id, {
      requires: ids.filter((_, j) => mask & (1 << (3 * i + j)))
    }));
    // Compute transitive closure independently of the planner's traversal.
    const reach = inputs.map(row => new Set(row.requires));
    for (let k = 0; k < ids.length; k++) {
      for (const set of reach) {
        if (set.has(ids[k])) for (const target of reach[k]) set.add(target);
      }
    }
    const rows = P.plan(inputs);
    for (const [i, row] of rows.entries()) {
      const cycle = ids.filter((id, j) => reach[i].has(id) && reach[j].has(row.id));
      const waits = ids.some((id, j) => reach[i].has(id) && reach[j].has(id));
      assert.deepEqual([...row.cycle].sort(), cycle);
      assert.equal(row.status, cycle.length ? 'invalid' : waits ? 'blocked' : 'ready');
    }
  }
});
