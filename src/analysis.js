(function (root) {
  'use strict';

  const data = typeof module === 'object' ? require('./data.js') : root.LabData;
  const failed = event => event.outcome === 'fail';
  const rules = {
    login:   { kind: 'login',   key: 'client', counts: failed },
    account: { kind: 'login',   key: 'user',   counts: failed },
    traffic: { kind: 'request', key: 'client', counts: () => true },
    error:   { kind: 'request', key: 'path',   counts: event => event.code >= 500 }
  };
  const names = Object.keys(rules);
  const priority = { allow: 0, limit: 1, deny: 2 };

  function initial() {
    return {
      window: 5,
      minimum: 15,
      login:   { on: true, n: 6,  action: 'deny' },
      account: { on: true, n: 4,  action: 'deny' },
      traffic: { on: true, n: 35, action: 'limit' },
      error:   { on: true, n: 35, action: 'limit' }
    };
  }

  function inRange(n, low, high) {
    return Number.isInteger(n) && n >= low && n <= high;
  }

  function checkConfig(config) {
    if (!config || !inRange(config.window, 1, 1440) || !inRange(config.minimum, 1, 20000)) {
      throw new RangeError('窗口须为 1 至 1440 分钟，最低样本数须为 1 至 20000 的整数');
    }
    for (const rule of names) {
      const setting = config[rule];
      if (!setting || typeof setting.on !== 'boolean' ||
          !inRange(setting.n, 1, rule === 'error' ? 100 : 20000) ||
          !Object.keys(priority).includes(setting.action)) {
        throw new RangeError('规则配置无效：' + rule);
      }
    }
  }

  // Keep results, evidence and later explanations tied to the same settings.
  function snapshot(config) {
    checkConfig(config);
    const saved = { window: config.window, minimum: config.minimum };
    for (const rule of names) {
      const { on, n, action } = config[rule];
      saved[rule] = Object.freeze({ on, n, action });
    }
    return Object.freeze(saved);
  }

  // Removing one rule never changes the other windows: actions only label rows.
  function decision(hits, config, omit) {
    let result = 'allow';
    for (const { rule } of hits) {
      if (rule === omit) continue;
      const action = config[rule].action;
      if (priority[action] > priority[result]) result = action;
    }
    return result;
  }

  const eventFields = ['id', 'time', 'kind', 'client', 'user', 'path', 'code', 'outcome', 'truth'];
  function snapshotEvent(source) {
    if (!source || typeof source !== 'object') return null;
    // A frozen object can still expose changing getters or unexpected fields.
    if (Object.isFrozen(source) && Reflect.ownKeys(source).length === eventFields.length &&
        eventFields.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(source, key) || {}, 'value'))) {
      return source;
    }
    const copy = {};
    for (const key of eventFields) copy[key] = source[key];
    return Object.freeze(copy);
  }

  function orderEvents(events) {
    if (!Array.isArray(events)) throw new TypeError('事件须为数组');
    const ordered = [];
    const ids = new Set();
    let unordered = false;
    for (let i = 0; i < events.length; i++) {
      const e = snapshotEvent(events[i]);
      if (!e || !Number.isSafeInteger(e.id) || e.id < 1 || ids.has(e.id) || data.eventProblem(e)) {
        throw new TypeError('无效事件或重复编号，输入序号 ' + (i + 1));
      }
      ids.add(e.id);
      if (i && ordered[i - 1].time > e.time) unordered = true;
      ordered.push(e);
    }
    // Stable sort retains input order for simultaneous events. Never sort the source.
    if (unordered) ordered.sort((a, b) => a.time - b.time);
    return { ordered, unordered };
  }

  function newState(rule) {
    const state = { total: 0, value: 0, alert: null };
    if (rule === 'account') state.sources = new Map();
    return state;
  }

  function adjust(rule, state, event, delta) {
    state.total += delta;
    if (!rules[rule].counts(event)) return;
    if (!state.sources) {
      state.value += delta;
      return;
    }
    // Keep a client until its last failed login leaves the account window.
    const n = (state.sources.get(event.client) || 0) + delta;
    if (n) state.sources.set(event.client, n);
    else state.sources.delete(event.client);
    state.value = state.sources.size;
  }

  function reasonFor(rule, event, state, config) {
    const setting = config[rule];
    if (!setting.on) return 'disabled';
    if (rule === 'account' && !event.user) return 'no_user';
    if (!rules[rule].counts(event)) return event.kind === 'login' ? 'success' : 'not_5xx';
    if (rule === 'error') {
      if (state.total < config.minimum) return 'insufficient';
      // A rounded display percentage must never trigger a hit.
      return state.value * 100 >= setting.n * state.total ? 'hit' : 'below';
    }
    return state.value >= setting.n ? 'hit' : 'below';
  }

  function statistics(rows) {
    const stats = {};
    for (const name of ['all', 'policy', ...names]) {
      stats[name] = { tp: 0, fp: 0, tn: 0, fn: 0, unknown: 0 };
    }
    function tally(s, truth, positive) {
      if (truth === 'unknown') s.unknown++;
      else if (truth === 'risk') s[positive ? 'tp' : 'fn']++;
      else s[positive ? 'fp' : 'tn']++;
    }
    for (const { event, hits, action } of rows) {
      tally(stats.all, event.truth, hits.length > 0);
      tally(stats.policy, event.truth, action !== 'allow');
      for (const rule of names) {
        tally(stats[rule], event.truth, hits.some(hit => hit.rule === rule));
      }
    }
    const ratio = (a, b) => b ? a / b : null;
    for (const s of Object.values(stats)) {
      s.precision = ratio(s.tp, s.tp + s.fp);
      s.recall = ratio(s.tp, s.tp + s.fn);
      s.fpr = ratio(s.fp, s.fp + s.tn);
      s.fnr = ratio(s.fn, s.tp + s.fn);
    }
    return stats;
  }

  function run(events, settings = initial()) {
    const config = snapshot(settings);
    const { ordered, unordered } = orderEvents(events);
    const duration = config.window * 60000;
    const rows = [];
    const alerts = [];
    const active = names.filter(rule => config[rule].on);
    const groups = Object.fromEntries(active.map(rule => [rule, new Map()]));

    function record(row, rule, group, state) {
      const index = rows.length;
      let alert = state.alert;
      if (!alert || row.event.time - ordered[alert.last].time >= duration) {
        alert = { id: alerts.length, rule, group, first: index, last: index, count: 0 };
        alerts.push(alert);
        state.alert = alert;
      }
      alert.last = index;
      alert.count++;
      row.hits.push({ rule, group, value: state.value, total: state.total, alertId: alert.id });
    }

    function update(event, delta, row) {
      for (const rule of active) {
        const def = rules[rule];
        if (event.kind !== def.kind) continue;
        const group = event[def.key];
        if (rule === 'account' && !group) continue;
        const table = groups[rule];
        let state = table.get(group);
        if (!state) {
          state = newState(rule);
          table.set(group, state);
        }
        adjust(rule, state, event, delta);
        if (!state.total) table.delete(group);
        if (delta > 0 && reasonFor(rule, event, state, config) === 'hit') {
          record(row, rule, group, state);
        }
      }
    }

    // Each event enters once and expires once. Later events at t remain unseen.
    let left = 0;
    for (const event of ordered) {
      while (ordered[left].time <= event.time - duration) update(ordered[left++], -1);
      const row = { event, action: 'allow', hits: [] };
      update(event, 1, row);
      row.action = decision(row.hits, config);
      rows.push(row);
    }
    return { rows, alerts, stats: statistics(rows), unordered, config };
  }

  function explain(report, rowIndex, config = report?.config ?? initial()) {
    const rows = report?.rows;
    if (!Array.isArray(rows) || !inRange(rowIndex, 0, rows.length - 1)) return [];
    checkConfig(config);
    const current = rows[rowIndex].event;
    const cutoff = current.time - config.window * 60000;
    const results = [];
    // Recount only the current groups on demand, including disabled rules.
    // Starting at this row excludes later input at the same timestamp.
    for (const rule of names) {
      const def = rules[rule];
      if (def.kind !== current.kind) continue;
      const group = current[def.key];
      const state = newState(rule);
      if (rule !== 'account' || group) {
        for (let i = rowIndex; i >= 0; i--) {
          const event = rows[i].event;
          if (event.time <= cutoff) break;
          if (event.kind === def.kind && event[def.key] === group) adjust(rule, state, event, 1);
        }
      }
      results.push({ rule, group, total: state.total, value: state.value,
        reason: reasonFor(rule, current, state, config) });
    }
    return results;
  }

  function evidence(report, rowIndex, rule) {
    if (!Number.isInteger(rowIndex)) return [];
    const row = report.rows[rowIndex];
    const hit = row && row.hits.find(item => item.rule === rule);
    if (!hit) return [];
    const def = rules[rule];
    const events = [];
    // The last "total" events of this group are exactly its window at this row.
    // Reconstruct on demand to avoid copying the same windows into every hit.
    for (let i = rowIndex; i >= 0 && events.length < hit.total; i--) {
      const event = report.rows[i].event;
      if (event.kind === def.kind && event[def.key] === hit.group) events.push(event);
    }
    return events.reverse();
  }

  const api = { initial, run, evidence, explain, decision };
  root.Analysis = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
