import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// lib/client.js is shipped as a browser bundle wrapped in
// window.__ModuleLoader__.load({ factory: (require) => {...} }), not a
// plainly-importable module. Sandbox-eval the real source instead of
// duplicating its logic, so this test breaks the day the shipped file's
// actual behavior changes rather than the day a hand-copied twin drifts.
const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

function loadClientModule() {
  let captured = null
  const fakeWindow = { __ModuleLoader__: { load: (opts) => { captured = opts } } }
  new Function('window', source)(fakeWindow)
  const fakeReact = {
    createElement: (...args) => ({ __element: args }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
  }
  const fakeRequire = (name) => {
    if (name === 'react') return fakeReact
    throw new Error('unexpected require: ' + name)
  }
  return captured.factory(fakeRequire)
}

test('browser bundle registers the package name expected by the profile loader', () => {
  let captured = null
  const fakeWindow = { __ModuleLoader__: { load: (opts) => { captured = opts } } }
  new Function('window', source)(fakeWindow)
  assert.equal(captured.id, 'dsh-gateway-billing')
})

const { __testables } = loadClientModule()
const { fmtCost, fmtTokens, resolveRate, fold, normalizeRpcResult, projectionUsage } = __testables

test('normalizeRpcResult: accepts official ok/value RPC contract', () => {
  assert.deepEqual(normalizeRpcResult({ ok: true, value: { byModel: {} } }), { byModel: {} })
})

test('normalizeRpcResult: keeps compatibility with the old success/data shape', () => {
  assert.deepEqual(normalizeRpcResult({ success: true, data: { byModel: {} } }), { byModel: {} })
})

test('fmtCost: zero, negative, and non-finite amounts render as $0', () => {
  assert.equal(fmtCost(0), '$0')
  assert.equal(fmtCost(-5), '$0')
  assert.equal(fmtCost(NaN), '$0')
})

test('fmtCost: amounts >= 1 cent use a fixed 4-decimal form', () => {
  assert.equal(fmtCost(0.01), '$0.0100')
  assert.equal(fmtCost(1.23456), '$1.2346')
})

test('fmtCost: sub-cent amounts use a trimmed 3-significant-digit form', () => {
  assert.equal(fmtCost(0.005), '$0.005')
  assert.equal(fmtCost(0.0009), '$0.0009')
})

test('fmtTokens: zero and sub-thousand counts render as plain integers', () => {
  assert.equal(fmtTokens(0), '0')
  assert.equal(fmtTokens(500), '500')
})

test('fmtTokens: thousands get a trimmed K suffix', () => {
  assert.equal(fmtTokens(1500), '1.5K')
  assert.equal(fmtTokens(2000), '2K')
})

test('fmtTokens: millions get a trimmed M suffix', () => {
  assert.equal(fmtTokens(1_500_000), '1.5M')
  assert.equal(fmtTokens(2_000_000), '2M')
})

test('projectionUsage: reads official whole-session token buckets', () => {
  assert.deepEqual(projectionUsage({
    uncachedInputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 25,
    cacheWriteTokens: 5,
  }), { input: 100, output: 50, cache: 30, total: 180 })
})

test('projectionUsage: absent or empty projections do not create a false call', () => {
  assert.equal(projectionUsage(undefined), null)
  assert.equal(projectionUsage({ uncachedInputTokens: 0, outputTokens: 0 }), null)
})

test('resolveRate: exact model match wins over segment fallback', () => {
  const pricing = { byModel: { 'openai/gpt-4o': { r: 1 } }, bySegment: { 'gpt-4o': { r: 2 } } }
  assert.equal(resolveRate('openai/gpt-4o', pricing).r, 1)
})

test('resolveRate: falls back to the last path segment when no exact match', () => {
  const pricing = { byModel: {}, bySegment: { 'gpt-4o': { r: 2 } } }
  assert.equal(resolveRate('someproxy/openai/gpt-4o', pricing).r, 2)
})

test('resolveRate: strips dated deployment suffixes used by gateway response models', () => {
  const pricing = { byModel: {}, bySegment: { 'deepseek-v4-flash': { r: 0.214 } } }
  assert.equal(resolveRate('deepseek-v4-flash-0731', pricing).r, 0.214)
})

test('resolveRate: returns null when nothing matches, or pricing/model is missing', () => {
  assert.equal(resolveRate('unknown-model', { byModel: {}, bySegment: {} }), null)
  assert.equal(resolveRate('gpt-4o', null), null)
  assert.equal(resolveRate('', { byModel: {}, bySegment: {} }), null)
})

test('fold: non-assistant nodes are ignored entirely', () => {
  const nodes = [{ kind: 'user', usage: { inputTokens: 999 } }]
  const s = fold(nodes, null)
  assert.equal(s.input, 0)
  assert.equal(s.total, 0)
})

test('fold: token-based rate computes cost from the documented formula', () => {
  const pricing = { byModel: { 'm': { q: 0, r: 2.5, cr: 4 } }, bySegment: {} }
  const nodes = [{ kind: 'assistant', provenance: { model: 'm' }, usage: { inputTokens: 1000, outputTokens: 500 } }]
  const s = fold(nodes, pricing)
  // (2 * 2.5 * (1000 + 0 + 500*4)) / 1e6 = (5 * 3000) / 1e6 = 0.015
  assert.equal(s.total, 0.015)
  assert.equal(s.billed, 1)
  assert.equal(s.unknown, 0)
})

test('fold: fixed per-call rate charges a flat price regardless of token counts', () => {
  const pricing = { byModel: { 'm': { q: 1, p: 0.04 } }, bySegment: {} }
  const nodes = [{ kind: 'assistant', provenance: { model: 'm' }, usage: { inputTokens: 999999 } }]
  const s = fold(nodes, pricing)
  assert.equal(s.total, 0.04)
})

test('fold: a model with no price-table entry is counted as unknown, never billed as $0 silently', () => {
  const nodes = [{ kind: 'assistant', provenance: { model: 'unpriced-model' }, usage: { inputTokens: 100 } }]
  const s = fold(nodes, { byModel: {}, bySegment: {} })
  assert.equal(s.unknown, 1)
  assert.equal(s.billed, 0)
  assert.equal(s.total, 0)
})

test('fold: multiple calls to the same model aggregate into one row', () => {
  const pricing = { byModel: { 'm': { q: 1, p: 0.04 } }, bySegment: {} }
  const nodes = [
    { kind: 'assistant', provenance: { model: 'm' }, usage: {} },
    { kind: 'assistant', provenance: { model: 'm' }, usage: {} },
  ]
  const s = fold(nodes, pricing)
  assert.equal(s.models.length, 1)
  const [, row] = s.models[0]
  assert.equal(row.steps, 2)
  assert.equal(row.cost, 0.08)
})
