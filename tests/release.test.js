'use strict';

// Read-only checks of a proposed release tree. Do not open unlisted files,
// traverse local browser profiles or print imported values on failure.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const allowed = new Set([
  '.gitignore', '.gitattributes', 'README.md', 'RELEASE-CHECKLIST.md', 'index.html',
  'LICENSE',
  'examples/events.csv', 'src/emblem.svg', 'src/lab.css', 'src/desk.css',
  ...['analysis','data','desk','insights','lab','planner','probe','ui'].map(n=>'src/'+n+'.js'),
  ...['analysis','data','insights','offline','planner','probe','release'].map(n=>'tests/'+n+'.test.js'),
  'http-guard/README.md', 'http-guard/guard.json',
  ...['policy','rehearse','server','start','transport'].map(n=>'http-guard/'+n+'.js'),
  ...['forward','policy','rehearse','resources'].map(n=>'http-guard/tests/'+n+'.test.js')
]);

function readCandidate(name) {
  assert.ok(allowed.has(name));
  let file = root;
  const parts = name.split('/');
  for (const part of parts.slice(0,-1)) {
    file = path.join(file,part);
    assert.ok(fs.lstatSync(file).isDirectory(), '清单目录含链接或类型异常');
  }
  file = path.join(file,parts.at(-1));
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink === 1, '清单文件含链接或类型异常');
  return new TextDecoder('utf-8', {fatal:true}).decode(fs.readFileSync(file));
}

function inspectTree(strict, list = dir => fs.readdirSync(path.join(root,dir), {withFileTypes:true})) {
  const dirs = new Set([...allowed].map(file=>path.posix.dirname(file)));
  const found = new Set();
  function inspect(dir) {
    for (const entry of list(dir)) {
      const name = path.posix.join(dir,entry.name);
      if (entry.isDirectory() && dirs.has(name)) inspect(name);
      else if (allowed.has(name)) {
        assert.ok(entry.isFile(), '清单条目不是普通文件');
        found.add(name);
      } else if (strict) {
        assert.fail('存在清单外条目或链接，请人工检查，不要打包工作目录');
      }
    }
  }
  inspect('');
  return found;
}

test('发布清单逐项对应候选文件，核对额外文件仅看目录项', () => {
  const listed = new Set(['RELEASE-CHECKLIST.md']);
  const table = readCandidate('RELEASE-CHECKLIST.md').split('## 资料依据')[0];
  for (const [,file] of table.matchAll(/\]\(([^)]+)\)/g)) listed.add(file);
  assert.ok(listed.size === allowed.size && [...allowed].every(f=>listed.has(f)), '文档与候选清单不同步');
  assert.equal(inspectTree(process.argv.includes('--strict')).size,allowed.size,'缺少候选文件');
});

test('严格模式拒绝版本历史、浏览器目录、私有数据、系统文件与链接，且不进入额外目录', () => {
  for (const name of ['.qa','.git','__MACOSX','.DS_Store','local.json','extra.csv','extra.log','link']) {
    const list = dir => {
      assert.equal(dir,'');
      return [{name, isDirectory:()=>['.qa','.git','__MACOSX'].includes(name), isFile:()=>false}];
    };
    assert.equal(inspectTree(false,list).size,0);
    assert.throws(()=>inspectTree(true,list), /清单外条目/);
  }
  const linked = () => [{name:'index.html',isDirectory:()=>false,isFile:()=>false}];
  assert.throws(()=>inspectTree(true,linked), /普通文件/);
});

test('显式模块引用限于已核对的 Node 内置模块与清单内源码', () => {
  const builtins = new Set(['assert/strict','child_process','crypto','events','fs','http','net',
    'path','perf_hooks','readline','test','timers/promises','util','vm'].map(s=>'node:'+s));
  for (const file of allowed) {
    if (!file.endsWith('.js')) continue;
    const source = readCandidate(file);
    const calls = source.matchAll(/\brequire(?:\.resolve)?\s*\(([^)]*)\)/g);
    for (const [,argument] of calls) {
      const ref = /^\s*(['"])([^'"]+)\1\s*$/.exec(argument)?.[2];
      if (builtins.has(ref)) continue;
      assert.ok(ref && /^\.\.?\//.test(ref), '未核对的模块引用 '+file);
      const target = path.posix.join(path.posix.dirname(file),ref);
      assert.ok(allowed.has(target) || allowed.has(target+'.js'), '模块超出清单 '+file);
    }
    assert.ok(!/\bimport\s*\(|^\s*(?:import|export)\s+/m.test(source), '发现新的模块加载方式 '+file);
  }
});

test('候选文本不应含常见密钥、令牌、本机用户目录或二进制载荷', () => {
  const markers = [
    /-----BEGIN [A-Z\d ]*(?:PRIVATE KEY|CERTIFICATE|PUBLIC KEY)-----/,
    /\b(?:gh[pousr]_[\w-]{20,}|github_pat_\w{24,}|(?:AKIA|ASIA)[A-Z\d]{16}|sk-[\w-]{20,}|xox[baprs]-[\w-]{10,})/,
    /\beyJ[\w-]{12,}\.[\w-]{10,}\.[\w-]{10,}/,
    /(?:\/(?:Users|home)\/[^/\s]+\/|[A-Za-z]:\\Users\\[^\\\s]+\\)/i,
    /\x00|;base64,[A-Za-z0-9+/]{64,}/
  ];
  for (const file of allowed) {
    const text = readCandidate(file);
    assert.ok(!markers.some(re=>re.test(text)), '疑似敏感内容，请在本机核对 '+file);
  }
});
