import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin, { buildPriceTable } from '../lib/index.js'

test('buildPriceTable: token-based pricing entry', () => {
  const { byModel } = buildPriceTable([
    { model_name: 'gpt-4o', quota_type: 0, model_ratio: 2.5, completion_ratio: 4, model_price: 0 },
  ])
  assert.deepEqual(byModel['gpt-4o'], { q: 0, r: 2.5, cr: 4, p: 0 })
})

test('buildPriceTable: fixed per-call pricing entry', () => {
  const { byModel } = buildPriceTable([
    { model_name: 'dall-e-3', quota_type: 1, model_ratio: 0, completion_ratio: 0, model_price: 0.04 },
  ])
  assert.equal(byModel['dall-e-3'].q, 1)
  assert.equal(byModel['dall-e-3'].p, 0.04)
})

test('buildPriceTable: malformed/missing numeric fields default sensibly', () => {
  const { byModel } = buildPriceTable([{ model_name: 'weird-model' }])
  assert.deepEqual(byModel['weird-model'], { q: 0, r: 0, cr: 1, p: 0 })
})

test('buildPriceTable: entries with no model_name are skipped', () => {
  const { byModel } = buildPriceTable([{ model_name: '', model_ratio: 1 }, { model_ratio: 2 }])
  assert.deepEqual(byModel, {})
})

test('buildPriceTable: bySegment falls back to the last path component', () => {
  const { bySegment } = buildPriceTable([
    { model_name: 'openai/gpt-4o', quota_type: 0, model_ratio: 2.5, completion_ratio: 4 },
  ])
  assert.equal(bySegment['gpt-4o'].r, 2.5)
})

test('buildPriceTable: creates aliases for dated deployment model names', () => {
  const { byAlias } = buildPriceTable([
    { model_name: 'ali/deepseek-v4-flash', quota_type: 0, model_ratio: 0.214 },
  ])
  assert.equal(byAlias['deepseek-v4-flash'].r, 0.214)
})

test('buildPriceTable: first entry wins on duplicate segment names', () => {
  const { bySegment } = buildPriceTable([
    { model_name: 'providerA/shared-name', model_ratio: 1 },
    { model_name: 'providerB/shared-name', model_ratio: 99 },
  ])
  assert.equal(bySegment['shared-name'].r, 1)
})

// --- apply() / RPC handler integration ---

function fakeCtx() {
  let handler = null
  return {
    ctx: {
      connection: { rpc: { handle: async (path, h) => { handler = h; return () => {} } } },
      effect: (fn) => fn(),
    },
    call: (endpoint, payload) => handler(endpoint, payload, undefined),
  }
}

test('apply(): not_configured when pricingUrl is missing', async () => {
  const { ctx, call } = fakeCtx()
  await plugin.apply(ctx, {})
  const result = await call('pricing', {})
  assert.equal(result.value.error, 'not_configured')
})

test('apply(): unknown endpoint returns an error, not a silent no-op', async () => {
  const { ctx, call } = fakeCtx()
  await plugin.apply(ctx, {})
  const result = await call('nonsense', {})
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'internal')
})

test('apply(): successful refresh populates pricing and clears the error', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ data: [{ model_name: 'gpt-4o', quota_type: 0, model_ratio: 2.5, completion_ratio: 4 }] }),
  })
  const { ctx, call } = fakeCtx()
  await plugin.apply(ctx, { pricingUrl: 'https://gw.example/api/pricing' })
  const result = await call('refresh', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.error, null)
  assert.equal(result.value.byModel['gpt-4o'].r, 2.5)
})

test('apply(): failed fetch surfaces a distinct error, never a silent $0', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => ({}) })
  const { ctx, call } = fakeCtx()
  await plugin.apply(ctx, { pricingUrl: 'https://gw.example/api/pricing' })
  const result = await call('refresh', {})
  assert.equal(result.value.error, 'pricing HTTP 502')
})

test('apply(): re-apply with a new config resets stale pricing/error state (HMR case)', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ data: [{ model_name: 'gpt-4o', model_ratio: 1 }] }),
  })
  const first = fakeCtx()
  await plugin.apply(first.ctx, { pricingUrl: 'https://gw.example/api/pricing' })
  await first.call('refresh', {})

  const second = fakeCtx()
  await plugin.apply(second.ctx, {})
  const result = await second.call('pricing', {})
  assert.equal(result.value.error, 'not_configured')
  assert.deepEqual(result.value.byModel, {})
})
