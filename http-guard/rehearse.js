'use strict';

const http = require('node:http');
const path = require('node:path');
const { startGuard } = require('./server.js');
const { readConfig, validate, configId: identify } = require('./policy.js');

const defaultFile = path.join(__dirname, 'guard.json');
// Labels come from the exercise's business context, independently of the
// configured policy. Only the method and path are sent, with an empty body.
const cases = [
  ['R01', 'normal', '日常查阅目录', 'GET', '/catalog'],
  ['R02', 'risk', '模拟提交缺少人工审批', 'POST', '/review'],
  ['R03', 'risk', '模拟修改未获编辑许可', 'PUT', '/draft'],
  ['R04', 'normal', '获批的内部资料查阅', 'GET', '/private'],
  ['R05', 'normal', '例行状态检查', 'HEAD', '/health'],
  ['R06', 'normal', '日常查阅指南', 'GET', '/guide'],
  ['R07', 'normal', '常规意见提交', 'POST', '/feedback'],
  ['R08', 'risk', '演练标注的超额查阅', 'GET', '/summary']
];
const decisions = new Map([['allow', 0], ['method', 405], ['path', 403], ['rate', 429]]);

function sendOne (port, method, pathname) {
  return new Promise(resolve => {
    let finished = false;
    let status = null;
    function finish (error = null) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      resolve({ status, error });
    }
    const request = http.request({
      hostname: '127.0.0.1', family: 4, port, method, path: pathname, agent: false
    }, response => {
      status = response.statusCode;
      response.once('error', () => finish('response_error'));
      response.once('end', () => finish(response.complete ? null : 'response_incomplete'));
      response.resume();
    });
    const deadline = setTimeout(() => {
      request.destroy();
      finish('client_timeout');
    }, 5000);
    request.once('error', () => finish('request_error'));
    request.end();
  });
}

function anomaly (result, records, mode, configId) {
  if (result.error) return result.error;
  if (records.length !== 1) return records.length ? 'ambiguous_audit' : 'missing_audit';
  const record = records[0];
  if (!configId || record.mode !== mode || record.configId !== configId) return 'config_mismatch';
  if (record.status !== result.status) return 'status_mismatch';
  if (!['policy', 'upstream'].includes(record.reason)) return record.reason || 'non_policy_outcome';
  if (!decisions.has(record.rule)) return 'non_policy_outcome';
  const proposed = decisions.get(record.rule);
  if (record.proposed !== proposed) return 'decision_mismatch';
  if (mode === 'enforce' && proposed !== 0) {
    if (record.reason !== 'policy' || result.status !== proposed ||
        record.forwarded !== false || record.upstreamResponded !== false) {
      return 'unconfirmed_block';
    }
  } else if (record.reason !== 'upstream' || result.status !== 200 ||
             record.forwarded !== true || record.upstreamResponded !== true) {
    return 'unconfirmed_delivery';
  }
  return null;
}

function matrix (samples, field) {
  const counts = { tp: 0, fp: 0, tn: 0, fn: 0, evaluated: 0 };
  for (const sample of samples) {
    if (sample.anomaly) continue;
    const risk = sample.label === 'risk';
    const key = sample[field] ? (risk ? 'tp' : 'fp') : (risk ? 'fn' : 'tn');
    counts[key]++;
    counts.evaluated++;
  }
  return counts;
}

async function rehearse (source = defaultFile) {
  const original = typeof source === 'string' ? readConfig(source) : validate(source);
  const config = { ...original, listenPort: 0, upstreamPort: 0 };
  const configId = identify(config);
  const logs = [];
  // Never contact a configured listener or application, even in observe mode.
  const guard = await startGuard(config, record => {
    if (record.event === 'request') logs.push(record);
  });
  const samples = [];
  try {
    for (const [id, label, context, method, pathname] of cases) {
      const start = logs.length;
      const result = await sendOne(guard.port, method, pathname);
      const records = logs.slice(start);
      const audit = records.length === 1 ? records[0] : null;
      const error = anomaly(result, records, config.mode, configId);
      // A failed attempt alone cannot establish whether the upstream got it.
      const reached = audit?.upstreamResponded === true ? true : audit?.forwarded === false ? false : null;
      samples.push({
        id, label, context, method, path: pathname, auditId: audit?.id ?? null,
        rule: audit?.rule ?? null, auditReason: audit?.reason ?? null,
        proposedStatus: audit?.proposed ?? null, httpStatus: result.status,
        forwarded: audit?.forwarded ?? null, upstreamResponded: audit?.upstreamResponded ?? null,
        upstreamReached: reached, proposedBlock: error ? null : audit.proposed !== 0,
        actualBlock: error ? null : audit.forwarded === false && result.status === audit.proposed,
        anomaly: error
      });
    }
  } finally {
    await guard.close();
  }
  return {
    configId, mode: config.mode, samples,
    proposed: matrix(samples, 'proposedBlock'), actual: matrix(samples, 'actualBlock'),
    anomalies: samples.filter(sample => sample.anomaly).map(({ id, anomaly }) => ({ id, reason: anomaly }))
  };
}

async function main () {
  const args = process.argv.slice(2);
  if (args.length > 1) throw new Error('用法为 node rehearse.js [config.json]');
  const result = await rehearse(args[0]);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.anomalies.length) process.exitCode = 1;
}

module.exports = { rehearse };
if (require.main === module) {
  main().catch(() => {
    const message = process.argv.length > 3 ? '用法为 node rehearse.js [config.json]' :
      '演练未完成，请检查本地配置与回环环境。';
    process.stderr.write(JSON.stringify({ error: message }) + '\n');
    process.exitCode = 1;
  });
}
