/* Session-only migration desk. The host owns navigation and event delegation. */
(function (root) {
  'use strict';
  const P = root.Planner;
  const esc = value => root.UI.esc(value);
  const icon = (name, size) => root.UI.icon(name, size);
  const priorityColors = { p1: 'orange', p2: 'blue', p3: 'purple', pending: 'gray', separate: 'gray' };
  const statusColors = { ready: 'green', testing: 'blue', incomplete: 'gray', blocked: 'orange', invalid: 'red' };
  const followUp = {
    exchange: '安排双方测试握手、互操作与回退，并记录协议版本和验收结果。',
    signature: '确认签发端、信任链和验签端的发布顺序，保留旧签名的验证测试。',
    symmetric: '复核密钥封装、备份与恢复流程。涉及公钥操作的部分请另建资产。',
    unknown: '请资产负责人确认算法、实际用途和对端范围。多种用途请分开记录。'
  };
  const filters = {
    all: ['全部资产', 'box', () => true],
    early: ['P1 优先', 'layers', row => row.priority === 'p1'],
    ready: ['可排期', 'check', row => row.status === 'ready'],
    blocked: ['受阻或异常', 'alert', row => ['blocked', 'invalid'].includes(row.status)]
  };
  let inventory = [];
  let synthetic = new Set();
  let sequence = 0;
  let current = 'all';

  function reset () {
    inventory = [];
    synthetic.clear();
    sequence = 0;
    current = 'all';
  }

  function loadSamples () {
    inventory = P.samples();
    synthetic = new Set(inventory.map(row => row.id));
    sequence = inventory.length;
    current = 'all';
  }

  function button (act, label, symbol, classes = 'btn', value = '', accessible = '') {
    const aria = accessible ? ' aria-label="' + esc(accessible) + '" title="' + esc(accessible) + '"' : '';
    return `<button type="button" class="${classes}" data-act="desk-${act}" data-v="${esc(value)}"${aria}>${symbol ? icon(symbol, 16) : ''}${esc(label)}</button>`;
  }
  function badge (label, color) {
    return `<span class="badge ${color}">${esc(label)}</span>`;
  }
  const priority = row => badge(P.priorities[row.priority], priorityColors[row.priority]);
  const status = row => badge(P.statuses[row.status], statusColors[row.status]);
  const detailLink = (row, text) => button('view', text, '', 'link desk-link', row.id, '查看 ' + row.id + ' ' + row.name);
  const duration = value => value === null ? '—' : value;
  const cancel = () => button('cancel', '取消');
  const edit = row => button('edit', '编辑资产', 'edit', 'btn primary', row.id);

  function summary (rows) {
    return `<div class="grid4 desk-filters" role="group" aria-label="按条件筛选资产">
      ${Object.entries(filters).map(([key, [label, glyph, match]]) => `
        <button type="button" data-act="desk-filter" data-v="${key}" aria-pressed="${key === current}" class="panel desk-stat desk-${key}">
          <span class="desk-stat-icon">${icon(glyph, 20)}</span>
          <span class="desk-stat-label">${label}</span><strong>${rows.filter(match).length}</strong>
        </button>`).join('')}
    </div>`;
  }

  function tableRow (row, byId) {
    const uiName = row.id + ' ' + row.name;
    const requires = row.requires.map(id => byId.has(id)
      ? detailLink(byId.get(id), id) : badge(id + ' 缺失', 'red')).join('');
    const notes = {
      ready: '第 ' + row.wave + ' 批',
      invalid: row.missing.length ? '缺失前置项' : '循环引用',
      blocked: row.peer === 'unsupported' ? '对端暂不支持' : '等待前置项',
      testing: '对端验证中',
      incomplete: '资料不完整'
    };
    return `<tr>
      <td><div class="desk-name">${detailLink(row, row.name)}</div>
        <div class="muted small"><span class="mono">${esc(row.id)}</span>${synthetic.has(row.id) ? ' · 示例' : ''}</div></td>
      <td data-field="用途 / 算法">${P.uses[row.use]}<div class="muted small desk-algorithm">${esc(row.algorithm || '未填写')}</div></td>
      <td data-field="保密 / 工期（月）" class="desk-numeric">${duration(row.secrecy)} <span class="muted">/</span> ${duration(row.lead)}</td>
      <td data-field="优先级">${priority(row)}</td>
      <td data-field="准备状态">${status(row)}<div class="muted small">${notes[row.status]}</div></td>
      <td data-field="前置资产"><div class="desk-refs">${requires || '<span class="muted">—</span>'}</div></td>
      <td><div class="desk-tools">
        ${button('view', '详情', '', 'link', row.id, '查看详情 ' + uiName)}
        ${button('edit', '', 'edit', 'desk-tool', row.id, '编辑 ' + uiName)}
        ${button('remove', '', 'trash', 'desk-tool desk-remove', row.id, '删除 ' + uiName)}
      </div></td>
    </tr>`;
  }

  function render () {
    const rows = P.plan(inventory);
    const byId = new Map(rows.map(row => [row.id, row]));
    const levels = Object.keys(P.priorities);
    const visible = rows.filter(filters[current][2])
      .sort((a, b) => levels.indexOf(a.priority) - levels.indexOf(b.priority));
    const empty = rows.length
      ? '当前筛选没有匹配的资产。' : '还没有资产。添加一项资产，或载入五条合成示例。';
    const head = root.UI.heading('后量子迁移工作台',
      '按用途、工期和前置关系安排迁移。数据仅保存在当前页面内存中，刷新后恢复示例。',
      button('rules', '排期规则', 'info') + button('new', '添加资产', 'plus', 'btn primary'));
    return `${head}<div class="stack desk-area">
      ${summary(rows)}
      <section class="panel">
        <div class="between desk-bar">
          <div class="row"><h2>资产清单</h2>${current !== 'all' ? button('filter', '取消筛选', '', 'link', 'all') : ''}</div>
          <div class="row">${button('samples', '载入示例', 'refresh', 'btn sm')}${rows.length ? button('clear', '清空', 'trash', 'btn sm') : ''}</div>
        </div>
        ${visible.length ? `<div class="tablewrap"><table class="desk-table" aria-label="迁移资产清单">
          <thead><tr><th>资产名称</th><th>用途 / 算法</th><th>保密 / 工期（月）</th><th>优先级</th><th>准备状态</th><th>前置资产</th><th>操作</th></tr></thead>
          <tbody>${visible.map(row => tableRow(row, byId)).join('')}</tbody>
        </table></div>` : `<p class="muted desk-empty">${empty}</p>`}
        <div class="desk-note muted small">${icon('info', 16)}<span>选择资产查看检查清单和前后依赖。优先级仅用于排期，不评估密码强度或预测安全期限。</span></div>
      </section>
    </div>`;
  }

  function rules () {
    const tiers = ['p1', 'p2'].map(key => {
      const limit = P.cutoffs[key];
      return `<tr><td>${badge(P.priorities[key], priorityColors[key])}</td><td>≥ ${limit.secrecy} 个月</td><td>≥ ${limit.lead} 个月</td></tr>`;
    }).join('');
    root.UI.modal('排期规则', `<div class="stack desk-detail">
      <p>以下是示例排期阈值。密钥建立按保密期限和迁移工期中优先级较高的一项分级。签名只看工期。</p>
      <div class="tablewrap"><table><thead><tr><th>优先级</th><th>保密期限</th><th>迁移工期</th></tr></thead>
        <tbody>${tiers}<tr><td>${badge('P3', priorityColors.p3)}</td><td colspan="2">所有适用指标均低于 P2 门槛</td></tr></tbody></table></div>
      <p>空白代表未知，0 代表零个月。缺少适用指标时先列为待定，已满足 P1 条件的除外。未知用途待定，现有对称加密单列复核。算法名称不参与分级。</p>
      <h3>准备状态与批次</h3>
      <p>缺失或循环引用优先标为引用异常。对端暂不支持或前置项未就绪时标为受阻。其余依次检查资料是否完整、对端是否仍在验证。所有用途都需记录工期，只有密钥建立需要保密期限。</p>
      <p>可排期表示资料已填、对端已确认兼容且前置资产均可排期。无前置项的从第 1 批开始，其余排在最晚的前置批次之后。批次只表示先后关系，不代表已完成或通过安全验收。</p>
    </div>`);
  }

  function detail (id) {
    const byId = new Map(P.plan(inventory).map(row => [row.id, row]));
    const row = byId.get(id);
    if (!row) return;
    const relation = ids => ids.map(key => {
      const target = byId.get(key);
      return target
        ? `<div class="row">${detailLink(target, key + ' · ' + target.name)}${status(target)}</div>`
        : badge(key + ' 缺失', 'red');
    }).join('') || '<span class="muted">无</span>';
    const checked = row.checks.filter(check => check.done).length;
    const state = row.issues.length
      ? `<ul class="desk-issues">${row.issues.map(text => `<li>${esc(text)}</li>`).join('')}</ul>`
      : `建议第 ${row.wave} 批安排。批次只表示前置顺序，实施前仍需验收。`;
    const fields = [
      ['用途', P.uses[row.use]], ['当前算法', row.algorithm || '未填写'],
      ['保密期限（月）', duration(row.secrecy)], ['迁移工期（月）', duration(row.lead)],
      ['协议或证书依赖', row.protocol || '未填写'], ['对端兼容状态', P.peers[row.peer]],
      ['对端约束', row.constraints || '未填写']
    ];
    root.UI.modal('资产详情 · ' + row.id, `<div class="stack desk-detail">
      <div class="between"><div class="row"><h2>${esc(row.name)}</h2>${priority(row)}${status(row)}</div>${edit(row)}</div>
      <div class="notice${row.issues.length ? ' warn' : ''}"><div><p>${esc(row.reason)}</p>${state}</div></div>
      <div class="grid2">
        <div><h3>资产信息</h3><dl class="desk-fields">
          ${fields.map(([title, value]) => `<dt>${title}</dt><dd>${esc(value)}</dd>`).join('')}
        </dl></div>
        <div><h3>排期检查清单 · ${checked} / ${row.checks.length}</h3>
          <ul class="desk-checks">${row.checks.map(check => `
            <li><span class="desk-check${check.done ? ' done' : ''}" role="img" aria-label="${check.done ? '已满足' : '待确认'}">${icon(check.done ? 'check' : 'alert', 15)}</span>${check.label}</li>`).join('')}
          </ul>
        </div>
      </div>
      <div class="grid2 desk-relations">
        <div><h3>前置资产</h3>${relation(row.requires)}</div>
        <div><h3>直接依赖本项</h3>${relation(row.dependents)}</div>
      </div>
      <div class="notice">${esc(followUp[row.use])}</div>
    </div>`, 'wide');
  }

  function editor (id) {
    const row = inventory.find(item => item.id === id) || { use: 'unknown', peer: 'unknown', requires: [] };
    const options = (items, selected) => Object.entries(items).map(([key, label]) =>
      `<option value="${key}"${selected === key ? ' selected' : ''}>${esc(label)}</option>`).join('');
    const peers = inventory.filter(item => item.id !== row.id);
    const available = new Map(peers.map(item => [item.id, item.name]));
    for (const key of row.requires) if (!available.has(key)) available.set(key, null);
    const inputs = [...available].map(([key, name]) => `
      <label class="desk-option"><input type="checkbox" name="requires" value="${esc(key)}"${row.requires.includes(key) ? ' checked' : ''}>
        <span>${esc(key)} · ${name ? esc(name) : '引用异常，取消勾选可移除'}</span>
      </label>`).join('');
    const monthInput = key => `<input type="number" name="${key}" min="0" step="1" inputmode="numeric" placeholder="未知请留空" value="${esc(row[key])}">`;
    root.UI.modal(row.id ? '编辑资产 · ' + row.id : '添加资产', `
      <form id="desk-editor" autocomplete="off" spellcheck="false" class="stack desk-form">
        <input type="hidden" name="assetId" value="${esc(row.id)}">
        <div class="grid2">
          <label class="field">资产名称（必填）<input name="name" required autofocus placeholder="例如，客户端更新服务" value="${esc(row.name)}"></label>
          <label class="field">算法用途<select name="use">${options(P.uses, row.use)}</select></label>
          <label class="field">当前算法<input name="algorithm" value="${esc(row.algorithm)}" placeholder="未知请留空"></label>
          <label class="field">对端兼容状态<select name="peer">${options(P.peers, row.peer)}</select></label>
          <label class="field">保密期限（月）${monthInput('secrecy')}</label>
          <label class="field">迁移工期（月）${monthInput('lead')}</label>
          <label class="field">协议或证书依赖<textarea name="protocol" rows="2" placeholder="版本、信任链等，无依赖请填“无”">${esc(row.protocol)}</textarea></label>
          <label class="field">对端约束<textarea name="constraints" rows="2" placeholder="例如，旧客户端并行支持要求">${esc(row.constraints)}</textarea></label>
        </div>
        <fieldset class="desk-prerequisites"><legend>前置资产（可多选）</legend>
          <div class="desk-options">${inputs || '<span class="muted small">暂无其他资产</span>'}</div>
        </fieldset>
        <p role="alert" class="desk-error" hidden></p>
        <div class="between"><span class="muted small">仅记录规划信息，请勿填写密钥或凭据。</span>
          <div class="row">${cancel()}<button type="submit" data-act="desk-submit" class="btn primary">保存资产</button></div>
        </div>
      </form>`, 'wide');
  }

  function confirmChange (action, id) {
    const item = inventory.find(row => row.id === id);
    if (action === 'remove' && !item) return;
    const count = inventory.filter(row => row.requires.includes(id)).length;
    const title = action === 'remove' ? '删除资产' : action === 'clear' ? '清空资产' : '载入示例';
    let note;
    if (action === 'remove') {
      note = '确定删除 ' + id + ' · ' + item.name + '？';
      if (count) note += ' 另有 ' + count + ' 项依赖该资产，删除后会保留缺失引用，需手动调整。';
    } else {
      note = '将清空当前 ' + inventory.length + ' 项资产。';
      if (action === 'samples') note += '随后载入五条合成示例。';
    }
    root.UI.modal(title, `<div class="stack desk-detail">
      <p>${esc(note)}此操作无法撤销。</p><div class="row desk-confirm">
        ${cancel()}${button('confirm-' + action, '确认' + title, '', 'btn danger', id)}
      </div></div>`);
  }

  function changed (message) {
    current = 'all';
    root.UI.close();
    root.UI.refresh();
    root.UI.toast(message);
  }

  function submit (form) {
    if (form.id !== 'desk-editor') return;
    const data = new FormData(form);
    const previous = data.get('assetId');
    const index = inventory.findIndex(item => item.id === previous);
    let next;
    try {
      if (previous && index < 0) throw new Error('该资产已移除。');
      const id = previous || 'A-' + String(sequence + 1).padStart(3, '0');
      next = P.asset({ ...Object.fromEntries(data), id, requires: data.getAll('requires') });
    } catch (error) {
      const out = form.querySelector('[role="alert"]');
      out.textContent = error.message;
      out.hidden = false;
      return;
    }
    if (previous) inventory[index] = next;
    else {
      sequence++;
      inventory.push(next);
    }
    synthetic.delete(next.id);
    const row = P.plan(inventory).find(item => item.id === next.id);
    changed('已保存 ' + row.id + ' · ' + P.statuses[row.status]);
  }

  function act (action, value) {
    switch (action) {
      case 'desk-rules': return rules();
      case 'desk-view': return detail(value);
      case 'desk-new': return editor();
      case 'desk-edit': return editor(value);
      case 'desk-cancel': return root.UI.close();
      case 'desk-filter':
        if (Object.hasOwn(filters, value)) {
          current = value;
          root.UI.refresh();
        }
        break;
      case 'desk-remove': return confirmChange('remove', value);
      case 'desk-clear': return confirmChange('clear');
      case 'desk-samples':
        if (inventory.length) return confirmChange('samples');
        loadSamples();
        return changed('已载入五条合成示例');
      case 'desk-confirm-samples':
        loadSamples();
        return changed('已载入五条合成示例');
      case 'desk-confirm-clear':
        reset();
        return changed('已清空资产');
      case 'desk-confirm-remove':
        inventory = inventory.filter(item => item.id !== value);
        synthetic.delete(value);
        return changed('已删除 ' + value);
    }
  }

  loadSamples();
  root.Desk = Object.freeze({ render, act, submit, reset });
})(globalThis);
