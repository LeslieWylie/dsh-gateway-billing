window.__ModuleLoader__.load({
  id: "dsh-gateway-billing",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");

function fmtCost(n) {
  if (!isFinite(n) || n <= 0) return '$0'
  if (n >= 0.01) return '$' + n.toFixed(4)
  return '$' + n.toPrecision(3).replace(/0+$/, '').replace(/\.$/, '')
}

function fmtTokens(n) {
  if (!n) return '0'
  if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(n)
}

function modelVariants(value) {
  const raw = String(value || '').trim()
  if (!raw) return []
  const lower = raw.toLowerCase()
  const segment = lower.split('/').pop() || lower
  const variants = new Set([lower, segment])
  for (const value of [lower, segment]) {
    variants.add(value.replace(/[-_:](?:\d{4,}|v?\d+(?:\.\d+){1,2})$/, ''))
  }
  return [...variants].filter(Boolean)
}

function resolveRate(model, pricing) {
  if (!pricing || !model) return null
  if (pricing.byModel[model]) return pricing.byModel[model]
  for (const alias of modelVariants(model)) {
    if (pricing.byAlias && pricing.byAlias[alias]) return pricing.byAlias[alias]
    if (pricing.bySegment && pricing.bySegment[alias]) return pricing.bySegment[alias]
  }
  return null
}

function fold(nodes, pricing) {
  let total = 0
  let input = 0
  let output = 0
  let cache = 0
  let billed = 0
  let unknown = 0
  const byModel = new Map()
  for (const node of nodes) {
    if (!node || node.kind !== 'assistant') continue
    const model = (node.provenance && node.provenance.model) || (node.requestConfig && node.requestConfig.model) || ''
    const u = node.usage && typeof node.usage === 'object' ? node.usage : {}
    const inTok = Number(u.inputTokens) || 0
    const outTok = Number(u.outputTokens) || 0
    const cacheTok = Number(u.cacheReadTokens) || 0
    input += inTok
    output += outTok
    cache += cacheTok
    const rate = model ? resolveRate(model, pricing) : null
    let cost = 0
    if (rate) {
      if (rate.q === 1) cost = rate.p
      else cost = (2 * rate.r * (inTok + cacheTok + outTok * rate.cr)) / 1e6
      billed += 1
    } else if (model) {
      unknown += 1
    }
    total += cost
    if (model) {
      const m = byModel.get(model) || { cost: 0, steps: 0 }
      m.cost += cost
      m.steps += 1
      byModel.set(model, m)
    }
  }
  return { total, input, output, cache, billed, unknown, models: Array.from(byModel.entries()) }
}

function BillingDock(props) {
  const ctx = props.ctx
  const [pricing, setPricing] = React.useState(null)
  const [loadState, setLoadState] = React.useState('loading')

  React.useEffect(() => {
    let alive = true
    const connection = ctx.get('connection')
    if (!connection) return

    const load = async () => {
      try {
        const result = await connection.rpc.call('/billing', 'pricing', {})
        if (!alive) return
        if (result.success && result.data) {
          setPricing(result.data)
          setLoadState(result.data.error === 'not_configured' ? 'not_configured' : 'ready')
        } else {
          setLoadState('failed')
        }
      } catch {
        if (alive) setLoadState('failed')
      }
    }
    load()
    const dispose = ctx.interval(load, 10 * 60 * 1000)
    return () => {
      alive = false
      dispose()
    }
  }, [])

  const session = props.session || {}
  const nodes = Array.isArray(session.nodes) ? session.nodes : []
  const s = fold(nodes, pricing)

  const secondary = { color: 'var(--dsw-alias-label-secondary)' }
  const mono = {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: '12px',
    lineHeight: '20px',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
  }

  if (loadState === 'loading') {
    return React.createElement(
      'div',
      { style: Object.assign({ color: 'var(--dsw-alias-label-secondary)' }, mono) },
      '💰 计费：价格表加载中…',
    )
  }

  if (loadState === 'not_configured') {
    return React.createElement(
      'div',
      { style: Object.assign({ color: 'var(--dsw-alias-label-secondary)' }, mono) },
      '💰 计费：未配置价格表地址，请在 profile 中为 dsh-gateway-billing 设置 config.pricingUrl',
    )
  }

  if (loadState === 'failed') {
    return React.createElement(
      'div',
      {
        style: Object.assign({ color: 'var(--dsw-alias-state-warn-primary)', cursor: 'pointer' }, mono),
        onClick: () => {
          setLoadState('loading')
          const connection = ctx.get('connection')
          if (!connection) return
          connection.rpc.call('/billing', 'refresh', {}).then(
            (result) => {
              if (result.success && result.data) {
                setPricing(result.data)
                setLoadState(result.data.error === 'not_configured' ? 'not_configured' : 'ready')
              } else {
                setLoadState('failed')
              }
            },
            () => setLoadState('failed'),
          )
        },
      },
      '💰 计费：价格表加载失败，点击重试',
    )
  }

  const children = []
  if (s.billed === 0 && s.unknown === 0) {
    return React.createElement(
      'div',
      { style: Object.assign(secondary, mono) },
      '💰 计费：本次对话暂无模型调用',
    )
  }

  children.push(React.createElement('span', { key: 'c', style: { color: 'var(--dsw-alias-brand-primary)', fontWeight: 600 } }, '💰 ' + fmtCost(s.total)))
  if (s.models.length) {
    const last = s.models[s.models.length - 1]
    children.push(React.createElement('span', { key: 'm' }, last[0] + '×' + last[1].steps))
  }
  children.push(React.createElement('span', { key: 'in', style: secondary }, '输入 ' + fmtTokens(s.input)))
  children.push(React.createElement('span', { key: 'out', style: secondary }, '输出 ' + fmtTokens(s.output)))
  if (s.cache) children.push(React.createElement('span', { key: 'cch', style: secondary }, '缓存 ' + fmtTokens(s.cache)))
  if (s.unknown) children.push(React.createElement('span', { key: 'unk', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, s.unknown + ' 个模型未定价'))

  const title = s.models.length
    ? s.models.map(([m, v]) => m + '  ' + fmtCost(v.cost) + ' ×' + v.steps).join('\n')
    : undefined

  const rows = [React.createElement('div', { key: 'r1', style: Object.assign({ display: 'flex', alignItems: 'center', gap: '8px' }, mono), title: title }, children)]
  if (s.models.length > 1) {
    rows.push(
      React.createElement(
        'div',
        { key: 'r2', style: Object.assign({ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--dsw-alias-label-secondary)' }, mono) },
        s.models.map(([m, v]) => React.createElement('span', { key: m }, m + ' ' + fmtCost(v.cost))),
      ),
    )
  }
  return React.createElement('div', { style: { display: 'flex', flexDirection: 'column' } }, rows)
}

module.exports = {
  inject: ['timer'],
  apply(ctx) {
    const slots = ctx.get('slots')
    if (slots === undefined) return

    slots.inject('conversation.composer.dock', () =>
      slots.register(
        { name: 'conversation.composer.dock', id: 'billing' },
        (props) => React.createElement(BillingDock, Object.assign({ ctx: ctx }, props)),
      ),
    )
  },
  // exposed so tests/client.test.mjs can exercise the real shipped functions
  // directly (sandboxed eval) instead of maintaining a duplicate copy
  __testables: { fmtCost, fmtTokens, resolveRate, fold },
}

    return module.exports;
  },
});
