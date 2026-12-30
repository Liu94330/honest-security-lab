'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Analysis = require('../src/analysis.js');
const Insights = require('../src/insights.js');

function event(id, time, fields = {}) {
  return { id, time, kind: 'request', client: 'Alpha', user: '', path: '/Health',
    code: 200, outcome: '', truth: 'normal', ...fields };
}

function example() {
  const config = Analysis.initial();
  config.traffic = { on: true, n: 2, action: 'allow' };
  config.login.n = 1;
  config.account.n = 1;
  const failure = { kind: 'login', outcome: 'fail', user: 'Bob', path: '/Login', code: 401 };
  return Analysis.run([
    event(1, 59999),
    event(2, 60000),
    event(3, 60000, { ...failure, truth: 'risk' }),
    event(4, 180000, { ...failure, truth: 'unknown' }),
    event(5, 180001, { client: 'Beta', truth: 'risk' }),
    event(6, 240000, { client: 'Delta', truth: 'unknown' })
  ], config);
}

test('UTC bins include their left edge and count matching rows once across rules', () => {
  const report = example();
  const bins = Insights.series(report, 1);
  assert.deepEqual(bins, [
    { from: 0, until: 60000, volume: 1, matches: 0, deny: 0, pending: 0 },
    { from: 60000, until: 120000, volume: 2, matches: 2, deny: 1, pending: 3 },
    { from: 120000, until: 180000, volume: 0, matches: 0, deny: 0, pending: 0 },
    { from: 180000, until: 240000, volume: 2, matches: 1, deny: 1, pending: 0 },
    { from: 240000, until: 300000, volume: 1, matches: 0, deny: 0, pending: 0 }
  ]);
  assert.deepEqual(Insights.series(report, 5), [
    { from: 0, until: 300000, volume: 6, matches: 3, deny: 2, pending: 3 }
  ]);
  for (const range of bins) {
    assert.equal(Insights.select(report, { range }).length, range.volume);
    assert.equal(Insights.select(report, { range, rule: 'any' }).length, range.matches);
    assert.equal(Insights.select(report, { range, action: 'deny' }).length, range.deny);
  }
});

test('reviews change pending totals only in the first bin of each alert', () => {
  const report = example();
  const reviews = new Map([[0, 'reviewed'], [1, 'reviewed']]);
  const bins = Insights.series(report, 1, reviews);
  assert.deepEqual(bins.map(bin => bin.pending), [0, 1, 0, 0, 0]);
  reviews.set(2, 'reviewed');
  assert.ok(Insights.series(report, 1, reviews).every(bin => !bin.pending));
  assert.equal(Insights.series(report, 1)[1].pending, 3);
  assert.deepEqual(bins.map(bin => bin.matches), [0, 2, 0, 1, 0]);
});

test('sparse multi-year data widens bins while keeping every event exactly once', () => {
  const start = Date.UTC(2020, 0, 1, 0, 2, 17);
  const end = Date.UTC(2025, 6, 1, 11, 12, 13);
  const report = Analysis.run([event(1, end), event(2, start), event(3, start + 1)]);
  const bins = Insights.series(report, 1);
  assert.ok(bins.length > 1 && bins.length <= 91);
  const width = bins[0].until - bins[0].from;
  assert.ok(width > 60000 && width % 60000 === 0);
  assert.equal(bins[0].from % width, 0);
  assert.equal(bins[0].volume, 2);
  assert.equal(bins.at(-1).volume, 1);
  assert.ok(bins.slice(1, -1).every(bin => !bin.volume));
  for (let i = 1; i < bins.length; i++) assert.equal(bins[i - 1].until, bins[i].from);
  assert.deepEqual(bins.flatMap(range => Insights.select(report, { range })), [1, 0, 2]);
});

test('result filters use detections including allow actions and exclude unlabeled rows from errors', () => {
  const report = example();
  assert.deepEqual(report.rows.map(Insights.outcome), ['tn', 'fp', 'tp', 'unknown', 'fn', 'unknown']);
  assert.equal(report.stats.policy.fp, 0);
  assert.equal(report.stats.all.fp, 1);
  assert.deepEqual(Insights.select(report, { result: 'fp', action: 'allow' }), [1]);
  assert.deepEqual(Insights.select(report, { result: 'fn' }), [4]);
  assert.deepEqual(Insights.select(report, { result: 'unknown' }), [5, 3]);
  for (const result of ['tp', 'fp', 'tn', 'fn', 'unknown']) {
    assert.equal(Insights.select(report, { result }).length, report.stats.all[result]);
  }
});

test('filters combine by intersection, returning report indices in reverse order', () => {
  const report = example();
  assert.deepEqual(Insights.select(report), [5, 4, 3, 2, 1, 0]);
  assert.deepEqual(Insights.select(report, { rule: 'any' }), [3, 2, 1]);
  assert.deepEqual(Insights.select(report, { rule: 'account', kind: 'request' }), []);
  assert.deepEqual(Insights.select(report, { query: '  ALpHa  ' }), [3, 2, 1, 0]);
  assert.deepEqual(Insights.select(report, { query: '/heaLTH' }), [5, 4, 1, 0]);
  assert.deepEqual(Insights.select(report, { query: '401' }), [3, 2]);
  assert.deepEqual(Insights.select(report, { query: '   ' }), [5, 4, 3, 2, 1, 0]);
  assert.deepEqual(Insights.select(report, { query: 'boB', rule: 'login', action: 'deny',
    kind: 'login', range: { from: 60000, until: 180000 }, result: 'tp' }), [2]);
});

test('empty reports, supported intervals and invalid intervals', () => {
  const empty = Analysis.run([]);
  assert.deepEqual(Insights.select(empty), []);
  for (const minutes of [1, 2, 5, 10, 30, 60]) {
    assert.deepEqual(Insights.series(empty, minutes), []);
    const bins = Insights.series(Analysis.run([event(1, 0)]), minutes);
    assert.equal(bins.length, 1);
    assert.equal(bins[0].until, minutes * 60000);
  }
  for (const invalid of [0, 3, 61, '1', NaN]) {
    assert.throws(() => Insights.series(empty, invalid), RangeError);
  }
});

test('变更前后使用同一份事件，预览不会改写已应用的报告', () => {
  const source = require('../src/data').create('slow');
  const cfg = Analysis.initial();
  const original = Analysis.run(source, cfg);
  const before = Insights.summary(original);
  const after = Insights.summary(Analysis.run(source, { ...cfg, window:10 }));
  assert.deepEqual([before.fn, after.fn, before.deny, after.deny], [44, 5, 0, 39]);
  assert.equal(cfg.window,5);
  assert.deepEqual(Insights.summary(original),before);
  assert.equal(before.groups,0);
  assert.equal(after.groups,1);
});

test('按评测行追溯误报、漏报与混淆矩阵逐项对齐，包括策略允许的命中', () => {
  const report = example();
  const summary = Insights.summary(report);
  assert.equal(summary.deny + summary.allow + summary.limit, report.rows.length);
  assert.equal(summary.matched,3);
  assert.equal(summary.fp,1);
  assert.equal(summary.policyFP,0);
  for(const [basis, stat] of Object.entries(report.stats)) {
    for(const result of ['fp','fn','tn','tp','unknown']) {
      const indexes = Insights.select(report, {basis,result});
      assert.equal(indexes.length,stat[result],basis+' '+result);
      for(const i of indexes) assert.equal(Insights.classify(report.rows[i],basis),result);
    }
  }
});

test('空数据和全部未标注时，预览不会将无法评估显示为零误报', () => {
  for(const rows of [[],[event(1,0,{truth:'unknown'})]]) {
    const summary=Insights.summary(Analysis.run(rows));
    for(const key of ['fp','fn','policyFP','policyFN']) assert.equal(summary[key],null);
    assert.equal(summary.allow,rows.length);
  }
});

test('变更预览区分缺正常样本、缺风险样本与确实为零的结果', () => {
  for(const [truth,fp,fn] of [['normal',0,null],['risk',null,1]]) {
    const s=Insights.summary(Analysis.run([event(1,0,{truth}),event(2,1,{truth:'unknown'})]));
    assert.deepEqual([s.fp,s.fn,s.policyFP,s.policyFN],[fp,fn,fp,fn]);
  }
});

test('共享出口重试场景中，两条限流规则的共同命中只影响一次最终决策', () => {
  const report=Analysis.run(require('../src/data').create('overlap'));
  const counts=Insights.contributions(report);
  assert.deepEqual(counts.traffic,{only:12,shared:14,changed:12});
  assert.deepEqual(counts.error,{only:20,shared:14,changed:20});
  assert.deepEqual(counts.login,{only:0,shared:0,changed:0});
  assert.equal(report.stats.all.fp,46);
  assert.equal(Insights.summary(report).fn,null);
  const selected=Insights.select(report,{impact:{rule:'traffic',metric:'shared'},result:'fp'});
  assert.equal(selected.length,14);
  for(const index of selected) {
    const row=report.rows[index];
    assert.equal(row.action,'limit');
    assert.equal(Insights.impact(report,row,'error').fallback,'limit');
    assert.equal(Insights.impact(report,row,'login'),null);
  }
});

test('逐一关闭规则后完整重算，核对重叠、独有及改变决策数和追溯条件', () => {
  const events=[
    event(1,0,{code:503}),event(2,0,{truth:'unknown'}),event(3,0,{code:503,truth:'risk'}),
    event(4,60000,{kind:'login',outcome:'fail',user:'test',code:401}),
    event(5,60001,{kind:'login',outcome:'fail',user:'',code:401,truth:'unknown'})
  ];
  const actions=['allow','limit','deny'];
  for(const a of actions) for(const b of actions) {
    const config=Analysis.initial();
    config.minimum=1;
    for (const rule of ['traffic','login']) config[rule]={on:true,n:1,action:a};
    for (const rule of ['error','account']) config[rule]={on:true,n:1,action:b};
    const report=Analysis.run(events,config);
    const counts=Insights.contributions(report);
    for(const rule of ['traffic','error','login','account']) {
      const disabled=Analysis.run(events,{...config,[rule]:{...config[rule],on:false}});
      const expected={only:[],shared:[],changed:[]};
      for(let i=events.length-1;i>=0;i--) {
        const row=report.rows[i], other=disabled.rows[i];
        const effect=Insights.impact(report,row,rule);
        if(row.hits.length===other.hits.length) {
          assert.equal(effect,null);
          continue;
        }
        assert.equal(effect.fallback,other.action);
        expected[other.hits.length?'shared':'only'].push(i);
        if(row.action!==other.action) expected.changed.push(i);
      }
      for(const [metric,indices] of Object.entries(expected)) {
        assert.deepEqual(Insights.select(report,{impact:{rule,metric}}),indices);
        assert.equal(counts[rule][metric],indices.length);
      }
      assert.deepEqual(Insights.contributions(disabled)[rule],{only:0,shared:0,changed:0});
    }
  }
  assert.deepEqual(Insights.contributions(Analysis.run([])).error,{only:0,shared:0,changed:0});
});
