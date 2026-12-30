'use strict';

const path = require('node:path');
const { readConfig, validate, configId } = require('./policy');
const { startGuard } = require('./server');

// Only locally written usage messages may be printed verbatim.
class UsageError extends TypeError {}

function resolveOptions(args) {
  const flags = new Set();
  let file = path.join(__dirname, 'guard.json');
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (flags.has(key) || !['--config', '--observe', '--check', '--local-fixture'].includes(key)) {
      throw new UsageError('参数无效');
    }
    flags.add(key);
    if (key === '--config') {
      file = args[++i];
      if (!file || file.startsWith('--')) throw new UsageError('缺少配置');
    }
  }
  let source;
  try { source = readConfig(file); }
  catch { throw new UsageError('无法读取有效的 HTTP 防御配置。'); }
  const observe = flags.has('--observe');
  const check = flags.has('--check');
  if (!check && source.upstreamPort !== 0 && !flags.has('--local-fixture')) {
    throw new UsageError('请先确认你有权使用该 127.0.0.1 上游，再以 --local-fixture 显式确认。程序无法核验授权。');
  }
  const effective = observe ? validate({ ...source, mode: 'observe' }) : source;
  return {
    effective, check,
    selection: {
      event: 'config', fileId: configId(source), configId: configId(effective),
      mode: effective.mode, override: observe ? 'observe' : null, checkOnly: check,
      upstream: source.upstreamPort ? 'configured-loopback' : 'built-in',
      operatorConfirmed: Boolean(source.upstreamPort && flags.has('--local-fixture'))
    }
  };
}

async function main() {
  const { selection, check, effective } = resolveOptions(process.argv.slice(2));
  const log = record => process.stdout.write(JSON.stringify(record) + '\n');
  log(selection);
  if (check) return;
  const local = await startGuard(effective, log);
  const stop = () => local.close().catch(() => { process.exitCode = 1; });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (require.main === module) {
  main().catch(error => {
    const reason = error instanceof UsageError ? error.message :
      error?.code === 'EADDRINUSE' ? '本机端口已占用，未启动' : '启动失败，检查本机配置和端口';
    process.stderr.write(JSON.stringify({ event: 'startup_rejected', reason }) + '\n');
    process.exitCode = 1;
  });
}
module.exports = { resolveOptions };
