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

function normalizeRpcResult(value) {
  // The official Connection contract is { ok, value }. Keep a compatibility
  // path for the old local plugin response { success, data } during HMR.
  const result = value && value.result && value.ok === undefined && value.success === undefined ? value.result : value
  if (result && result.ok === false) {
    throw new Error(String(result.error?.message || result.error || 'billing RPC failed'))
  }
  if (result && result.ok === true && result.value) return result.value
  if (result && result.success === true && result.data) return result.data
  if (!result) {
    throw new Error('invalid billing RPC response')
  }
  {
    const error = result.error || result.message
    throw new Error(String(error || 'invalid billing RPC response'))
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function loadPricing(connection, endpoint) {
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const data = normalizeRpcResult(await connection.rpc.call('/billing', endpoint, {}))
      if (data.error === 'not_configured') return data
      if (data.error) throw new Error(String(data.error))
      if (!data.byModel || typeof data.byModel !== 'object') throw new Error('invalid pricing payload')
      return data
    } catch (error) {
      lastError = error
      if (attempt < 2) await sleep(250 * 2 ** attempt)
    }
  }
  throw lastError || new Error('billing RPC failed')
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

function projectionUsage(value) {
  if (!value || typeof value !== 'object') return null
  const input = Number(value.uncachedInputTokens) || 0
  const output = Number(value.outputTokens) || 0
  const cacheRead = Number(value.cacheReadTokens) || 0
  const cacheWrite = Number(value.cacheWriteTokens) || 0
  const total = input + output + cacheRead + cacheWrite
  return total > 0 ? { input, output, cache: cacheRead + cacheWrite, total } : null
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
  const [loadError, setLoadError] = React.useState(null)

  React.useEffect(() => {
    let alive = true
    const connection = ctx.get('connection')
    if (!connection) return

    const load = async (endpoint = 'pricing') => {
      setLoadState('loading')
      setLoadError(null)
      try {
        const data = await loadPricing(connection, endpoint)
        if (!alive) return
        setPricing(data)
        setLoadState(data.error === 'not_configured' ? 'not_configured' : 'ready')
      } catch (error) {
        if (alive) {
          setLoadError(String((error && error.message) || error || 'unknown error'))
          setLoadState('failed')
        }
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
  const windowStats = fold(nodes, pricing)
  const projected = typeof props.useProjection === 'function'
    ? projectionUsage(props.useProjection('tokenUsage'))
    : null
  const windowTokens = windowStats.input + windowStats.output + windowStats.cache
  const hasHistoryGap = Boolean(projected && projected.total > windowTokens)
  const s = projected && hasHistoryGap
    ? Object.assign({}, windowStats, {
        input: Math.max(windowStats.input, projected.input),
        output: Math.max(windowStats.output, projected.output),
        cache: Math.max(windowStats.cache, projected.cache),
      })
    : windowStats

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
          setLoadError(null)
          const connection = ctx.get('connection')
          if (!connection) return
          loadPricing(connection, 'refresh').then(
            (data) => {
              setPricing(data)
              setLoadState(data.error === 'not_configured' ? 'not_configured' : 'ready')
            },
            (error) => {
              setLoadError(String((error && error.message) || error || 'unknown error'))
              setLoadState('failed')
            },
          )
        },
      },
      '💰 计费：价格表加载失败' + (loadError ? `（${loadError.slice(0, 120)}）` : '') + '，点击重试',
    )
  }

  const children = []
  if (s.billed === 0 && s.unknown === 0 && !projected) {
    return React.createElement(
      'div',
      { style: Object.assign(secondary, mono) },
      '💰 计费：当前会话暂无模型调用',
    )
  }

  if (projected && s.billed === 0 && s.unknown === 0) {
    return React.createElement(
      'div',
      { style: Object.assign(secondary, mono), title: '官方 tokenUsage projection 已记录调用，但当前历史窗口没有可关联的模型明细' },
      '💰 已调用：输入 ' + fmtTokens(s.input) + ' · 输出 ' + fmtTokens(s.output) + ' · 模型明细未在当前窗口中',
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
  if (hasHistoryGap) children.push(React.createElement('span', { key: 'gap', style: secondary }, '历史调用已计入 token，模型明细按当前窗口展示'))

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
  __testables: { fmtCost, fmtTokens, resolveRate, fold, normalizeRpcResult, projectionUsage },
}

    return module.exports;
  },
});
