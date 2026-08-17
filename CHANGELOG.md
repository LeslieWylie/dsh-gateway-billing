# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This
project has not cut a tagged release yet; everything below is unreleased.

## [0.1.2] - Unreleased

### Fixed

- Read DSH's durable `tokenUsage` projection so paged or compacted sessions no
  longer appear to have no model calls; label missing in-window model detail
  explicitly.
- Return the official DSH RPC shape (`{ ok, value }`) instead of the legacy
  `{ success, data }` shape. The old response was HTTP 200 but failed the
  browser connection schema with `invalid_union`, leaving the dock stuck in a
  pricing-load failure state.
- Include the server-side alias index in the pricing snapshot so gateway model
  suffixes can resolve consistently in the client.
- Deduplicate concurrent refreshes, add a ten-second fetch timeout, and retry
  transient client RPC failures with bounded backoff.

## [0.1.0] - Unreleased

### Fixed

- Pricing endpoint was hardcoded to a single internal gateway URL in
  `lib/index.js` and repeated in both READMEs. Replaced with a required
  `config.pricingUrl` read in `apply(ctx, config)`, so the plugin ships with
  no gateway assumed and no internal domain in the tree.
- `apply()` did not reset `pricing`/`lastError` module state on re-entry, so a
  live config change (this profile's HMR layer can re-run `apply()` without a
  process restart) could leave stale pricing data from a previous
  `pricingUrl` visible under the new one. `apply()` now resets both on every
  call.
- The composer dock collapsed "pricing URL not configured" and "fetch failed"
  into the same generic failed state with a "click to retry" affordance that
  can't do anything for the former. Split into a distinct `not_configured`
  render with no retry control.

### Added

- `dsh.bundle` manifest and `cordis.patch.yml` insert entry, so the plugin is
  installable via `dsh plugin add` / profile `link:` the same way as the rest
  of this account's plugins.

## [0.1.0] - Initial release

- Per-conversation model billing dock: fetches a New API / One API-format
  price table, folds token usage per model across the current conversation,
  and renders a live cost readout in the composer dock.
