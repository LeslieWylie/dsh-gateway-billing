# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This
project has not cut a tagged release yet; everything below has landed under
`0.1.0`.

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
