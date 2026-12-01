---
id: "0005"
title: Remote model catalog
description: Fetch the default model catalog from GitHub raw main on direct resolution and fall back to the bundled catalog on failure.
status: implemented
date: 2026-12-01
supersedes: none
code:
    - src/ModelCatalogResolver.ts
    - src/VertexChatModelDispatcher.ts
    - src/CostStatusBar.ts
---

# 0005 — Remote model catalog

## Goal

Keep direct-mode model definitions and pricing estimates up to date without requiring an extension release or user upgrade, by downloading the default `models.json` from the repository's `main` branch and falling back to the bundled `src/models.json` whenever the remote fetch or validation fails.

## Context

Today `ModelCatalogResolver` (`src/ModelCatalogResolver.ts`) resolves catalogs using `Proxy > Workspace > User > Bundled`. When model pricing or entries change in `src/models.json` (for example promotional pricing expiration), users who have not updated the extension continue using stale bundled prices until they install a new VSIX.

## Non-goals

- Changing proxy catalog discovery (`proxyUrl` continues to use the server catalog exclusively).
- Adding a user setting to configure a custom remote URL (custom overrides already exist via Workspace `.vscode/models.json` and User `models.json`).
- Fetching remotely when seeding a new custom Workspace or User `models.json` (`seedIfAbsent` continues to use the bundled catalog so file creation works offline).
- Changing the catalog JSON schema (`schemas/models.schema.json`).

## Decisions

- **Authoritative remote URL:** `https://github.com/jorsm/vertex-ai-models-chat-provider/raw/refs/heads/main/src/models.json`, requested with redirect following enabled and a bounded timeout (`10_000` ms).
- **Precedence:** `Proxy > Workspace (.vscode/models.json) > User (globalStorageUri/models.json) > Remote > Bundled (src/models.json)`.
- **Strict remote validation:** The downloaded payload is parsed with `parseModelCatalog(parsed)` without partial tolerance; any HTTP error, network/timeout failure, invalid JSON, or schema violation falls back cleanly to the bundled catalog.
- **Refresh behavior:** `VertexChatModelDispatcher.resetConnection()` (invoked by `vertexAiChat.refreshModels`, project/proxy changes, and auth changes) calls `catalogResolver.invalidateCache()` so Refresh Models re-fetches the remote catalog. Concurrent `getEffectiveCatalog()` calls share one in-flight resolution.

## Behavior and invariants

- **Observable logging:** `ModelCatalogResolver` logs clearly to the extension Output channel (`Google Agent Platform for Copilot Chat`) when starting the download from the remote URL, when the remote catalog is loaded (including candidate model count and duration), and when downloading or validating the remote catalog fails and falls back to the bundled `models.json`.
- **Proxy isolation:** When `proxyUrl` is configured, `proxyCatalog` takes precedence and the remote GitHub URL is never contacted.
- **Override isolation:** When a valid Workspace or User `models.json` exists, it takes precedence and the remote GitHub URL is not contacted.
- **Status bar:** `CostStatusBar` reports `Remote Catalog` when `getActiveSource()` returns `"remote"`, and `Bundled Catalog` when falling back to `"bundled"`.

## Deliverables

- [x] D1. Update `ModelCatalogResolver` to fetch and strictly validate `https://github.com/jorsm/vertex-ai-models-chat-provider/raw/refs/heads/main/src/models.json` before falling back to the bundled catalog, with deduplicated in-flight resolution and clear Output channel logs.
- [x] D2. Invalidate the catalog cache on `VertexChatModelDispatcher.resetConnection()` so `Refresh Models` re-fetches the remote catalog, and display `Remote Catalog` in `CostStatusBar`.
- [x] D3. Add automated tests covering remote fetch success, HTTP/network/timeout/validation fallbacks, override and proxy isolation, log messages, cache invalidation on refresh, and status bar rendering.

## Acceptance checks

- `npm run check` passes (Prettier formatting, ESLint with zero warnings, TypeScript compile, and all `test/*.test.js` suites).
- Tests verify that:
    1. Direct catalog resolution fetches the exact GitHub URL, logs the download and loaded model count, and caches the result across repeated calls.
    2. HTTP errors, network/timeout errors, malformed JSON, and invalid schema payloads log a clear fallback warning and return the bundled `models.json` with source `"bundled"`.
    3. Workspace, User, and Proxy catalogs prevent remote requests; `Refresh Models` (`resetConnection`) invalidates the cache and triggers a fresh remote download.
