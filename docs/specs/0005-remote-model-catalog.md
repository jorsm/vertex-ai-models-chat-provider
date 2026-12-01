---
id: "0005"
title: Remote model catalog
description: Fetch the default model catalog from GitHub raw on a configurable branch of jorsm/vertex-ai-models-chat-provider (defaulting to main) on direct resolution and fall back to the bundled catalog on failure.
status: implemented
date: 2026-12-01
supersedes: none
code:
    - package.json
    - src/ModelCatalogResolver.ts
    - src/VertexChatModelDispatcher.ts
    - src/CostStatusBar.ts
    - src/extension.ts
---

# 0005 — Remote model catalog

## Goal

Keep direct-mode model definitions and pricing estimates up to date without requiring an extension release or user upgrade, by downloading the default `models.json` from a configurable branch of `jorsm/vertex-ai-models-chat-provider` (defaulting to `main` when unset or empty) and falling back to the bundled `src/models.json` whenever the remote fetch or validation fails.

## Context

Today `ModelCatalogResolver` (`src/ModelCatalogResolver.ts`) resolves catalogs using `Proxy > Workspace > User > Bundled`. When model pricing or entries change in `src/models.json` (for example promotional pricing expiration), users who have not updated the extension continue using stale bundled prices until they install a new VSIX.

## Non-goals

- Changing proxy catalog discovery (`proxyUrl` continues to use the server catalog exclusively).
- Allowing arbitrary remote URLs or repositories (only the branch on `jorsm/vertex-ai-models-chat-provider` is configurable; custom catalogs from other sources use Workspace `.vscode/models.json` or User `models.json`).
- Fetching remotely when seeding a new custom Workspace or User `models.json` (`seedIfAbsent` continues to use the bundled catalog so file creation works offline).
- Changing the catalog JSON schema (`schemas/models.schema.json`).

## Decisions

- **Authoritative remote URL template:** `https://github.com/jorsm/vertex-ai-models-chat-provider/raw/refs/heads/<branch>/src/models.json`, requested with redirect following enabled and a bounded timeout (`10_000` ms). The repository owner and name are fixed to `jorsm/vertex-ai-models-chat-provider`.
- **Configurable branch (`vertexAiChat.modelCatalogBranch`):** Configured in `package.json` with default `"main"`. When the setting is unset, empty (`""`), or whitespace-only, it resolves to `"main"` for full backward compatibility. Non-empty values are validated as git branch path segments (`[A-Za-z0-9._-]+` separated by `/`, disallowing leading/trailing `/`, `//`, `..`, leading `.` or `-`, trailing `.` or `.lock`, URL schemes, queries, fragments, and whitespace). Invalid non-empty values log a clear warning and fall back to the bundled catalog without contacting any remote host.
- **Precedence:** `Proxy > Workspace (.vscode/models.json) > User (globalStorageUri/models.json) > Remote > Bundled (src/models.json)`.
- **Strict remote validation:** The downloaded payload is parsed with `parseModelCatalog(parsed)` without partial tolerance; any HTTP error, network/timeout failure, invalid JSON, or schema violation falls back cleanly to the bundled catalog.
- **Refresh behavior:** `VertexChatModelDispatcher.resetConnection()` (invoked by `vertexAiChat.refreshModels`, project/proxy changes, and auth changes) calls `catalogResolver.invalidateCache()` so Refresh Models re-fetches the remote catalog. Changing `vertexAiChat.modelCatalogBranch` in `src/extension.ts` also invalidates the catalog cache and, in direct mode when `vertexAiChat.projectId` is configured, resets the connection and runs model discovery (otherwise refreshes the status bar). Concurrent `getEffectiveCatalog()` calls share one in-flight resolution.

## Behavior and invariants

- **Observable logging:** `ModelCatalogResolver` logs clearly to the extension Output channel (`Google Agent Platform for Copilot Chat`) when starting the download from the remote URL (including the resolved branch), when the remote catalog is loaded (including branch, candidate model count, and duration), and when downloading, validating the branch setting, or validating the remote catalog fails and falls back to the bundled `models.json`.
- **Proxy isolation:** When `proxyUrl` is configured, `proxyCatalog` takes precedence and the remote GitHub URL is never contacted.
- **Override isolation:** When a valid Workspace or User `models.json` exists, it takes precedence and the remote GitHub URL is not contacted.
- **Status bar:** `CostStatusBar` reports `Remote Catalog` when `getActiveSource()` returns `"remote"`, and `Bundled Catalog` when falling back to `"bundled"`.

## Deliverables

- [x] D1. Add `vertexAiChat.modelCatalogBranch` (default `"main"`, empty -> `"main"`) in `package.json`, and update `ModelCatalogResolver` to validate the branch, fetch from `https://github.com/jorsm/vertex-ai-models-chat-provider/raw/refs/heads/<branch>/src/models.json`, and strictly validate the response before falling back to the bundled catalog, with deduplicated in-flight resolution and clear Output channel logs.
- [x] D2. Invalidate the catalog cache on `VertexChatModelDispatcher.resetConnection()` and `vertexAiChat.modelCatalogBranch` configuration changes so `Refresh Models` and branch updates re-fetch the remote catalog, and display `Remote Catalog` in `CostStatusBar`.
- [x] D3. Add automated tests covering remote fetch success, configurable branch and empty/whitespace fallback to `main`, invalid branch rejection without network calls, HTTP/network/timeout/validation fallbacks, override and proxy isolation, log messages, cache invalidation on refresh, and status bar rendering.

## Acceptance checks

- `npm run check` passes (Prettier formatting, ESLint with zero warnings, TypeScript compile, and all `test/*.test.js` suites).
- Tests verify that:
    1. Direct catalog resolution defaults to `main` (including when `vertexAiChat.modelCatalogBranch` is unset, `""`, or whitespace), fetches the exact GitHub URL for the configured branch (including nested branch names like `feature/foo`), logs the download and loaded model count, and caches the result across repeated calls.
    2. Invalid `vertexAiChat.modelCatalogBranch` values (such as full URLs, `..`, `?`, `#`, whitespace) log a clear warning, make zero network requests, and fall back to bundled `models.json`.
    3. HTTP errors, network/timeout errors, malformed JSON, and invalid schema payloads log a clear fallback warning and return the bundled `models.json` with source `"bundled"`.
    4. Workspace, User, and Proxy catalogs prevent remote requests; `Refresh Models` (`resetConnection`) invalidates the cache and triggers a fresh remote download.
