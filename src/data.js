(function (root) {
  'use strict';

  const MAX_BYTES = 2097152;
  const MAX_ROWS = 20000;
  const COLUMNS = ['time', 'kind', 'client', 'user', 'path', 'code', 'outcome', 'truth'];
  const MIN_TIME = Date.parse('0001-01-01T00:00:00Z');
  const MAX_TIME = Date.parse('9999-12-31T23:59:59.999Z');
  const ALIAS = /^[A-Za-z0-9._:-]{1,64}$/;
  const ROUTE = /^\/[A-Za-z0-9._~/-]{0,255}$/;
  const ISO = /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,3}))?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;

  function parseTime(raw) {
    const parts = ISO.exec(raw);
    if (!parts) return NaN;
    // Some Date implementations normalize a non-existent day to the next month.
    const year = Number(parts[1]);
    const month = Number(parts[2]);
    const day = Number(parts[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!year || !days[month] || day < 1 || day > days[month]) return NaN;
    // Use the standard three-digit fraction and preserve the explicit zone.
    const fraction = (parts[4] || '').padEnd(3, '0');
    return Date.parse(raw.slice(0, 19) + '.' + fraction + parts[5]);
  }

  // Keep the starting physical line even when a quoted field spans lines.
  function records(input, visit) {
    let pos = input.charCodeAt(0) === 0xfeff ? 1 : 0;
    let line = 1;
    const isBreak = () => input[pos] === '\n' || input[pos] === '\r';
    function nextLine() {
      if (input[pos] === '\r' && input[pos + 1] === '\n') pos++;
      pos++;
      line++;
    }
    while (pos < input.length) {
      if (isBreak()) {
        nextLine();
        continue;
      }
      const startLine = line;
      const row = [];
      while (true) {
        const quoted = input[pos] === '"';
        if (quoted) pos++;
        const from = pos;
        if (quoted) {
          while (pos < input.length) {
            if (input[pos] === '"') {
              if (input[pos + 1] !== '"') break;
              pos += 2;
            } else if (isBreak()) {
              nextLine();
            } else {
              pos++;
            }
          }
          if (pos === input.length) throw new Error('第 ' + startLine + ' 行的引号未闭合。');
        } else {
          while (pos < input.length && input[pos] !== ',' && !isBreak()) {
            if (input[pos] === '"') throw new Error('第 ' + line + ' 行的引号位置有误。');
            pos++;
          }
        }
        // A ninth value is enough to flag a row with any extra columns.
        if (row.length <= COLUMNS.length) {
          const raw = input.slice(from, pos);
          row.push(quoted ? raw.replace(/""/g, '"') : raw);
        }
        if (quoted) pos++;
        if (pos === input.length) break;
        if (isBreak()) {
          nextLine();
          break;
        }
        if (input[pos] !== ',') throw new Error('第 ' + line + ' 行的引号后缺少分隔符。');
        pos++;
      }
      visit(row, startLine);
    }
  }

  // Internal group keys may begin with punctuation. CSV requires an alphanumeric start.
  function alias(value, csv) {
    return typeof value === 'string' && ALIAS.test(value) && (!csv || /^[A-Za-z0-9]/.test(value));
  }

  function eventProblem(event, csv = false) {
    if (!Number.isInteger(event.time) || event.time < MIN_TIME || event.time > MAX_TIME) {
      return 'time 需要有效的 ISO 8601 时间和时区，原始年份与 UTC 年份均须在 0001 至 9999 之间。';
    }
    if (event.kind !== 'login' && event.kind !== 'request') return 'kind 仅支持 login 或 request。';
    if (!alias(event.client, csv)) return 'client 需要 1 至 64 个字符的来源别名。';
    if (event.user !== '' && !alias(event.user, csv)) return 'user 需要匿名别名或留空。';
    if (typeof event.path !== 'string' || !ROUTE.test(event.path) || event.path.includes('//') ||
        /\/(?:\.|\.\.)(?:\/|$)/.test(event.path)) {
      return 'path 仅支持以 / 开头的路径，最长 256 个字符，请去除参数、片段和相对目录。';
    }
    if (!Number.isInteger(event.code) || event.code < 100 || event.code > 599) return 'code 必须是 100 至 599 的三位状态码。';
    if (event.kind === 'login' && !['ok', 'fail'].includes(event.outcome)) return '登录的 outcome 必须是 ok 或 fail。';
    if (event.kind === 'request' && event.outcome !== '') return '请求的 outcome 必须为空。';
    if (!['normal', 'risk', 'unknown'].includes(event.truth)) return 'truth 仅支持 normal、risk、unknown 或留空。';
    return '';
  }

  function parseCSV(text) {
    if (typeof text !== 'string') throw new Error('请提供 CSV 文本。');
    if (text.length > MAX_BYTES || new TextEncoder().encode(text).length > MAX_BYTES) {
      throw new Error('CSV 超过 2 MiB，请拆分后再导入。');
    }
    let order;
    let count = 0;
    const errors = [];
    const events = [];
    records(text, (row, line) => {
      if (!order) {
        order = COLUMNS.map(name => row.indexOf(name));
        if (row.length !== COLUMNS.length || order.includes(-1)) {
          throw new Error('第 ' + line + ' 行表头须恰好包含 ' + COLUMNS.join(',') + ' 八列。请删除其他列。');
        }
        return;
      }
      if (++count > MAX_ROWS) throw new Error('CSV 数据超过 20000 行，请拆分后再导入。');
      let reason = '每条记录必须恰好有八列。';
      if (row.length === COLUMNS.length) {
        const [rawTime, kind, client, user, path, rawCode, outcome, truth] = order.map(i => row[i]);
        const code = /^[1-5]\d{2}$/.test(rawCode) ? Number(rawCode) : NaN;
        const event = { id: line, time: parseTime(rawTime), kind, client, user, path, code, outcome, truth: truth || 'unknown' };
        reason = eventProblem(event, true);
        if (!reason) {
          events.push(event);
          return;
        }
      }
      // Keep diagnostics free of imported values.
      if (errors.length < 15) errors.push('第 ' + line + ' 行：' + reason);
    });
    if (!order) throw new Error('CSV 为空，请检查表头。');
    return { events, skipped: count - events.length, errors };
  }

  function quality(events) {
    const groups = new Map();
    const metadata = COLUMNS.filter(name => name !== 'truth');
    let duplicates = 0;
    let conflicts = 0;
    let firstConflict = null;
    let anonymous = 0;
    let unknown = 0;
    let unordered = false;
    let previous = -Infinity;
    for (const event of events) {
      // Count exact duplicates separately from contradictory labels on one tuple.
      const key = JSON.stringify(metadata.map(name => event[name]));
      if (!groups.has(key)) groups.set(key, new Map());
      const labels = groups.get(key);
      if (labels.has(event.truth)) {
        duplicates++;
      } else {
        labels.set(event.truth, event.id);
        if (event.truth !== 'unknown' && labels.has('normal') && labels.has('risk')) {
          conflicts++;
          firstConflict ??= [labels.get('normal'), labels.get('risk')];
        }
      }
      if (event.kind === 'login' && !event.user) anonymous++;
      if (event.truth === 'unknown') unknown++;
      if (event.time < previous) unordered = true;
      previous = event.time;
    }
    return { duplicates, conflicts, firstConflict, anonymous, unknown, unordered };
  }

  const scenes = [
    { id: 'mix', title: '混合流量演练', summary: '在一小时的日常流量中，辨认异常登录、请求高峰和共享出口误报。' },
    { id: 'shared', title: '共享出口', summary: '多人共用同一出口访问业务，观察按来源限流会误伤多少正常请求。' },
    { id: 'outage', title: '业务故障', summary: '正常用户遇到服务端故障，检查错误率升高时的误报。' },
    { id: 'slow', title: '低频登录失败', summary: '失败登录分散在一小时内，观察短窗口遗漏的风险。' },
    { id: 'distributed', title: '多来源登录', summary: '同一账户在多个来源登录失败，比较按账户和按来源统计的差异。' },
    { id: 'burst', title: '请求突增', summary: '对比短时高峰与持续高负载，观察限流开始前放过的请求。' },
    { id: 'overlap', title: '故障期间的重试', summary: '同一出口的正常用户在服务故障时重试，比较请求突增和服务错误率两条规则的重叠。' }
  ].map(Object.freeze);

  function create(id) {
    if (!scenes.some(scene => scene.id === id)) throw new Error('请选择已有的演练场景。');
    const start = Date.UTC(2026, 4, 18, 9);
    const events = [];
    let seed = 314159;
    function pick(limit) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor(seed * limit / 4294967296);
    }
    function add(seconds, client, user, path, code, truth, outcome = '') {
      events.push({
        id: 0, time: start + Math.round(seconds * 1000),
        kind: outcome ? 'login' : 'request', client, user, path, code, outcome, truth
      });
    }

    // Every scene shares the same background for direct comparison.
    const pages = ['/home', '/catalog', '/cart', '/orders', '/help', '/search'];
    const volume = [21, 25, 29, 23, 20, 26];
    for (let minute = 0; minute < 60; minute++) {
      const total = volume[Math.floor(minute / 10)] + pick(9);
      for (let i = 0; i < total; i++) {
        const sec = minute * 60 + (i === 0 ? 0 : pick(59999) / 1000);
        const client = 'desk-' + pick(120);
        const user = 'u-' + pick(240);
        if (pick(10) === 0) {
          const failed = pick(8) === 0;
          add(sec, client, user, '/login', failed ? 401 : 200, 'normal', failed ? 'fail' : 'ok');
        } else {
          const status = pick(100);
          add(sec, client, user, pages[pick(pages.length)], status < 2 ? 503 : status < 7 ? 404 : 200, 'normal');
        }
      }
    }

    function failures(minute, count, interval, distributed) {
      for (let i = 0; i < count; i++) {
        const client = distributed ? 'branch-' + minute + '-' + i : 'node-' + minute;
        add(minute * 60 + i * interval, client, 'member-' + minute, '/login', 401, 'risk', 'fail');
      }
    }
    function shared(minute, count) {
      for (let i = 0; i < count; i++) {
        add(minute * 60 + i * 2, 'office-' + minute, 'staff-' + i, '/reports', 200, 'normal');
      }
    }
    function surge(minute, count, interval, baseline) {
      const client = 'worker-' + minute;
      for (let i = -baseline; i < count; i++) {
        const offset = i < 0 ? i * 7 : i * interval;
        add(minute * 60 + offset, client, 'job-' + minute, '/items', 200, i < 0 ? 'normal' : 'risk');
      }
    }
    function errors(minute, count, faultyService) {
      for (let i = 0; i < count; i++) {
        const failed = i >= 12 && i % 3 !== 2;
        const truth = failed && !faultyService ? 'risk' : 'normal';
        add(minute * 60 + i * 1.5, 'shop-' + i % 23, 'visitor-' + i, '/checkout', failed ? 503 : 200, truth);
      }
    }

    switch (id) {
      case 'mix':
        failures(5, 24, 3, false);
        failures(12, 19, 4, true);
        surge(20, 130, 0.7, 30);
        errors(30, 83, false);
        shared(38, 39);
        failures(46, 28, 3, false);
        surge(54, 95, 1.1, 30);
        break;
      case 'shared':
        shared(9, 51);
        shared(26, 62);
        shared(45, 44);
        break;
      case 'outage':
        errors(11, 92, true);
        errors(37, 210, true);
        break;
      case 'slow':
        failures(1, 44, 79, false);
        break;
      case 'distributed':
        failures(7, 16, 5, true);
        failures(21, 30, 12, true);
        failures(43, 18, 28, true);
        break;
      case 'burst':
        surge(7, 125, 0.4, 0);
        surge(23, 150, 6, 0);
        surge(48, 60, 2, 0);
        break;
      case 'overlap':
        // Metadata only. A shared exit, 12 users, 48 retries and then recovery.
        for (let i = 0; i < 60; i++) {
          add(1200 + i * 3, 'office-sync', 'staff-' + i % 12, '/sync', i < 48 ? 503 : 200, 'normal');
        }
        break;
    }
    events.sort((a, b) => a.time - b.time);
    events.forEach((event, i) => { event.id = i + 1; });
    return events;
  }

  const api = Object.freeze({ MAX_BYTES, MAX_ROWS, scenes: Object.freeze(scenes), create, parseCSV, quality, eventProblem });
  root.LabData = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
