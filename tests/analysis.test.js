'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Analysis = require('../src/analysis.js');

function request(id, time, fields = {}) {
  return { id, time, kind: 'request', client: 'a', user: '', path: '/', code: 200,
    outcome: '', truth: 'normal', ...fields };
}

function login(id, time, fields = {}) {
  return request(id, time, { kind: 'login', user: 'u', code: 401, outcome: 'fail', ...fields });
}

function ids(report, index, rule) {
  return Analysis.evidence(report, index, rule).map(event => event.id);
}

test('independent defaults and empty reports', () => {
  assert.equal(globalThis.Analysis, Analysis);
  const config = Analysis.initial();
  config.login.n = 1;
  assert.deepEqual(Analysis.initial(), {
    window: 5, minimum: 15,
    login: { on: true, n: 6, action: 'deny' },
    account: { on: true, n: 4, action: 'deny' },
    traffic: { on: true, n: 35, action: 'limit' },
    error: { on: true, n: 35, action: 'limit' }
  });
  const report = Analysis.run([]);
  assert.deepEqual(report.rows, []);
  assert.deepEqual(report.alerts, []);
  assert.equal(report.unordered, false);
  assert.deepEqual(Object.keys(report.stats).sort(), ['account', 'all', 'error', 'login', 'policy', 'traffic']);
  for (const s of Object.values(report.stats)) {
    assert.deepEqual(s, { tp: 0, fp: 0, tn: 0, fn: 0, unknown: 0,
      precision: null, recall: null, fpr: null, fnr: null });
  }
  assert.deepEqual(ids(report, 0, 'login'), []);
});

test('stable ordering, simultaneous prefixes, open left edge and unchanged inputs', () => {
  const config = Analysis.initial();
  config.window = 1;
  config.traffic.n = 2;
  const events = Object.freeze([
    request(5, 60000), request(10, 0), request(3, 0),
    request(6, 59999), request(8, 60000)
  ].map(event => Object.freeze(event)));
  const report = Analysis.run(events, config);
  assert.equal(report.unordered, true);
  assert.deepEqual(report.rows.map(row => row.event.id), [10, 3, 6, 5, 8]);
  assert.equal(report.rows[0].event, events[1]);
  assert.deepEqual(report.rows.map(row => row.hits[0]?.value), [undefined, 2, 3, 2, 3]);
  assert.deepEqual(ids(report, 1, 'traffic'), [10, 3]);
  assert.deepEqual(ids(report, 3, 'traffic'), [6, 5]);
  assert.deepEqual(ids(JSON.parse(JSON.stringify(report)), 4, 'traffic'), [6, 5, 8]);
  assert.deepEqual(ids(report, 0, 'traffic'), []);
  assert.deepEqual(ids(report, 4, 'login'), []);
  assert.equal(Analysis.run([events[1], events[2]]).unordered, false);
});

test('failure counts retain repeated sources until their final failure expires', () => {
  const config = Analysis.initial();
  config.window = 1;
  config.account.n = 2;
  config.login.n = 2;
  const report = Analysis.run([
    login(1, 0), login(2, 1000), login(3, 2000, { client: 'b', outcome: 'ok' }),
    login(4, 3000, { client: 'b' }), login(5, 4000, { client: 'b', user: '' }),
    login(6, 60000, { client: 'c' }), login(7, 61000, { client: 'd' }),
    login(8, 62000, { client: 'd', outcome: 'ok' })
  ], config);
  assert.deepEqual(report.rows.map(row => row.hits.map(h => h.rule)), [
    [], ['login'], [], ['account'], ['login'], ['account'], ['account'], []
  ]);
  assert.deepEqual(report.rows[4].hits[0], { rule: 'login', group: 'b', value: 2, total: 3, alertId: 2 });
  assert.deepEqual(ids(report, 4, 'login'), [3, 4, 5]);
  assert.deepEqual(report.rows[5].hits[0], { rule: 'account', group: 'u', value: 3, total: 4, alertId: 1 });
  assert.deepEqual(ids(report, 5, 'account'), [2, 3, 4, 6]);
  assert.equal(report.rows[6].hits[0].value, 3);
  assert.deepEqual(ids(report, 6, 'account'), [3, 4, 6, 7]);
});

test('5xx rate uses all requests on the path, the minimum, and an inclusive exact percentage', () => {
  const events = Array.from({ length: 20 }, (_, i) => request(i + 1, i, {
    client: 'source-' + i, code: [0, 1, 2, 3, 4, 15, 19].includes(i) ? 599 : 499
  }));
  events.unshift(request(21, 0, { path: '/other', code: 500 }), login(22, 0, { code: 500 }));
  const report = Analysis.run(events);
  const hits = report.rows.filter(row => row.hits.length);
  assert.deepEqual(hits.map(row => row.event.id), [16, 20]);
  assert.deepEqual(hits[1].hits[0], { rule: 'error', group: '/', value: 7, total: 20, alertId: 0 });
  assert.deepEqual(ids(report, 21, 'error'), Array.from({ length: 20 }, (_, i) => i + 1));
  const config = Analysis.initial();
  config.minimum = 1;
  config.error.n = 67;
  const lower = Analysis.run([request(1, 0), request(2, 1, { code: 500 }), request(3, 2, { code: 500 })], config);
  assert.deepEqual(lower.alerts, []);
});

test('alerts follow adjacent hits, including across multiple windows, and split at equality', () => {
  const config = Analysis.initial();
  config.window = 1;
  config.login.n = 1;
  const report = Analysis.run([
    login(1, 0), login(2, 59000, { client: '__proto__' }), login(3, 59000),
    login(4, 118000), login(5, 170000, { outcome: 'ok' }), login(6, 178000)
  ], config);
  assert.deepEqual(report.alerts, [
    { id: 0, rule: 'login', group: 'a', first: 0, last: 3, count: 3 },
    { id: 1, rule: 'login', group: '__proto__', first: 1, last: 1, count: 1 },
    { id: 2, rule: 'login', group: 'a', first: 5, last: 5, count: 1 }
  ]);
  assert.deepEqual(report.rows.map(row => row.hits[0]?.alertId), [0, 1, 0, 0, undefined, 2]);
});

test('overlapping rules, observe-only hits, false positives, misses and unknown truth', () => {
  const config = Analysis.initial();
  config.minimum = 3;
  config.traffic = { on: true, n: 2, action: 'allow' };
  config.login.n = 1;
  config.account = { on: true, n: 1, action: 'limit' };
  const events = [
    request(1, 0), request(2, 1, { code: 500 }), request(3, 2, { code: 500, truth: 'risk' }),
    login(4, 3, { outcome: 'ok', truth: 'risk' }), login(5, 4),
    login(6, 5, { truth: 'unknown' }), request(7, 6, { truth: 'risk' })
  ];
  const { rows, stats } = Analysis.run(events, config);
  assert.deepEqual(rows.map(row => row.action), ['allow', 'allow', 'limit', 'allow', 'deny', 'deny', 'allow']);
  assert.deepEqual(rows[4].hits.map(hit => hit.rule), ['login', 'account']);
  assert.deepEqual(stats.all, { tp: 2, fp: 2, tn: 1, fn: 1, unknown: 1,
    precision: 1 / 2, recall: 2 / 3, fpr: 2 / 3, fnr: 1 / 3 });
  assert.deepEqual(stats.policy, { tp: 1, fp: 1, tn: 2, fn: 2, unknown: 1,
    precision: 1 / 2, recall: 1 / 3, fpr: 1 / 3, fnr: 2 / 3 });
  assert.deepEqual(stats.login, { tp: 0, fp: 1, tn: 2, fn: 3, unknown: 1,
    precision: 0, recall: 0, fpr: 1 / 3, fnr: 1 });
  assert.deepEqual(stats.account, stats.login);
  assert.deepEqual(stats.traffic, { tp: 2, fp: 1, tn: 2, fn: 1, unknown: 1,
    precision: 2 / 3, recall: 2 / 3, fpr: 1 / 3, fnr: 1 / 3 });
  assert.deepEqual(stats.error, { tp: 1, fp: 0, tn: 3, fn: 2, unknown: 1,
    precision: 1, recall: 1 / 3, fpr: 0, fnr: 2 / 3 });
  for (const name of ['traffic', 'login', 'account', 'error']) config[name].on = false;
  const off = Analysis.run(events, config);
  assert.deepEqual(off.alerts, []);
  assert.deepEqual(off.stats.all, { tp: 0, fp: 0, tn: 3, fn: 3, unknown: 1,
    precision: null, recall: 0, fpr: 0, fnr: 1 });
  assert.deepEqual(off.stats.all, off.stats.login);
});

test('rolling counts and evidence match recomputation from every sorted prefix', () => {
  const config = Analysis.initial();
  config.window = 1;
  config.minimum = 3;
  config.traffic.n = 3;
  config.login.n = 2;
  config.account.n = 2;
  const events = Array.from({ length: 300 }, (_, i) => {
    const fields = { client: String(i % 7), user: i % 5 ? String(i % 3) : '', path: '/' + i % 4 };
    const time = Math.floor(i / 3) * 5000;
    return i % 2
      ? login(i + 1, time, { ...fields, outcome: i % 11 ? 'fail' : 'ok' })
      : request(i + 1, time, { ...fields, code: i % 6 ? 500 : 200 });
  }).reverse();
  const report = Analysis.run(events, config);
  const sorted = events.slice().sort((a, b) => a.time - b.time);
  sorted.forEach((event, i) => {
    const window = sorted.slice(0, i + 1).filter(e => e.time > event.time - 60000 && e.kind === event.kind);
    const byClient = window.filter(e => e.client === event.client);
    const byUser = window.filter(e => e.user === event.user);
    const byPath = window.filter(e => e.path === event.path);
    const expected = [];
    function check(rule, value, matching) {
      expected.push([rule, value, matching.length]);
      assert.deepEqual(Analysis.evidence(report, i, rule), matching);
    }
    if (event.kind === 'request') {
      if (byClient.length >= 3) check('traffic', byClient.length, byClient);
      const errors = byPath.filter(e => e.code >= 500).length;
      if (event.code >= 500 && byPath.length >= 3 && errors / byPath.length >= 0.35) check('error', errors, byPath);
    } else if (event.outcome === 'fail') {
      const failures = byClient.filter(e => e.outcome === 'fail').length;
      const clients = new Set(byUser.filter(e => e.outcome === 'fail').map(e => e.client));
      if (failures >= 2) check('login', failures, byClient);
      if (event.user && clients.size >= 2) check('account', clients.size, byUser);
    }
    assert.deepEqual(report.rows[i].hits.map(h => [h.rule, h.value, h.total]), expected);
    const explanations = Analysis.explain(report, i, config);
    const hits = explanations.filter(item => item.reason === 'hit');
    assert.deepEqual(hits, report.rows[i].hits.map(({ rule, group, total, value }) =>
      ({ rule, group, total, value, reason: 'hit' })));
  });
});

test('login explanations count the ordered prefix, keeping successes and excluding the left edge', () => {
  const config = Analysis.initial();
  config.window = 1;
  config.login.n = config.account.n = 2;
  const report = Analysis.run([
    login(1, 60000), login(2, 0), login(3, 1, { client: 'b' }),
    login(4, 1, { client: 'b' }), login(5, 500, { user: '' }),
    login(6, 60000, { outcome: 'ok' }), login(7, 60000, { user: '', outcome: 'ok' }),
    login(8, 60000, { client: 'c' })
  ], config);
  assert.equal(report.unordered, true);
  const before = structuredClone(report);
  assert.deepEqual(Analysis.explain(report, 4, config), [
    { rule: 'login', group: 'a', total: 2, value: 2, reason: 'hit' },
    { rule: 'account', group: 'u', total: 3, value: 2, reason: 'hit' }
  ]);
  assert.deepEqual(Analysis.explain(report, 5, config), [
    { rule: 'login', group: 'a', total: 3, value: 2, reason: 'success' },
    { rule: 'account', group: 'u', total: 4, value: 2, reason: 'success' }
  ]);
  assert.deepEqual(Analysis.explain(report, 6, config), [
    { rule: 'login', group: 'a', total: 4, value: 2, reason: 'success' },
    { rule: 'account', group: '', total: 0, value: 0, reason: 'no_user' }
  ]);
  assert.deepEqual(Analysis.explain(report, 7, config), [
    { rule: 'login', group: 'c', total: 1, value: 1, reason: 'below' },
    { rule: 'account', group: 'u', total: 5, value: 3, reason: 'hit' }
  ]);
  assert.deepEqual(report, before);
});

test('5xx explanations distinguish the current status, minimum, integer rate and exact threshold', () => {
  const config = Analysis.initial();
  config.minimum = 3;
  config.traffic.n = 4;
  config.error.n = 75;
  const events = [500, 499, 599, 503].map((code, i) => request(i + 1, 0, { code }));
  const report = Analysis.run(events, config);
  assert.deepEqual(report.rows.map((row, i) => Analysis.explain(report, i, config)[1]), [
    { rule: 'error', group: '/', total: 1, value: 1, reason: 'insufficient' },
    { rule: 'error', group: '/', total: 2, value: 1, reason: 'not_5xx' },
    { rule: 'error', group: '/', total: 3, value: 2, reason: 'below' },
    { rule: 'error', group: '/', total: 4, value: 3, reason: 'hit' }
  ]);
  assert.deepEqual(Analysis.explain(report, 3, config)[0],
    { rule: 'traffic', group: 'a', total: 4, value: 4, reason: 'hit' });
  assert.deepEqual(report.rows[3].hits.map(hit => hit.rule), ['traffic', 'error']);
  config.error.n = 67;
  const rounded = Analysis.run(events, config);
  assert.equal(Analysis.explain(rounded, 2, config)[1].reason, 'below');
  assert.deepEqual(rounded.rows[2].hits, []);
});

test('disabled takes precedence and preserves available counts even without stored hits', () => {
  const config = Analysis.initial();
  for (const rule of ['login', 'account', 'traffic', 'error']) config[rule].on = false;
  const report = Analysis.run([
    login(1, 0), login(2, 0, { outcome: 'ok' }), login(3, 0, { user: '' }),
    request(4, 0, { code: 500 }), request(5, 0, { client: 'b' })
  ], config);
  assert.deepEqual(report.alerts, []);
  assert.deepEqual(Analysis.explain(report, 1, config), [
    { rule: 'login', group: 'a', total: 2, value: 1, reason: 'disabled' },
    { rule: 'account', group: 'u', total: 2, value: 1, reason: 'disabled' }
  ]);
  assert.deepEqual(Analysis.explain(report, 2, config)[1],
    { rule: 'account', group: '', total: 0, value: 0, reason: 'disabled' });
  assert.deepEqual(Analysis.explain(report, 4, config), [
    { rule: 'traffic', group: 'b', total: 1, value: 1, reason: 'disabled' },
    { rule: 'error', group: '/', total: 2, value: 1, reason: 'disabled' }
  ]);
});

test('explanation lookups validate indices and configuration without extending report rows', () => {
  const report = Analysis.run([request(1, 0)]);
  assert.deepEqual(Analysis.explain(Analysis.run([]), 0), []);
  for (const index of [-1, 1, 0.5, '0', NaN, Infinity, null, undefined]) {
    assert.deepEqual(Analysis.explain(report, index), []);
  }
  assert.throws(() => Analysis.explain(report, 0, { ...Analysis.initial(), window: 0 }), RangeError);
  assert.equal(Analysis.explain(report, 0)[0].reason, 'below');
  assert.deepEqual(Object.keys(report.rows[0]).sort(), ['action', 'event', 'hits']);
});

test('自定义配置进入独立报告快照，后续编辑不改变窗口和命中解释', () => {
  const config=Analysis.initial();
  config.window=10;
  config.traffic.n=2;
  config.error.on=false;
  const report=Analysis.run([request(1,0),request(2,300000)],config);
  config.window=1;
  config.traffic.n=35;
  config.error.on=true;
  assert.equal(report.config.window,10);
  assert.equal(report.config.traffic.n,2);
  assert.equal(report.rows[1].action,'limit');
  assert.deepEqual(Analysis.explain(report,1).map(e=>e.reason),['hit','disabled']);
  assert.deepEqual(Analysis.explain(structuredClone(report),1),Analysis.explain(report,1));
  assert.throws(()=>{report.config.traffic.n=1;},TypeError);
  assert.throws(()=>{report.config.window=1;},TypeError);
});

test('invalid configuration and malformed events are rejected before analysis', () => {
  for (const [key, value] of [['window', 0], ['window', 1441], ['minimum', 1.5], ['minimum', 20001]]) {
    assert.throws(() => Analysis.run([], { ...Analysis.initial(), [key]: value }), RangeError);
  }
  for (const [key, value] of [['error', { n: 101 }], ['login', { n: 20001 }], ['traffic', { n: 0 }],
    ['login', { action: 'toString' }], ['account', { on: 'true' }]]) {
    const config = Analysis.initial();
    Object.assign(config[key], value);
    assert.throws(() => Analysis.run([], config), RangeError);
  }
  for (const invalid of [request(1, 1), request(0, 2), login(2, NaN), login(2, 2, { outcome: '' }),
    request(2, 2, { code: 600 }), request(2, 2, { truth: 'bad' })]) {
    assert.throws(() => Analysis.run([request(1, 0), invalid]), TypeError);
  }
});

test('结构化事件不会把缺失来源聚为一组，也不保留无效路径或越界时间', () => {
  const missing = Array.from({length: 6}, (_, i) => login(i + 1, i, {client: ''}));
  assert.throws(() => Analysis.run(missing), TypeError);
  const first = Date.parse('0001-01-01T00:00:00Z');
  const last = Date.parse('9999-12-31T23:59:59.999Z');
  for (const change of [
    {time:first-1}, {time:last+1}, {time:Number.MAX_SAFE_INTEGER}, {time:0.5},
    {client:' '}, {client:'a'.repeat(65)}, {client:123}, {user:null}, {user:' b'},
    {path:''}, {path:'/a?ref=local-marker'}, {path:'/a/../b'}, {path:['/a']}, {code:'200'}
  ]) {
    assert.throws(() => Analysis.run([request(1,0),request(2,1,change)]), error =>
      error instanceof TypeError && /输入序号 2/.test(error.message) && !error.message.includes('local-marker'));
  }
  const accepted = Analysis.run([request(1,last,{client:'a'.repeat(64)}),login(2,first,{user:''})]);
  assert.equal(accepted.unordered, true);
  assert.deepEqual(accepted.rows.map(row=>row.event.time), [first,last]);
});

test('复核只使用已校验的事件字段，调用方修改输入不会改变窗口及解释', () => {
  const source = Array.from({length: 6}, (_,i)=>login(i+1,i));
  source[1] = Object.freeze({...source[1], unused:'local-marker'});
  let group='a';
  source[2] = Object.freeze({...source[2], get client() {return group;}});
  const report=Analysis.run(source);
  source[0].client = group = 'b';
  source[5].time = 600000;
  source[5].truth = 'risk';
  assert.equal(report.rows[5].event.truth,'normal');
  assert.equal(report.stats.all.fp,1);
  assert.equal(Analysis.explain(report,5)[0].reason,'hit');
  assert.deepEqual(ids(report,5,'login'),[1,2,3,4,5,6]);
  assert.doesNotMatch(JSON.stringify(report), /local-marker/);
  assert.throws(()=>{report.rows[0].event.client='c';}, TypeError);
});
