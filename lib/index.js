let pricingUrl = null
let pricing = null
let lastError = 'not_configured'
let refreshPromise = null

function modelVariants(value) {
  const raw = String(value || '').trim()
  if (!raw) return []
  const lower = raw.toLowerCase()
  const segment = lower.split('/').pop() || lower
  const variants = new Set([lower, segment])
  for (const value of [lower, segment]) {
    // Gateways commonly append a dated deployment suffix, e.g.
    // deepseek-v4-flash-0731. Treat it as the same billable model when the
    // price table only publishes the stable model name.
    variants.add(value.replace(/[-_:](?:\d{4,}|v?\d+(?:\.\d+){1,2})$/, ''))
  }
  return [...variants].filter(Boolean)
}

function snapshot() {
  return {
    byModel: pricing ? pricing.byModel : {},
    bySegment: pricing ? pricing.bySegment : {},
    byAlias: pricing ? pricing.byAlias : {},
    fetchedAt: pricing ? pricing.fetchedAt : null,
    error: lastError,
  }
}

export function buildPriceTable(records) {
  const byModel = {}
  const bySegment = {}
  const byAlias = {}
  for (const rec of records) {
    const name = String(rec.model_name || '')
    if (!name) continue
    const entry = {
      q: rec.quota_type === 1 ? 1 : 0,
      r: Number(rec.model_ratio) || 0,
      cr: Number(rec.completion_ratio) || 1,
      p: Number(rec.model_price) || 0,
    }
    byModel[name] = entry
    const seg = name.split('/').pop()
    if (seg && bySegment[seg] === undefined) bySegment[seg] = entry
    for (const alias of modelVariants(name)) {
      if (byAlias[alias] === undefined) byAlias[alias] = entry
    }
  }
  return { byModel, bySegment, byAlias }
}

async function refresh() {
  if (refreshPromise) return refreshPromise

  const run = (async () => {
  if (!pricingUrl) {
    lastError = 'not_configured'
    return snapshot()
  }
  try {
    let data = null
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10_000)
    let res
    try {
      res = await fetch(pricingUrl, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeout)
    }
    if (res.ok) data = await res.json()
    if (!res.ok) throw new Error(`pricing HTTP ${res.status}`)
    if (!data || !Array.isArray(data.data)) throw new Error('unexpected pricing payload')

    const { byModel, bySegment, byAlias } = buildPriceTable(data.data)
    pricing = { byModel, bySegment, byAlias, fetchedAt: Date.now() }
    lastError = null
    console.log('[gateway-billing] pricing loaded:', Object.keys(byModel).length, 'models')
  } catch (e) {
    lastError = String((e && e.message) || e)
    console.error('[gateway-billing] pricing refresh failed:', lastError)
  }
  return snapshot()
  })()

  refreshPromise = run
  try {
    return await run
  } finally {
    if (refreshPromise === run) refreshPromise = null
  }
}

export default {
  inject: ['connection'],
  async apply(ctx, config) {
    // Reset per apply(), not just per process: this profile's HMR layer can
    // re-run apply() on a live config edit, and stale pricing/error state from
    // a previous pricingUrl must not bleed into the newly configured one.
    pricingUrl = (config && config.pricingUrl) || null
    pricing = null
    refreshPromise = null
    lastError = pricingUrl ? null : 'not_configured'
    const rpc = ctx.connection.rpc

    const handler = async (endpoint, payload, signal) => {
      if (endpoint === 'pricing') {
        if (!pricing && pricingUrl) await refresh()
        return { ok: true, value: snapshot() }
      }
      if (endpoint === 'refresh') {
        await refresh()
        return { ok: true, value: snapshot() }
      }
      return {
        ok: false,
        error: { code: 'internal', message: 'unknown endpoint: ' + endpoint, details: {} },
      }
    }

    // register the RPC channel; registrant is auto-disposed when fiber is cleaned up
    const dispose = await rpc.handle('/billing', handler, { authority: 'loopback' })
    ctx.effect(() => dispose)

    // warm up pricing
    if (pricingUrl) refresh()
  },
}
