'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, statSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => readFileSync(path.join(__dirname, '..', name), 'utf8');
const html = read('index.html');
const sources = Array.from(html.matchAll(/<script src="([^"]+)"/g), match => match[1]);

test('入口引用的脚本、样式、徽标和文档相对链接均有同目录文件', () => {
  const refs = Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g), m => m[1]);
  assert.ok(refs.includes('src/lab.css') && refs.includes('src/desk.css'));
  assert.ok(refs.includes('src/emblem.svg') && refs.includes('src/lab.js'));
  for (const file of refs) {
    assert.match(file, /^src\/[\w.-]+$/);
    assert.ok(read(file).length > 0, file);
  }
  for (const doc of ['README.md', 'RELEASE-CHECKLIST.md', 'http-guard/README.md']) {
    for (const [, file] of read(doc).matchAll(/\]\(([^)]+)\)/g)) {
      if (file.startsWith('https://')) continue; // No requests during tests.
      assert.ok(!file.includes('..') && !path.isAbsolute(file));
      assert.ok(statSync(path.join(__dirname, '..', path.dirname(doc), file)).isFile(), file);
    }
  }
  assert.match(read('src/lab.css'), /\.brand img\s*\{[^}]*width:\s*\d+px/);
});

test('页面限制外部连接，运行时代码不应引入上传、持久化或远程资源', () => {
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /form-action 'none'/);
  assert.match(html, /script-src 'self'/);
  for (const file of [...sources, 'src/lab.css', 'src/desk.css']) {
    assert.doesNotMatch(read(file),
      /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|serviceWorker|importScripts)\b|document\.cookie|https?:\/\/|@import\s/);
  }
  assert.match(read('.gitignore'), /^\.qa\/$/m);
  assert.match(read('.gitattributes'), /^\/\.qa export-ignore$/m);
  assert.match(read('.gitignore'), /^local\*\.json$/m);
  assert.match(read('.gitattributes'), /^local\*\.json export-ignore$/m);
  assert.match(read('src/desk.js'), /<form id="desk-editor"[^>]*spellcheck="false"/);
});

test('随附 CSV 与真实导入入口使用同一解析和分析逻辑', () => {
  const { events, skipped } = require('../src/data').parseCSV(read('examples/events.csv'));
  const report = require('../src/analysis').run(events);
  assert.equal(events.length, 12);
  assert.equal(skipped, 0);
  assert.equal(report.alerts.length, 1);
  assert.equal(report.alerts[0].count, 2);
  assert.equal(report.stats.all.unknown, 1);
});

// A minimal host for delegation regressions, not a substitute for layout or browser checks.
function pageHost(initialEvents) {
  const listeners = {};
  const confirmation = {};
  const part = () => ({
    innerHTML: '', addEventListener() {}, close() {this.open=false;}, showModal() {this.open=true;},
    replaceChildren() {this.innerHTML='';confirmation.click=null;},
    setAttribute() {}, classList: { remove() {} }
  });
  const parts = Object.fromEntries(['#overlay','#nav','#view','#top','.popup','[data-act=choose]']
    .map(key => [key, part()]));
  parts['#overlay [data-act="apply"]']={addEventListener:(key,fn)=>{confirmation[key]=fn;}};
  const document = {
    querySelector: selector => parts[selector] || null,
    addEventListener: (event, fn) => { listeners[event] = fn; },
    body: part(), getElementById:()=>({classList:{add(){}}})
  };
  const context = vm.createContext({
    document, window: { scrollTo() {}, addEventListener() {} },
    ResizeObserver: class { disconnect() {} }, TextEncoder,
    FormData: class { constructor(form){return form.fields;} },
    setTimeout(){},clearTimeout(){}
  });
  for (const file of sources) {
    if (file === 'src/lab.js' && initialEvents) {
      context.LabData = {...context.LabData,create:()=>initialEvents};
    }
    vm.runInContext(read(file), context, { filename: file });
  }
  const press = (act,v) => {
    const button = { ...part(), dataset: {act, v}, type: 'submit', form: null };
    listeners.click({target: {closest: () => button}});
  };
  const content = () => parts['#view'].innerHTML;
  return {parts,content,press,listeners,confirmation};
}

test('两万条事件中仅一条限流时，展示的比例不会舍入到零或满额', () => {
  const events=Array.from({length:20000},(_,i)=>({
    id:i+1, time:Date.UTC(2026,4,18)+i, kind:'request', client:i<35?'shared':'desk-'+i,
    user:'', path:'/home', code:200, outcome:'', truth:'normal'
  }));
  const {content,press}=pageHost(events);
  assert.ok(content().includes('0.005%'));
  assert.ok(content().includes('99.995%'));
  assert.ok(content().includes('0.0%'));
  press('nav','lab');
  assert.ok(content().includes('0.005%'));
});

test('无所属表单的按钮即便默认 type 为 submit，也会打开菜单与导航页面', () => {
  const {parts,content,press} = pageHost();
  assert.match(content(), /2,137/);
  parts['.popup'].hidden = true;
  press('choose');
  assert.equal(parts['.popup'].hidden, false);
  press('scene','shared');
  assert.match(content(), /1,816/);
  press('nav','alerts');
  assert.match(content(), /<h1>告警复核/);
  press('nav','events');
  assert.match(content(), /<h1>事件明细/);
  press('nav','plan');
  assert.match(content(), /资产清单/);
  press('nav','probe');
  assert.match(content(), /未实现/);
  assert.doesNotMatch(content(), /本次通过/);
});

test('主样式载入后隐藏提示，徽标不依赖 CSS 也有固定尺寸', () => {
  const {parts}=pageHost();
  assert.match(html, /id="style-warning"[^>]*>[^<]*lab\.css/);
  assert.match(read('src/lab.css'), /#style-warning\s*\{display:none/);
  assert.match(parts['#nav'].innerHTML, /<img src="src\/emblem\.svg" width="37" height="41"/);
});

test('场景评测可追溯多规则命中，事件详情解释关闭一条规则后的模拟动作', () => {
  const {parts,content,press}=pageHost();
  press('scene','overlap');
  press('nav','lab');
  assert.match(content(),/单条规则的作用/);
  assert.match(content(),/data-v="traffic\/shared"[^>]*>14<\/button>/);
  press('impact','traffic/shared');
  assert.match(content(),/请求突增 · 共同命中/);
  assert.match(content(),/共 14 条/);
  const index=content().match(/data-act="event" data-v="(\d+)"/)[1];
  press('event',index);
  assert.equal(parts['#overlay'].innerHTML.match(/其他规则仍会命中，模拟决策仍为「限流」/g).length,2);
  press('close');
  press('reset');
  assert.match(content(),/共 1,719 条/);
  press('impact','traffic/changed');
  assert.match(content(),/共 12 条/);
  press('erase','events');
  press('nav','lab');
  assert.doesNotMatch(content(),/单条规则的作用/);
  assert.match(content(),/没有带标签的事件/);
});

test('应用前必须先预览，取消后保留原规则，确认后才提交预览快照', () => {
  const {parts,content,press,listeners,confirmation}=pageHost();
  press('scene','slow');
  press('nav','rules');
  const fields = new Map([['window','10'],['minimum','15']]);
  const initial = require('../src/analysis').initial();
  for(const key of ['login','account','traffic','error']) {
    fields.set('on-'+key,'on');
    fields.set(key,String(initial[key].n));
    fields.set('act-'+key,initial[key].action);
  }
  const submit=()=>listeners.submit({target:{id:'policy',fields},preventDefault(){}});
  submit();
  assert.match(parts['#overlay'].innerHTML,/规则变更预览/);
  assert.match(parts['#overlay'].innerHTML,/39 条模拟决策变化/);
  assert.match(content(),/<h1>规则与策略/);
  press('close');
  assert.equal(confirmation.click,null);
  press('nav','overview');
  assert.match(content(),/当前没有规则命中/);
  press('nav','rules');
  submit();
  fields.set('window','1');
  confirmation.click();
  assert.match(content(),/<h1>防御总览/);
  assert.match(content(),/<strong>39<\/strong>/);
  press('nav','rules');
  assert.match(content(),/name="window"[^>]*value="10"/);
});
