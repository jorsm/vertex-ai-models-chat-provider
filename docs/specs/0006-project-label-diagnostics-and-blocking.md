---
id: "0006"
title: Project label diagnostics and blocking
description: Verbose privacy-safe Output diagnostics for label configuration and project label resolution, with cooldown-bounded blocking notifications on both transports.
status: implemented
date: 2026-12-09
supersedes: none
code:
    - src/VertexChatModelDispatcher.ts
    - src/extension.ts
    - src/utils/Logger.ts
---

# 0006 — Project label diagnostics and blocking

## Goal

Make the `Google Agent Platform for Copilot Chat` Output channel self-explanatory about label configuration, workspace overrides, and project-label resolution, and ensure that whenever `vertexAiChat.enableProjectLabel` is active and no valid `vscode-vertex-ai-project` value can be resolved, the extension writes a detailed diagnostic explanation of what happened and why it failed, blocks the request before contacting any backend, and shows a blocking notification with direct access to the Output channel.

## Context

In multi-window VS Code setups, Copilot SDK sessions run through VS Code's shared `agenthost` process, whose BYOK loopback bridge may invoke `VertexChatModelDispatcher` in a different VS Code window than the one where the user started the chat:

- If the window hosting the BYOK bridge overrides `vertexAiChat.enableProjectLabel` to `false` in its `.code-workspace` or folder settings while User settings have `true`, requests omit `vscode-vertex-ai-project` and fail at the proxy with `HTTP 400: Missing required label 'vscode-vertex-ai-project'` (surfaced by Copilot SDK after retries as `502 HTTP 400: ...`), with zero indication in the log of why the label was omitted.
- If the window hosting the request has `vertexAiChat.enableProjectLabel` enabled in an empty window or an unresolvable workspace context, `resolveProjectLabel` already throws `LanguageModelError.Blocked`, **but** `failMissingLabelValue` logs only a single terse line without explaining which inputs or fallback strategies were evaluated and why each failed, and `missingLabelWarnings` suppresses `vscode.window.showErrorMessage` permanently for the rest of the session after the first failure.

## Non-goals

- Changing which project label value is chosen for a given workspace, folder, or `vertexAiChat.projectLabelValue` setting (existing resolution precedence and ignoring `globalValue` for `projectLabelValue` remain unchanged).
- Changing how VS Code's `agenthost` routes BYOK requests across windows (controlled by VS Code / Copilot Chat).
- Logging raw `userLabelValue`, email addresses, prompt text, model output, tool arguments, or credentials (spec 0002 B11).

## Decisions

- **Verbose, privacy-safe label diagnostics (`src/VertexChatModelDispatcher.ts`, `src/extension.ts`):**
    - On activation, configuration changes, workspace-folder changes, and before each inference request, log effective `enableUserLabel` and `enableProjectLabel` values together with their origin scope (`workspaceFolder`, `workspace`, `global`, or `default`) and whether a workspace override differs from User (`global`) settings.
    - When `enableProjectLabel` is active and succeeds, log the resolved project label and the resolution strategy that produced it.
    - When `enableProjectLabel` is active and fails to resolve a valid label, emit a structured multi-line diagnostic log explaining the active setting scope, `resource` URI status, `projectLabelValue` inspection across scopes (explicitly flagging if a User `globalValue` was set and ignored, or if a workspace/folder value sanitized to empty), `workspaceFile` / `workspace.name` / `workspaceFolders` state, every fallback strategy evaluated and why it did not match, that the request was blocked before contacting Vertex AI or the proxy, and how to fix it.
    - Never log raw `userLabelValue` or user identity in any new log lines (only whether `userLabelValue` or `AuthManager.getIdentity()` succeeded and from which scope).
- **Blocking and notification with cooldown (`src/VertexChatModelDispatcher.ts`, `src/utils/Logger.ts`):**
    - Continue blocking before discovery wait and before any HTTP/SDK call by throwing `vscode.LanguageModelError.Blocked(...)` identically on both direct and proxy transports.
    - Replace permanent session-wide suppression (`Set`) with a 30-second cooldown per label (`Map<"user" | "project", number>`), reset on successful label resolution or relevant configuration/workspace-folder changes. This prevents duplicate popup spam during automated retry loops (such as Copilot SDK's 5-retry burst) while ensuring subsequent user attempts still display a blocking notification.
    - Add a `"Show Output"` action button to the blocking `vscode.window.showErrorMessage` notification that opens `Google Agent Platform for Copilot Chat` via `Logger.show(true)`.
- **Explanatory gateway missing-label log (`src/VertexChatModelDispatcher.ts`):**
    - When `GatewayError` status `400` reports `Missing required label 'vscode-vertex-ai-project'` (or `'vscode-vertex-ai-user'`), log an explanatory message showing the effective local toggle & scope in the current window and noting that shared Copilot Agent Host requests from another window may execute here, and trigger the cooldown-bounded blocking notification with `"Show Output"`.

## Behavior and invariants

- Requests blocked by `failMissingLabelValue` make zero upstream HTTP calls and record zero usage on both direct and proxy transports.
- The thrown `LanguageModelError` keeps `code === "Blocked"` and starts with `Local configuration error: 'vscode-vertex-ai-<label>' is enabled but ... No request was sent.`.
- New log lines never include user email addresses, `userLabelValue` contents, prompt/output text, tool arguments, or credentials.

## Deliverables

- [x] D1. Add `Logger.show()` and activation / config-change / workspace-change label diagnostics in `src/extension.ts`.
- [x] D2. Add verbose project/user label resolution diagnostics, cooldown-bounded blocking notifications with `"Show Output"`, and gateway missing-label diagnostic hints in `src/VertexChatModelDispatcher.ts` (parity across direct and proxy transports).
- [x] D3. Add automated tests on both direct and proxy transports covering verbose failure diagnostics, pre-request blocking, cooldown-bounded notifications (including `"Show Output"` and reset on config change), workspace-override scope logging, and privacy (no user identity leaked in new logs).

## Acceptance checks

- `npm run check` passes (Prettier formatting, ESLint with zero warnings, TypeScript compilation, and all `test/*.test.js` suites).
- Tests verify on both direct and proxy transports:
    1. When `enableProjectLabel` is `true` and resolution fails (including when `projectLabelValue` is only set at `global` scope or no workspace is open), zero backend requests are made, `LanguageModelError.Blocked` is thrown, verbose multi-line diagnostics explaining why every strategy failed appear in logs, and `showErrorMessage` is invoked with `"Show Output"`.
    2. Repeated blocked calls within the 30-second cooldown do not spam `showErrorMessage`, while calls after cooldown expiry or after `resetMissingLabelWarnings()` / config change show the blocking notification again.
    3. When `enableProjectLabel` is disabled by a workspace override (`globalValue: true`, `workspaceValue: false`), logs clearly report the workspace override; when `GatewayError` 400 reports `Missing required label 'vscode-vertex-ai-project'`, logs explain the local setting scope and `showErrorMessage` is triggered.
    4. User identity markers in `userLabelValue` or `getIdentity()` never appear in the new label-resolution logs.

## Open questions

None.
