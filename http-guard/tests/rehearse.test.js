'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { compileFunction } = require('node:vm');
const test = require('node:test');
const { rehearse } = require('../rehearse.js');
const { readConfig, configId } = require('../policy.js');

const file = path.join(__dirname, '..', 'guard.json');
const baseline = readConfig(file);
const expected = { tp: 2, fp: 1, tn: 4, fn: 1, evaluated: 8 };

test('enforce counts one false positive and one missed risk on the fixed local exercise', async () => {
  const report = await rehearse();
  assert.equal(report.configId, configId(baseline));
  assert.equal(report.mode, 'enforce');
  assert.deepEqual(report.anomalies, []);
  assert.deepEqual(report.proposed, expected);
  assert.deepEqual(report.actual, expected);
  assert.deepEqual(report.samples.map(s => [s.id, s.label, s.rule, s.httpStatus]), [
    ['R01', 'normal', 'allow', 200],
    ['R02', 'risk', 'allow', 200],
    ['R03', 'risk', 'method', 405],
    ['R04', 'normal', 'path', 403],
    ['R05', 'normal', 'allow', 200],
    ['R06', 'normal', 'allow', 200],
    ['R07', 'normal', 'allow', 200],
    ['R08', 'risk', 'rate', 429]
  ]);
  for (const sample of report.samples) {
    assert.ok(sample.auditId != null);
    assert.equal(sample.proposedBlock, sample.actualBlock);
    assert.equal(sample.forwarded, !sample.actualBlock);
    assert.equal(sample.upstreamResponded, sample.forwarded);
    assert.equal(sample.upstreamReached, sample.forwarded);
  }
});

test('observe replays the same judgments without applying policy blocks, ignoring supplied ports', async () => {
  const settings = { ...baseline, mode: 'observe', listenPort: 51231, upstreamPort: 51232 };
  const report = await rehearse(settings);
  assert.equal(report.mode, 'observe');
  assert.equal(report.configId, configId({ ...baseline, mode: 'observe' }));
  assert.deepEqual(report.anomalies, []);
  assert.deepEqual(report.proposed, expected);
  assert.deepEqual(report.actual, { tp: 0, fp: 0, tn: 5, fn: 3, evaluated: 8 });
  assert.deepEqual(report.samples.map(s => s.proposedStatus), [0, 0, 405, 403, 0, 0, 0, 429]);
  for (const sample of report.samples) {
    assert.equal(sample.httpStatus, 200);
    assert.equal(sample.actualBlock, false);
    assert.equal(sample.forwarded, true);
    assert.equal(sample.upstreamReached, true);
  }
});

test('resource errors are excluded from both matrices, including proposed blocks in observe mode', async () => {
  const limits = { ...baseline.limits, maxResponseBytes: 1 };
  const report = await rehearse({ ...baseline, mode: 'observe', limits });
  const failed = report.samples.filter(sample => sample.anomaly);
  assert.ok(failed.some(sample => sample.id === 'R03'));
  assert.ok(failed.some(sample => sample.id === 'R04'));
  assert.equal(report.anomalies.length, failed.length);
  for (const sample of failed) {
    assert.equal(sample.anomaly, 'upstream_size');
    assert.equal(sample.httpStatus, 502);
    assert.equal(sample.actualBlock, null);
    assert.equal(sample.proposedBlock, null);
    assert.equal(sample.forwarded, true);
    assert.equal(sample.upstreamResponded, false);
    assert.equal(sample.upstreamReached, null);
  }
  for (const counts of [report.proposed, report.actual]) {
    assert.equal(counts.tp + counts.fp, 0);
    assert.equal(counts.evaluated, report.samples.length - failed.length);
    assert.equal(counts.evaluated, counts.tp + counts.fp + counts.tn + counts.fn);
  }
});

test('no request, destination or repetition overrides are accepted', async () => {
  for (const key of ['target', 'requests', 'iterations']) {
    await assert.rejects(rehearse({ ...baseline, [key]: 1 }), TypeError);
  }
  await assert.rejects(rehearse('file:///guard.json'), TypeError);
});

test('启动和演练 CLI 不回显底层异常详情，失败仍返回非零状态', async () => {
  const folder = path.join(__dirname, '..');
  const marker = 'synthetic-diagnostic-marker';
  for (const name of ['start.js','rehearse.js']) {
    let calls = 0;
    let output = '';
    const main = { exports: {} };
    const modules = {
      'node:http': require('node:http'), 'node:path': path,
      './policy': require('../policy.js'), './policy.js': require('../policy.js')
    };
    const failing = { startGuard: async () => { calls++; throw new TypeError(marker); } };
    function load(ref) {
      if (ref === './server' || ref === './server.js') return failing;
      return modules[ref];
    }
    load.main = main;
    const channel = { write: text => { output += text; } };
    const cli = {argv:['node',name], stdout:channel, stderr:channel};
    const source = readFileSync(path.join(folder,name),'utf8');
    compileFunction(source,['require','module','process','__dirname'])(load,main,cli,folder);
    await new Promise(setImmediate);
    assert.equal(calls,1);
    assert.equal(cli.exitCode,1);
    assert.ok(output.length > 0 && !output.includes(marker), '不应输出未审核的异常文本');
  }
});
