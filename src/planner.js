/* Pure inventory and scheduling rules. No clock, storage, network or crypto. */
(function (root) {
  'use strict'

  const uses = Object.freeze({
    exchange: '密钥建立', signature: '签名', symmetric: '现有对称加密', unknown: '未知'
  })
  const peers = Object.freeze({
    unknown: '未知', testing: '验证中', unsupported: '暂不支持', ready: '已确认兼容'
  })
  const statuses = Object.freeze({
    ready: '可排期', testing: '待验证', incomplete: '待补录', blocked: '受阻', invalid: '引用异常'
  })
  const priorities = Object.freeze({
    p1: 'P1', p2: 'P2', p3: 'P3', pending: '待定', separate: '单列'
  })
  // Example planning thresholds in months. Neither dates nor security ratings.
  const cutoffs = Object.freeze({
    p1: Object.freeze({ secrecy: 60, lead: 12 }),
    p2: Object.freeze({ secrecy: 24, lead: 6 })
  })

  function samples () {
    return [
      {
        id: 'A-001', name: '身份接入网关', use: 'exchange', algorithm: 'ECDHE',
        secrecy: 72, lead: 9, protocol: '接入方的 TLS 配置与终端证书',
        peer: 'testing', constraints: '旧版客户端仍在联调，需要保留回退配置。', requires: ['A-003']
      },
      {
        id: 'A-002', name: '协作文件同步', use: 'exchange', algorithm: 'ECDHE',
        secrecy: 36, lead: 8, protocol: '同步代理依赖接入网关的握手配置',
        peer: 'ready', constraints: '变更窗口需与网关团队协调。', requires: ['A-001']
      },
      {
        id: 'A-003', name: '客户端更新签名', use: 'signature', algorithm: 'RSA-PSS',
        secrecy: null, lead: 4, protocol: '发布流水线、签名证书及客户端信任链',
        peer: 'ready', constraints: '新旧版本需并行验签。', requires: []
      },
      {
        id: 'A-004', name: '备份文件存储', use: 'symmetric', algorithm: 'AES-GCM',
        secrecy: 120, lead: 3, protocol: '备份容器格式与密钥管理服务',
        peer: 'ready', constraints: '恢复工具需要读取历史备份。', requires: []
      },
      {
        id: 'A-005', name: '供应商交付服务', use: 'unknown', algorithm: '',
        secrecy: null, lead: null, protocol: '', peer: 'unknown',
        constraints: '等待供应商提供协议清单。', requires: []
      }
    ]
  }

  const clean = value => String(value ?? '').trim()

  function months (value) {
    const str = clean(value)
    if (!str) return null
    if (!/^\d+$/.test(str) || !Number.isSafeInteger(Number(str))) {
      throw new RangeError('月数请填写非负整数，未知时留空。')
    }
    return Number(str)
  }

  function asset (input) {
    const id = clean(input.id)
    const name = clean(input.name)
    if (!id) throw new Error('缺少资产编号。')
    if (!name) throw new Error('请填写资产名称。')
    const use = Object.hasOwn(uses, input.use) ? input.use : 'unknown'
    const peer = Object.hasOwn(peers, input.peer) ? input.peer : 'unknown'
    return {
      id, name, use, peer, algorithm: clean(input.algorithm),
      secrecy: months(input.secrecy), lead: months(input.lead),
      protocol: clean(input.protocol), constraints: clean(input.constraints),
      requires: [...new Set((input.requires || []).map(clean).filter(Boolean))]
    }
  }

  function rank (item) {
    if (item.use === 'symmetric') {
      return ['separate', '现有对称加密单列复核。请另行盘点关联的密钥建立或签名资产。']
    }
    if (item.use === 'unknown') return ['pending', '先确认用途，再确定适用的排期规则。']

    const exchange = item.use === 'exchange'
    for (const level of ['p1', 'p2']) {
      const { secrecy, lead } = cutoffs[level]
      const reasons = []
      if (exchange && item.secrecy >= secrecy) reasons.push('保密期限 ' + item.secrecy + ' ≥ ' + secrecy + ' 个月')
      if (item.lead >= lead) reasons.push('迁移工期 ' + item.lead + ' ≥ ' + lead + ' 个月')
      if (reasons.length) return [level, reasons.join('，') + '。']
      // Only assign a lower tier when no missing field could move it higher.
      if (item.lead === null || (exchange && item.secrecy === null)) {
        return ['pending', '适用的期限或工期缺失，补录后才能排除更高优先级。']
      }
    }
    return ['p3', exchange
      ? '保密期限和迁移工期均低于 P2 门槛。'
      : '签名按迁移工期排期，当前工期低于 P2 门槛。']
  }

  // First postorder visits prerequisites before their consumers. A reverse
  // pass over consumers isolates cycles from assets merely waiting on them.
  function dependencyOrder (rows, byId) {
    const seen = new Set()
    const order = []
    for (const start of rows) {
      if (seen.has(start)) continue
      seen.add(start)
      const stack = [{ row: start, next: 0 }]
      while (stack.length) {
        const frame = stack[stack.length - 1]
        if (frame.next === frame.row.requires.length) {
          order.push(stack.pop().row)
          continue
        }
        const other = byId.get(frame.row.requires[frame.next++])
        if (!other || seen.has(other)) continue
        seen.add(other)
        stack.push({ row: other, next: 0 })
      }
    }
    seen.clear()
    for (let i = order.length - 1; i >= 0; i--) {
      const start = order[i]
      if (seen.has(start)) continue
      const group = []
      const stack = [start]
      seen.add(start)
      while (stack.length) {
        const row = stack.pop()
        group.push(row.id)
        for (const id of row.dependents) {
          const other = byId.get(id)
          if (seen.has(other)) continue
          seen.add(other)
          stack.push(other)
        }
      }
      if (group.length > 1 || start.requires.includes(start.id)) {
        for (const id of group) byId.get(id).cycle = group
      }
    }
    return order
  }

  function assess (row, byId) {
    const absent = []
    if (row.use === 'unknown') absent.push('用途')
    if (!row.algorithm) absent.push('算法')
    if (!row.protocol) absent.push('协议或证书依赖')
    if (row.use === 'exchange' && row.secrecy === null) absent.push('保密期限')
    if (row.lead === null) absent.push('迁移工期')
    if (row.peer === 'unknown') absent.push('对端兼容状态')

    const refs = []
    if (row.missing.length) refs.push('缺失引用 ' + row.missing.join('、'))
    if (row.cycle.length) refs.push('循环涉及 ' + row.cycle.join('、'))
    let wave = 1
    row.waiting = []
    for (const id of row.requires) {
      const other = byId.get(id)
      if (!other || (row.cycle.length && row.cycle === other.cycle)) continue
      if (other.status !== 'ready') row.waiting.push(id)
      else wave = Math.max(wave, other.wave + 1)
    }
    const peerIssue = {
      unsupported: '对端暂不支持，需协调兼容方案',
      testing: '对端仍在验证，需确认联调结果'
    }[row.peer]
    const waiting = row.waiting.length ? '前置项未就绪 ' + row.waiting.join('、') : ''
    const incomplete = absent.length ? '待补录' + absent.join('、') : ''
    row.issues = [...refs, peerIssue, waiting, incomplete].filter(Boolean)
    if (refs.length) row.status = 'invalid'
    else if (row.peer === 'unsupported' || waiting) row.status = 'blocked'
    else if (incomplete) row.status = 'incomplete'
    else if (row.peer === 'testing') row.status = 'testing'
    else row.status = 'ready'
    row.wave = row.status === 'ready' ? wave : null
    row.checks = [
      { label: '已填写用途和算法', done: row.use !== 'unknown' && Boolean(row.algorithm) },
      { label: '已记录协议或证书依赖', done: Boolean(row.protocol) },
      { label: row.use === 'exchange' ? '已填写保密期限和迁移工期' : '已填写迁移工期',
        done: row.lead !== null && (row.use !== 'exchange' || row.secrecy !== null) },
      { label: '已确认对端兼容', done: row.peer === 'ready' },
      { label: row.requires.length ? '前置引用有效且均可排期' : '未设置前置资产',
        done: !refs.length && !waiting }
    ]
  }

  function plan (inputs) {
    const byId = new Map()
    const rows = inputs.map(input => {
      const row = asset(input)
      if (byId.has(row.id)) throw new Error('资产编号重复。')
      byId.set(row.id, row)
      const [priority, reason] = rank(row)
      row.priority = priority
      row.reason = reason
      row.dependents = []
      row.missing = []
      row.cycle = []
      return row
    })
    for (const row of rows) {
      for (const id of row.requires) {
        const other = byId.get(id)
        if (other) other.dependents.push(row.id)
        else row.missing.push(id)
      }
    }
    for (const row of dependencyOrder(rows, byId)) assess(row, byId)
    return rows
  }

  const api = Object.freeze({ uses, peers, statuses, priorities, cutoffs, samples, asset, plan })
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.Planner = api
})(globalThis)
