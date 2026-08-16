let pricingUrl = null
let pricing = null
let lastError = 'not_configured'

function snapshot() {
  return {
    byModel: pricing ? pricing.byModel : {},
    bySegment: pricing ? pricing.bySegment : {},
    fetchedAt: pricing ? pricing.fetchedAt : null,
    error: lastError,
  }
}

export function buildPriceTable(records) {
  const byModel = {}
  const bySegment = {}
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
  }
  return { byModel, bySegment }
}

async function refresh() {
  if (!pricingUrl) {
    lastError = 'not_configured'
    return snapshot()
  }
  try {
    let data = null
    const res = await fetch(pricingUrl, {
      headers: { accept: 'application/json' },
    })
    if (res.ok) data = await res.json()
    if (!data || !Array.isArray(data.data)) throw new Error('unexpected pricing payload')

    const { byModel, bySegment } = buildPriceTable(data.data)
    pricing = { byModel, bySegment, fetchedAt: Date.now() }
    lastError = null
    console.log('[gateway-billing] pricing loaded:', Object.keys(byModel).length, 'models')
  } catch (e) {
    lastError = String((e && e.message) || e)
    console.error('[gateway-billing] pricing refresh failed:', lastError)
  }
  return snapshot()
}

export default {
  inject: ['connection'],
  async apply(ctx, config) {
    // Reset per apply(), not just per process: this profile's HMR layer can
    // re-run apply() on a live config edit, and stale pricing/error state from
    // a previous pricingUrl must not bleed into the newly configured one.
    pricingUrl = (config && config.pricingUrl) || null
    pricing = null
    lastError = pricingUrl ? null : 'not_configured'
    const rpc = ctx.connection.rpc

    const handler = async (endpoint, payload, signal) => {
      if (endpoint === 'pricing') {
        if (!pricing && pricingUrl) await refresh()
        return { success: true, data: snapshot() }
      }
      if (endpoint === 'refresh') {
        await refresh()
        return { success: true, data: snapshot() }
      }
      return { error: { code: 'UNKNOWN', message: 'unknown endpoint: ' + endpoint } }
    }

    // register the RPC channel; registrant is auto-disposed when fiber is cleaned up
    const dispose = await rpc.handle('/billing', handler, { authority: 'loopback' })
    ctx.effect(() => dispose)

    // warm up pricing
    if (pricingUrl) refresh()
  },
}