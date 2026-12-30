'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const data = require('../src/data.js');
const { MAX_BYTES, MAX_ROWS, scenes, parseCSV, create, quality } = data;
const header = 'time,kind,client,user,path,code,outcome,truth';
const row = '2024-02-29T09:00:00Z,login,desk-2,u-1,/login,401,fail,risk';
const request = '2024-02-29T09:00:00Z,request,desk-2,,/home,200,,normal';
const read = (...lines) => parseCSV([header, ...lines].join('\n'));

test('经典浏览器脚本和 CommonJS 暴露相同的离线接口', () => {
  assert.equal(globalThis.LabData, data);
  const browser = { TextEncoder };
  runInNewContext(readFileSync(join(__dirname, '../src/data.js'), 'utf8'), browser);
  assert.deepEqual(Object.keys(browser.LabData), Object.keys(data));
  assert.equal(browser.LabData.parseCSV(header + '\n' + row).events[0].code, 401);
  assert.equal(browser.LabData.create('mix').length, create('mix').length);
});

test('支持 BOM、CRLF、不同列序、引号、空行及缺省标签，保留原行号和次序', () => {
  const result = parseCSV([
    '\ufeffkind,"time",user,client,path,code,truth,outcome',
    'login,2024-02-29T17:00:00.09+08:00,,"a-1","/login",401,,fail',
    '',
    'request,2024-02-29T03:00:00-05:00,,a-2,/,200,normal,'
  ].join('\r\n'));
  assert.deepEqual(result, { skipped: 0, errors: [], events: [
    { id: 2, time: Date.UTC(2024, 1, 29, 9, 0, 0, 90), kind: 'login', client: 'a-1',
      user: '', path: '/login', code: 401, truth: 'unknown', outcome: 'fail' },
    { id: 4, time: Date.UTC(2024, 1, 29, 8), kind: 'request', client: 'a-2',
      user: '', path: '/', code: 200, truth: 'normal', outcome: '' }
  ] });
});

test('日期、时钟、时区和秒的小数位均须有效', () => {
  const invalid = [
    '2023-02-29T00:00:00Z', '1900-02-29T00:00:00Z', '2024-04-31T00:00:00Z',
    '2024-01-00T00:00:00Z', '2024-01-01T24:00:00Z', '2024-01-01T00:60:00Z',
    '2024-01-01T00:00:00', '2024-01-01T00:00:00+14:30', '2024-01-01T00:00:00.0012Z'
  ];
  const result = read(...invalid.map(time => time + row.slice(row.indexOf(','))),
    row.replace('2024', '2000').replace('Z', '.001-14:00'));
  assert.equal(result.skipped, invalid.length);
  assert.equal(result.events[0].time, Date.UTC(2000, 1, 29, 23, 0, 0, 1));
});

test('原始年份与 UTC 年份均须在 0001 至 9999 范围内，边界精确到毫秒', () => {
  const times = [
    '0000-12-31T23:00:00-01:00', '0001-01-01T13:59:59.999+14:00',
    '0001-01-01T14:00:00+14:00', '9999-12-31T09:59:59.999-14:00',
    '9999-12-31T10:00:00-14:00'
  ];
  const result = read(...times.map(time => time + row.slice(row.indexOf(','))));
  assert.equal(result.skipped, 3);
  assert.deepEqual(result.events.map(e => new Date(e.time).toISOString()),
    ['0001-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z']);
});

test('共享校验仍要求 CSV 别名以英数开头，状态码严格三位且不做宽松数值转换', () => {
  const result = read(row.replace('desk-2','__proto__'),row.replace('u-1',':demo'),
    row.replace('401','0401'), row.replace('401','4e2'), row.replace('401','401 '),
    row.replace('401','401.0'),row.replace('desk-2','a_b:c.d-2'));
  assert.equal(result.skipped,6);
  assert.equal(result.events[0].client,'a_b:c.d-2');
  assert.equal(result.events[0].code,401);
});

test('按规范化的八列统计重复、匿名登录和缺失标签，保留全部有效记录及顺序', () => {
  const anonymous = row.replace('u-1', '').replace('risk', '');
  const same = anonymous.replace('09:00:00Z', '17:00:00.0+08:00') + 'unknown';
  const { events } = read(anonymous, request, same, anonymous + 'risk', anonymous);
  assert.deepEqual(quality(events), { duplicates: 2, conflicts: 0, firstConflict: null, anonymous: 4, unknown: 3, unordered: false });
  assert.deepEqual(events.map(e => e.id), [2, 3, 4, 5, 6]);
  const reversed = read(row, row.replace('09:00:00Z', '16:59:59.999+08:00')).events;
  assert.equal(quality(reversed).unordered, true);
  assert.deepEqual(reversed.map(e => e.id), [2, 3]);
  assert.deepEqual(quality([]), { duplicates: 0, conflicts: 0, firstConflict: null, anonymous: 0, unknown: 0, unordered: false });
});

test('相同元数据的冲突标签按组提示，区分时区、未标注、重复行和独立记录', () => {
  const normal = row.replace('risk', 'normal').replace('09:00:00Z','17:00:00+08:00');
  const {events} = read(row, row.replace('risk',''), 'bad', normal, normal,
    row.replace('risk','unknown'), row.replace('09:00:00Z','09:00:00.001Z'),
    request, request.replace('normal','risk'), request);
  const before=structuredClone(events);
  const result=quality(events);
  assert.equal(result.conflicts,2);
  assert.deepEqual(result.firstConflict,[5,2]);
  assert.equal(result.duplicates,3);
  assert.equal(result.unknown,2);
  assert.deepEqual(events,before);
  assert.equal(quality(read(row, normal.replace('u-1','u-2'), row.replace('risk','')).events).conflicts,0);
});

test('丢弃非元数据、异常路径与错误枚举，诊断不回显输入值', () => {
  const bad = [
    row + ',sampleSecret', row.slice(0, -5), row.replace('login', 'upload'),
    row.replace('desk-2', ''), row.replace('desk-2', '=sampleSecret'),
    row.replace('u-1', 'a'.repeat(65)), row.replace('u-1', 'sampleSecret@host'),
    ...['login', '/login?key=sampleSecret', '/a#sampleSecret', '/a;b', '//host',
      '/a/./b', '/a/..', '/%2e%2e', '/<img>', '/' + 'x'.repeat(256)]
      .map(path => row.replace('/login', path)),
    ...['099', '600', '200.0', '2e2'].map(code => row.replace('401', code)),
    row.replace('fail', ''), row.replace('fail', 'invalid'), request.replace('200,,', '200,ok,'),
    row.replace('risk', 'other')
  ];
  const result = read(...bad, row.replace('401', '100'), request.replace('200', '599'));
  assert.deepEqual(result.events.map(e => e.code), [100, 599]);
  assert.equal(result.skipped, bad.length);
  assert.equal(result.errors.length, 15);
  result.errors.forEach((error, i) => {
    assert.ok(error.startsWith('第 ' + (i + 2) + ' 行'));
    assert.doesNotMatch(error, /sampleSecret/);
  });
});

test('引号内的逗号、换行与双引号不会影响后续行号', () => {
  const result = read(row.replace('desk-2', '"a,b""c\r\nd"'), row);
  assert.equal(result.skipped, 1);
  assert.match(result.errors[0], /第 2 行/);
  assert.equal(result.events[0].id, 4);
});

test('空文件、敏感额外列、重复表头字段和异常引号中止解析', () => {
  assert.throws(() => parseCSV(null), /文本/);
  assert.throws(() => parseCSV('\ufeff\r\n'), /表头/);
  for (const h of [header + ',password', header.replace('truth', 'user'), header.slice(5)]) {
    assert.throws(() => parseCSV(h + '\n' + row), /第 1 行表头/);
  }
  for (const broken of ['"abc', 'a"b', '"abc"x']) {
    assert.throws(() => read(broken), /第 2 行.*引号/);
  }
});

test('按 UTF-8 字节与记录数限制文件，脏行计入上限，表头除外', () => {
  assert.equal(MAX_BYTES, 2097152);
  assert.equal(MAX_ROWS, 20000);
  const exact = header + '\n' + 'x'.repeat(MAX_BYTES - header.length - 1);
  assert.equal(parseCSV(exact).skipped, 1);
  assert.throws(() => parseCSV(exact.slice(0, -1) + '汉'), /2 MiB/);
  const full = header + '\n' + (row + '\n').repeat(MAX_ROWS);
  assert.equal(parseCSV(full).events.length, MAX_ROWS);
  assert.throws(() => parseCSV(full + 'bad'), /20000/);
});

test('示例 CSV 可直接导入并包含五分钟内的同源失败登录', () => {
  const csv = readFileSync(join(__dirname, '../examples/events.csv'), 'utf8');
  const { events, skipped } = parseCSV(csv);
  assert.equal(skipped, 0);
  const failures = events.filter(e => e.outcome === 'fail' && e.client === 'node-07');
  assert.ok(failures.length >= 6);
  assert.ok(failures[5].time - failures[0].time < 300000);
});

test('七个场景时间有序、标签齐备、结果可复现，事件能按同一 CSV 规范导入', () => {
  assert.equal(scenes[0].id, 'mix');
  assert.equal(new Set(scenes.map(s => s.id)).size, 7);
  assert.throws(() => create('missing'), /场景/);
  for (const scene of scenes) {
    const rows = create(scene.id);
    assert.deepEqual(rows, create(scene.id));
    const start = Date.UTC(2026, 4, 18, 9);
    const csv = rows.map((event, i) => {
      assert.equal(event.id, i + 1);
      assert.ok(event.time >= start && event.time < start + 3600000);
      assert.ok(!i || event.time >= rows[i - 1].time);
      assert.ok(['normal', 'risk'].includes(event.truth));
      return [new Date(event.time).toISOString(), event.kind, event.client, event.user,
        event.path, event.code, event.outcome, event.truth].join(',');
    });
    const parsed = read(...csv);
    assert.equal(parsed.skipped, 0);
    assert.deepEqual(parsed.events, rows.map(event => ({ ...event, id: event.id + 1 })));
  }
});
