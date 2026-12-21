# Changelog

All notable changes to the **Google Agent Platform (Vertex AI)** extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.7.19] — 2026-12-21

### Added

- Claude Opus 5.6 with Low/Medium/High/XHigh/Max thinking effort (Medium default), vision, tool calling, a 1M-token context and 128,000 output tokens. Costs are estimated at its global Vertex rates: $4 input, $20 output, $0.20 cache read and $5 cache write per million tokens. Vertex serves it only on the `global`, `us` and `eu` endpoints. It appears only after your project turns on data sharing with Anthropic (30-day retention) for this model, or is approved to use it with zero data retention; see the README.
- Claude Sonnet 5.6 with Low/Medium/High/XHigh/Max thinking effort (Medium default, where Sonnet 5.5 defaults to High), vision, tool calling, a 1M-token context and 128,000 output tokens. Costs are estimated at its global Vertex rates: $2 input, $10 output, $0.10 cache read and $2.50 cache write per million tokens. Like Opus 5.6, Vertex doesn't serve it on single-region endpoints, but it doesn't need data sharing.

### Fixed

- Correct the estimated costs of two Claude models to their global Vertex rates per million tokens. Sonnet 5.5 cache reads cost $0.10, not $0.20. Sonnet 5 costs $2 input, $10 output, $0.20 cache read and $2.50 cache write, not $3, $15, $0.30 and $3.75.

## [0.7.18] — 2026-12-20

### Added

- Gemini Helium (`gemini-helium`) with Minimal/Low/Medium/High/XHigh thinking effort (High default), vision and tool calling. Like the Gemini 4 models, it reserves a 65,536-token reasoning and output limit within its shared 1,048,576-token context. Costs are estimated at the global Standard rates per million tokens: $1.50 input, $7.50 output and $0.075 cache read. Google offers Gemini Helium to verified enterprise customers in `global` and `us` regions, so it appears only where discovery confirms access.

## [0.7.17] — 2026-12-09

### Added

- Verbose, privacy-safe Output channel diagnostics (`Google Agent Platform for Copilot Chat`) on activation, label/workspace configuration changes, and per-request label evaluation, including exact setting scopes (highlighting workspace overrides vs User settings) and an explanatory log and notification when the server rejects a request for a missing required label.
- Added a `"Show Output"` button to missing-label blocking error notifications, and replaced permanent session-wide warning suppression with a 30-second cooldown that resets when configuration or workspace folders change.

### Fixed

- When `vertexAiChat.enableProjectLabel` is enabled and no valid `vscode-vertex-ai-project` value can be resolved, the extension now writes a detailed multi-line breakdown of all inspected settings, workspace context, and evaluated fallback strategies before blocking the request and showing the blocking notification.

## [0.7.16] — 2026-12-02

### Fixed

- Pick up a new Google login on the next request after the credentials expire, without **Refresh Models** or a reload. This covers `gcloud auth application-default login` for Gemini and Claude, and `gcloud auth login` with the proxy. When Google asks you to sign in again (for example because of your organization's session length policy), the error now says so, and direct Claude requests show the sign-in message instead of a connection error.

## [0.7.15] — 2026-12-01

### Added

- Download the default `models.json` catalog remotely from `jorsm/vertex-ai-models-chat-provider` on GitHub (`https://github.com/jorsm/vertex-ai-models-chat-provider/raw/refs/heads/<branch>/src/models.json`) when no proxy, workspace, or user catalog override is active, falling back to the bundled `models.json` if the download or validation fails. Added `vertexAiChat.modelCatalogBranch` (defaults to `main`, and falls back to `main` when empty) to choose the repository branch while keeping the repository fixed. Running **Google Agent Platform: Refresh Models** or changing `vertexAiChat.modelCatalogBranch` invalidates the cache and re-fetches the remote catalog.

### Changed

- Update Gemini 4 Carbon and Gemini 4 Argon estimated pricing to the standard global rates ($4 input, $20 output, and $0.20 cache read per million tokens) after promotional pricing ended on November 30, 2026.

## [0.7.14] — 2026-11-20

### Added

- Gemini 4 Neon and Gemini 4 Hydrogen with Low/Medium/High/XHigh thinking effort (High default), vision and tool calling. Like the other Gemini 4 models, each reserves a 65,536-token reasoning and output limit within its shared 1,048,576-token context. Costs are estimated at the global Standard rates per million tokens: Neon $3 input, $15 output and $0.15 cache read; Hydrogen $1.50 input, $7.50 output and $0.075 cache read. Google offers Neon to verified enterprise customers, so it appears only where discovery confirms access.

### Changed

- Update Google Gen AI to 3.6.1. Gemini requests are unchanged on both transports; the SDK now requires Node.js 22, which the supported VS Code versions provide.

### Fixed

- Fail a Gemini response with the service's error when Vertex sends an error event in the middle of the stream, instead of ending with a silently truncated answer. Text already shown is kept and the request is not restarted.

## [0.7.13] — 2026-11-11

### Added

- Claude Fable 5.2 with Low/Medium/High/XHigh/Max thinking effort (High default), vision, tool calling, a 1M-token context and 128,000 output tokens. Costs are estimated at its global Vertex rates: $8 input, $40 output, $0.20 cache read and $10 cache write per million tokens. Vertex serves it only on the `global`, `us` and `eu` endpoints.
- Gemini 4 Carbon with Low/Medium/High thinking effort (Medium default), vision and tool calling. Like Gemini 4 Argon, it reserves a 65,536-token reasoning and output limit within its shared 1,048,576-token context, and costs are estimated at the global promotional rates through November 30, 2026. Google currently offers it to verified enterprise customers, so it appears only where discovery confirms access.

### Fixed

- End every Gemini request with a user turn. Gemini 4 Carbon rejects a chat history whose last turn is the model's, so such a history now gets an empty user turn appended.
- Report a Claude refusal as an error naming its policy category and explanation, instead of ending with an empty or partial answer. The refused request's tokens still count in usage and cost tracking.

### Removed

- Claude Haiku 4.5 from the bundled model catalog. If `vertexAiChat.commitMessageModel` is set to `claude-haiku-4-5`, commit-message generation now reports the model as unavailable: choose another model, such as Claude Haiku 5.5, or add Haiku 4.5 to a custom `models.json` catalog.

## [0.7.12] — 2026-10-14 (Pre-release)

### Changed

- Give proxy model discovery separate authentication and catalog HTTP deadlines: by default, 90 seconds for authentication (including shared CLI queue waiting), followed by 45 seconds for the request and response body. Changing the catalog timeout no longer changes the authentication allowance.
- Limit `vertexAiChat.gcloudCommandTimeoutSeconds` to whole seconds from 1 to 300; invalid values use the 20-second default.
- Simplify authentication coordination and remove unused catalog, provider, and retry helpers while preserving shared CLI serialization and cache invalidation.

### Fixed

- Activate credentials and refresh models only after the complete submitted terminal login command succeeds. Ignore command lookalikes, changed arguments, and chained commands; match the same shell execution when its start is observed.
- Stop already-cancelled proxy discovery before starting token acquisition and promptly release token-wait cancellation listeners when discovery ends.

## [0.7.11] — 2026-10-14 (Pre-release)

### Fixed

- Preserve underlying network error causes (such as `ENOTFOUND`, `ECONNRESET`, or `ETIMEDOUT`) in normalized proxy gateway errors so discovery and inference diagnostics explain why `fetch failed`.

## [0.7.10] — 2026-10-14 (Pre-release)

### Added

- Output channel lifecycle logging for model discovery in both proxy and direct Vertex AI modes (discovery start, per-endpoint probe status, discovered models, and total elapsed duration).

## [0.7.9] — 2026-10-14 (Pre-release)

### Added

- Configurable `gcloud` CLI command timeout via `vertexAiChat.gcloudCommandTimeoutSeconds` (default 20 seconds), with automatic retries on timeout for both proxy token acquisition and account identity lookups.
- Command Palette entry `vertexAiChat.showDashboard` (`Google Agent Platform: Show Usage & Costs Dashboard`).
- Interactive `"Login with gcloud"` terminal action for proxy authentication failures (`gcloud auth login`), alongside direct ADC authentication (`gcloud auth application-default login`).

### Changed

- Unified the retry engine across direct Vertex AI and proxy modes under `vertexAiChat.retryMaxDurationMinutes`, with per-attempt status/error diagnostics and resolved `gcloud` command logging in the Output channel.

### Fixed

- Avoid logging an error when clearing models during an intentional connection reset or manual `Refresh Models`.
- Skip direct ADC fallback logging and credential resolution when `vertexAiChat.proxyUrl` is configured.

## [0.7.8] — 2026-10-13

### Added

- Gemini 4 Argon with Low/Medium/High thinking effort (Medium default), vision, tool calling, and a 65,536-token reasoning/output limit. Reserve that output budget within its shared 1,048,576-token context and estimate costs using the global promotional pricing through November 30, 2026.

### Changed

- Update Google Gen AI to 2.29.1, Anthropic Vertex SDK to 0.20.4, and Google authentication library to compatible 10.9.1. Use standard `Headers` for proxy authentication with the newer clients.
- Disable Gemini SDK automatic continuation to retain single-stream inference and the existing retry/proxy contract; defer Argon's long decoding up to 1M output tokens.

### Fixed

- Preserve API-supplied Gemini tool-call IDs and response order across continuations, including Gemini 3 models, and retain separate signatures for parallel Gemini calls sharing a function name.
- Include Gemini reasoning tokens in reported output usage and cost estimates.

## [0.7.7] — 2026-10-12

### Fixed

- Accept proxy effort metadata directly without a capability-negotiation header or acknowledgement, allowing model selection with existing proxy discovery responses.

## [0.7.6] — 2026-10-12

### Fixed

- Restore legacy thinking-effort suffix aliases for Claude, Gemini, and Grok in older local and proxy catalogs without effort metadata. Requests use the base backend with the suffix's fixed effort; explicit effort metadata takes precedence.
- Share discovery probes across legacy effort aliases and their base model, preserving catalog order and model availability.
- Exclude local environment files from packaged extensions.

## [0.7.5] — 2026-10-11 (Pre-release)

### Added

- Thinking Effort command and Chat header contribution using stable APIs, with per-model User/Workspace preferences, named catalog defaults, current-value metadata, and cancellation/stale-policy handling.
- Optional named effort configuration in local catalogs and negotiated `effort-v1` proxy catalogs. Invalid definitions cannot grant bundled permissions.

### Changed

- Separate direct credential management and proxy token authentication under `src/auth/`, preserving the public authentication API, shared client identity, and serialized CLI operations.
- Use 15 model definitions with independent effort choices and explicit named defaults.
- Simplify the Thinking Effort model list to one line per model and show each effort value once, with gray Default text on the catalog default.
- Custom catalogs accept nonempty effort strings; backend APIs validate model support.
- Public provider invocations capture effort once; retries preserve that snapshot. Internal commit generation uses catalog defaults. All providers route by the literal catalog version.
- Refresh effort metadata without resetting connections or probing availability. Put the existing Refresh Models management command at the provider contribution's top level.

### Fixed

- In multi-root workspaces, resolve project label from `.code-workspace` configuration file when available and strip localized `(Workspace)` suffixes from `workspace.name`.
- Streamline label resolution workflows with prioritized early returns and descriptive comments.

## [0.7.4] — 2026-10-07 (Pre-release)

### Added

- Claude Haiku 5.5 with its default Medium effort plus explicit High and Max effort choices, a 1M-token input context, a 128K-token output limit, vision, and tool calling.
- Google Cloud global pricing for Claude Haiku 5.5, including prompt caching and higher rates when the complete input context exceeds 100K tokens.

## [0.7.3] — 2026-10-05

### Added

- Optional `vertexAiChat.proxyUrl` for an enterprise HTTP gateway where organizations can implement centralized metrics, policies, and business logic. Uses personal Google CLI ID tokens, a complete server catalog (variants, capabilities, limits and prices), and no direct fallback. Gemini and Claude only in proxy mode.
- Share chat/commit routing, repository-scoped project labels and usage accounting. Connect cancellation to both SDK transports and preserve native streaming/tool signatures.
- Consolidated [proxy setup and implementation contract](docs/proxy.md) and [compatibility verification](docs/proxy-compatibility.md), replacing development plans, branch reviews, and recorded demonstration results.
- Configurable model discovery timeout via `vertexAiChat.modelDiscoveryTimeoutSeconds`, with a default of 45 seconds per endpoint probe in each region.

### Changed

- `vertexAiChat.projectId` is required with or without `vertexAiChat.proxyUrl` and is now listed first in the settings; `proxyUrl` is optional. The two are no longer mutually exclusive: the project is sent to the proxy in the request path instead of the `gateway` placeholder.
- Probe each distinct model endpoint once per region during discovery, sharing availability across its effort variants and omitting effort parameters from discovery requests.
- Stagger endpoint discovery starts, limit concurrency to three, and retry transient failures up to three times with randomized backoff within the configured timeout. Keep all catalog effort variants available after a 429 response even when retries are exhausted.

## [0.6.8] — 2026-10-01

### Fixed

- Limit model discovery probes to 15 seconds and cancel unanswered requests so an unresponsive model cannot block usable models.
- Treat discovery timeouts and network failures as unavailable, disable discovery retries, and allow chat cancellation while waiting for discovery.
- Keep unavailable models out of the picker after discovery finishes without any usable models.

## [0.6.7] — 2026-09-29

### Fixed

- Updated Claude Sonnet 5.5 effort choices to High, Medium and Max.

## [0.6.6] — 2026-09-29

### Added

- Claude Sonnet 5.5
- A Google Cloud spend-cap recommendation that explains how to alert on rising Agent Platform costs and pause new usage at the configured monthly limit.

## [0.6.5] — 2026-09-23

### Added

- Claude Opus 5.5 with its default Medium effort plus explicit High and Max reasoning-effort choices, a 1M-token input context, a 128K-token output limit, vision, tool calling, and current Google Cloud pricing.
- A Max reasoning-effort choice for Claude Opus 4.8.

## [0.6.4] — 2026-09-17

### Added

- Grok 4.6 preview with vision, tool calling, and Low, Medium, and High reasoning effort.

### Changed

- Focus the Gemini catalog on Gemini 3 Flash Preview, Gemini 3.7 and 3.8 Flash, and Gemini 3.1 Pro.
- Correct Gemini 3.1 Pro and Grok 4.6 cost estimates above 200K input-context tokens.
- Show compact short-context pricing in the model picker and full pricing details on hover.
- Allow Grok 4.6 to use its full 524,288-token context capacity.
- Rename the Grok-specific provider and custom-catalog vendor from MaaS to Grok.

### Removed

- Qwen3 Coder, DeepSeek V3.2, Kimi K2 Thinking, and Grok 4.2 Reasoning.
- Duplicate explicit High entries for Grok 4.6 and Gemini 3.1 Pro, whose default entries already use High effort.

### Fixed

- Grok image understanding and leading system-prompt handling.
- Grok reasoning-token and cached-input cost estimates.
- Reliability of slower Grok vision and reasoning responses.

## [0.6.3] — 2026-09-08

### Added

- **Custom Commit Message Prompts** — Added the resource-scoped `vertexAiChat.commitMessagePrompt` setting for teams and individuals that want commit-message conventions beyond the built-in Conventional Commits prompt.

### Changed

- **Settings Organization** — Extension settings now appear in a deliberate order, with related cost-attribution controls grouped together and the commit-message prompt placed last.

## [0.6.2] — 2026-09-04

### Changed

- **Maintenance Release** — Routine stable release maintenance.

## [0.6.1] — 2026-09-03

### Fixed

- **Windows User Labels** — The automatic user-label fallback now launches the Windows `gcloud.cmd` wrapper through `cmd.exe`, allowing the active gcloud account to be resolved on Windows.

## [0.6.0] — 2026-09-03

### Added

- **Claude Generation 5 Max Effort** — Added Max effort support for Claude Opus 5, Sonnet 5, Fable 5, and Fable 5.1.

### Fixed

- **Claude Thinking Continuity** — Signed thinking and redacted-thinking blocks are now retained privately and restored unchanged across tool-use continuations instead of being dropped from message history.

## [0.5.12] — 2026-09-03

### Added

- **Gemini 3.8 and 3.7 Flash High Reasoning** — Added High thinking-level support for Gemini 3.8 and 3.7 Flash.

## [0.5.11] — 2026-09-02

### Added

- **Claude Fable 5.1** — Added the `claude-fable-5-1` model.
- **Gemini 3.8 Flash** — Added the `gemini-3.8-flash` model using the introductory global PayGo pricing through December 31, 2026.

### Fixed

- **Claude Billing Labels** — Anthropic Vertex requests now send the documented `X-Vertex-AI-Labels` header so opted-in labels are visible in Google Cloud Billing and BigQuery exports for PayGo usage.
- **Missing Label Detection** — When an enabled user or project label has no valid custom or automatic value, the extension now shows a one-time VS Code warning and writes a warning to the output channel instead of silently omitting it.
- **gcloud Identity Parsing** — The identity fallback now accepts only the first `gcloud config get-value account` output line when it is an email address, preventing component-update messages from corrupting labels.
- **Gemini 3.7 and 3.6 Flash Pricing** — Corrected the bundled dashboard estimates to the current global introductory PayGo rates: $0.75 input, $3.75 output, and $0.075 cached input per 1M tokens through December 31, 2026.

## [0.5.10] — 2026-08-25

### Added

- **Claude Opus 5** — Added support for the new `claude-opus-5` model.

## [0.5.9] — 2026-08-13

### Added

- **Gemini 3.7 Flash** — Added support for the new `gemini-3.7-flash` model.

## [0.5.8] — 2026-07-22

### Added

- **Gemini 3.6 Flash** — Added support for the new `gemini-3.6-flash` model.
- **Claude Sonnet 5** — Added the new `claude-sonnet-5` catalog entry.
- **Model Catalog Source in Status Bar** — The status bar tooltip now shows whether the active model catalog is bundled or provided via a workspace or user override.

### Changed

- **Faster Model Discovery** — Candidate models within each region are now probed in parallel instead of sequentially, reducing discovery latency. Providers are initialized once per region before probing starts.
- **Improved Error Logging** — Errors during inference and retries are now logged with full stack traces via a dedicated `Logger.error` method.
- **Retry Logic Refinement** — Added `UND_ERR_SOCKET` to the retryable network error codes and removed the overly broad `"terminated"` message match to avoid retrying non-transient failures.

## [0.5.7] — 2026-07-20

### Added

- **Dynamic Output Token Limits** — Anthropic and Google providers now respect the `maxOutputTokens` defined in the model catalog instead of being hardcoded to 4096. This enables full-length responses (up to 128k tokens) for supported models.
- **Improved Transient Error Handling** — Added `terminated` to the list of retryable errors to handle unexpected network connection drops during initial request handshakes.
- **Configuration Guardrails** — The extension now detects missing GCP Project IDs during discovery and provides clear actionable error messages.

### Changed

- **Refactored Provider Interface** — Improved internal performance by passing model metadata directly to inference methods, eliminating redundant disk I/O for catalog lookups.
- **Fail-Closed Authentication** — Explicitly selected Service Accounts now strictly adhere to the selection; the extension will no longer fall back to ambient system credentials if the selected method fails.

## [0.5.6] — 2026-07-17

### Changed

- **Workspace-Host Remote Support** — The extension now runs with the workspace so its language-model provider is available to Copilot Chat in Remote SSH, Dev Containers, Codespaces, and similar environments. Remote users must install the extension in the remote workspace and provide ADC or a Service Account there.
- **Fail-Closed Authentication** — A missing or invalid explicitly selected Service Account no longer falls back to an ambient ADC identity.
- Service Account JSON pasted into the extension is now masked while entering it.

## [0.5.5] — 2026-07-15

### Added

- ~~**Remote Development Support** — The extension can now run in either the local/UI or workspace extension host, supporting Remote SSH, Dev Containers, Codespaces, and similar VS Code remote workflows.~~
- **Portable Service Account Imports** — Service Account JSON files selected through VS Code are imported as encrypted snapshots into `SecretStorage`, so authentication no longer depends on a path being accessible from the extension host.
- **Stored Credential Management** — Added a command to remove stored Service Accounts. Re-importing an existing friendly name can replace its stored credential after confirmation.

### Changed

- **Local ADC Recovery** — When the extension runs locally against a remote workspace, the authentication recovery action runs the local `gcloud` installation and refreshes models after a successful login.
- **Optional Git Integration** — AI commit-message generation now activates the built-in Git extension when available and degrades gracefully when Git runs in a different extension host. Chat models, workspace file access, and tool calling remain available.
- **URI-Based Catalog Access** — Custom model catalogs now use VS Code's URI-aware filesystem APIs so workspace catalogs work across local and remote filesystems.

### Fixed

- **Remote Authentication Boundary** — Fixed the one-click ADC login action opening a terminal on the remote machine when the extension was installed locally.
- **Service Account File Boundary** — Fixed selected Service Account files being reduced to host-specific filesystem paths.

## [0.5.4] — 2026-06-19

### Added

- **Custom Model Catalogs** — Added support for user-level and workspace-level `models.json` overrides. Teams can now commit `.vscode/models.json` to share model configurations, while individuals can maintain private catalogs in extension storage.
- **Dynamic Catalog Resolution** — Implemented a prioritized resolution chain (Workspace > User > Bundled) for model discovery and usage tracking.
- **JSON Schema Validation** — Integrated automatic schema validation and autocomplete for custom model catalogs, ensuring correct configuration of vendors, pricing, and capabilities.
- **Auto-Discovery Watcher** — Saving a custom `models.json` now automatically triggers model re-discovery and refreshes the Copilot Chat model picker.

## [0.5.3] — 2026-06-11

### Added

- **Claude Fable 5 Support** — Added support for the high-end `Claude Fable 5` model via Vertex AI.

## [0.5.2] — 2026-06-03

### Added

- **xAI Grok 4.2 Support** — Added support for `Grok 4.2 Reasoning` via Vertex AI Models-as-a-Service (MaaS). Includes native reasoning extraction for deep-thinking responses.

## [0.5.1] — 2026-06-01

### Fixed

- **Removed Labels from Claude** — Removed GCP resource labels from Claude requests as the Anthropic SDK breaks when GCP labels are used with Anthropic models.
- **Zod Version Fix** — Fixed Zod version dependency that was preventing a clean installation for the OpenAI compatible version.

## [0.5.0] — 2026-05-31

### Added

- **Rebranded to Google Agent Platform** — Renamed the extension to "Google Agent Platform for Copilot Chat" to align with Google Cloud's updated product branding.
- **Model-as-a-Service (MaaS) Support** — Integrated `VertexMaaSProvider` for high-performance open-weight models (`Qwen3-Coder`, `DeepSeek V3.2`, `Kimi K2`). Includes native `reasoning_content` extraction to ensure clean responses from "thinking" models.
- **Private Service Account Auth** — Support for pasting Service Account JSON keys directly into secure VS Code Secret Storage, enabling "Zero-Pollution" authentication without system-wide environment variables.
- **Enhanced Status Bar Visibility** — Added dynamic icons reflecting the active auth method and a detailed tooltip showing the source of the Project ID (Workspace, User, or Auto-detected).
- **Custom Resource Labeling** — Added settings for custom labels at the request level, enabling granular cost attribution in the Google Cloud Console.

### Improved

- **Unified Logger** — Centralized all diagnostic output into a unified `Logger` utility for better troubleshooting and cleaner output channel management.
- **Project ID Resolution** — Enhanced the logic for Project ID enforcement and auto-discovery to ensure consistent billing across multi-root workspaces.

## [0.4.5] — 2026-05-27

### Fixed

- **Gemini 3.5 Thought Signature Leak** — Prevented internal thought signatures from leaking into chat output while preserving clean answer text.

### Added

- **Context Window Heuristic** — Improved token counting to estimate context window usage more accurately, helping prevent requests that exceed model limits.
- **Token Usage Reporting** — Token estimation is now consolidated into a shared utility and reported to VS Code via the `LanguageModelDataPart` API for better usage tracking.

### Improved

- **Reasoning Chain Preservation** — Thought signatures are now properly managed and re-attached to model responses, preserving the model's reasoning quality across chat turns.
- **Parallel Tool Calling** — Tool responses are now merged correctly into a single user turn, ensuring compatibility with Gemini's parallel tool calling protocol and preventing interleaved response issues.

## [0.4.4] — 2026-05-27

### Added

- **CI/CD Strengthening** — Implemented a new Continuous Integration pipeline via GitHub Actions to verify builds and linting on every push and pull request.
- **Build Reliability Guardrails** — Integrated Husky pre-commit hooks and enabled stricter TypeScript compiler options (`noImplicitReturns`, `noUnusedParameters`, etc.) to catch errors before they reach the repository.

### Changed

- **Renamed Label Prefix** — Updated cost attribution labels to `vscode-vertex-ai-user` and `vscode-vertex-ai-project` for better identification and compliance with GCP labeling constraints.

## [0.4.3] — 2026-05-27

### Added

- **Opt-in GCP Resource Labeling** — Added support for propagating user email and project name as labels to Vertex AI requests, enabling granular cost tracking and attribution in the Google Cloud Console. This feature is **disabled by default** to respect user privacy.
- **Dynamic Label Resolution** — Labels are now resolved at the request level, prioritizing the workspace folder of the active text editor to support multi-root setups.

### Changed

- **Dependency Update** — Upgraded `@google/genai` to `v2.6.0` to ensure compatibility with latest API features and improved label logging.

## [0.4.2] — 2026-05-20

### Added

- **Gemini 3.5 Flash Support** — Added support for the `gemini-3.5-flash` model.
- **In-UI Pricing Display** — Added live pricing information directly to the model picker details and tooltips, allowing users to see token costs ($/1M) before selecting a model.

## [0.4.1] — 2026-05-19

### Fixed

- **Discovery Race Condition** — Resolved an issue where sending a chat message immediately after VS Code startup would fail with an "Authentication not set up" error. The dispatcher now gracefully awaits the completion of background model discovery before processing inference requests.

## [0.4.0] — 2026-05-14

### Added

- **VS Code 1.120 Compatibility** — Implemented polymorphic metadata mapping to ensure seamless integration with the new organized Chat Model Picker introduced in VS Code 1.120.
- **Cross-Platform Build Support** — Switched the `clean` script to use `rimraf`, resolving "command not found" errors on Windows environments.
- **Duration-Based Retries** — Transitioned the retry utility from attempt-based limits to a duration-based approach (defaulting to 30 minutes).
- **Retry Notifications** — Added user notifications when failures persist beyond one minute, informing users of the estimated remaining retry time.

### Improved

- **Model Visibility** — Injected internal metadata properties (`isUserSelectable`, explicit `vendor` slugs) to prevent models from being filtered out by the Copilot Chat application layer.
- **UI Responsiveness** — Optimized model discovery to return the local catalog immediately, preventing "empty list" states during background probing.
- **Performance** — Optimized `getUsageInRange` in the Usage Tracker with concurrent file I/O for faster dashboard loading.
- **API Compliance** — Aligned provider registration and model identification logic with the latest `vscode.lm` API requirements.

### Fixed

- **Model Selection Issues** — Resolved a conflict where Vertex models were unselectable in newer VS Code versions due to naming and vendor ID mismatches.

## [0.3.1] — 2026-04-27

### Added

- **Enhanced Retry Logic** — Added support for retrying common network errors (ECONNRESET, ETIMEDOUT, etc.) and specific transient error messages from Google APIs.

### Improved

- **Code Maintainability** — Refactored the internal retry mechanism to reduce cognitive complexity and improve logging transparency.

## [0.3.0] — 2026-04-26

### Added

- **ID Migration** — The extension has been officially renamed and expanded under a new identifier (`jorsm.vertex-ai-models-chat-provider`). The old `jorsm.vertex-anthropic` extension is now deprecated.

## [0.2.6] — 2026-04-23

### Fixed

- **Tool Schema Validation** — Resolved `400 INVALID_ARGUMENT` errors caused by unexpected tool properties. Implemented a Hybrid Discovery Allowlist that fetches Google Vertex's supported JSON Schema properties on the fly.
- **Required Fields Fix** — Fixed an issue where the sanitizer was incorrectly stripping out tool parameter arguments within the `properties` map, causing requirement validation mismatch on Google's end.

## [0.2.5] — 2026-04-21

### Added

- **Demo Visuals** — Added a demonstration GIF to the README to better illustrate the setup and authentication workflow.

## [0.2.4] — 2026-04-20

### Added

- **Interactive Authentication Flow** — Added a "Login with gcloud" button to error notifications when credentials expire, making it easier to re-authenticate.
- **Smart Terminal Monitoring** — Uses the VS Code Shell Integration API to watch the authentication terminal in real-time, automatically refreshing models the moment login is successful.
- **New Model Support** — Added support for **Claude Opus 4.7** (released April 16, 2026).
- **Loud Auth Failures** — Improved state management to clear stale models and prevent Copilot from silently falling back to other models when authentication fails.

### Fixed

- **Build Stabilization** — Resolved TypeScript compilation errors in the Google provider related to stream type inference.
- **Auth Error Clarity** — Improved detection of expired Google Cloud credentials across all provider paths.

## [0.2.3] — 2026-04-16

### Added

- **Automatic Retry with Exponential Backoff** — Implemented automatic retries for transient errors like `429 Too Many Requests` and `503 Service Unavailable` to improve reliability during high usage.
- **Detailed Retry Logging** — Added structured logging of retry attempts and backoff delays in the output channel for better transparency.

## [0.2.2] — 2026-04-15

### Added

- **Windows Compatibility** — Verified extension functionality on Windows VM.

### Changed

- **Tool Schema Sanitization** — Improved recursive removal of unsupported keys (like `enumDescriptions` and `examples`) from tool definitions to ensure compatibility with the Vertex AI Gemini API.

## [0.2.1] — 2026-04-15

### Fixed

- **400 Bad Request Fix** — Resolved an issue where Gemini API would reject tools containing unsupported JSON schema fields (like `enumDescriptions`, `examples`, or `markdownDescription`).

### Added

- **Debug Command** — Added `Vertex AI: Dump Installed Tools Schema` command to inspect schemas of all installed tools in the workspace for easier troubleshooting.

### Changed

- **Schema Validation** — Implemented a strict allowlist for tool input schemas to ensure compatibility with Gemini's OpenAPI-based validation.

## [0.2.0] — 2026-04-15

### Changed

- **Extension Renamed** — "Vertex Anthropic" has been renamed to "Vertex AI Models Chat Provider" to better reflect the deep integration with Google Gemini and its multi-provider support.
- **Settings Migration** — The setting keys have changed from `vertexAnthropic.*` to `vertexAiChat.*`. Existing configuration values will automatically migrate on the first launch.
- **Improved UI** — The model picker now uses the native `detail` field to show "Vertex AI" instead of prefixing model names, matching the VS Code native look.
- **Refined Output Channels** — Differentiated output channel names (Dispatcher, Google Provider, Anthropic Provider, etc.) to improve troubleshooting.
- **Enhanced Documentation** — Complete README rewrite focusing on professional usage and the benefits of Project-based authentication.

## [0.1.3] — 2026-03-29

### Added

- **Extension Bundling** — Integrated `esbuild` to bundle the extension into a single file, significantly reducing the package size.
- **Improved Launch Configurations** — Added "Run Extension (Bundled)" launch target for easier testing of the production-ready bundle.

### Changed

- **Optimized Output** — Reduced the extension's installation size from ~22MB to ~2MB by excluding unnecessary `node_modules` and source files from the final package.
- **Developer Workflow** — Added `bundle`, `bundle-dev`, and `watch-bundle` scripts for faster and more reliable development.

## [0.1.2] — 2026-03-29

### Added

- **New Documentation** — Added comprehensive documentation for extension features and model providers.

### Changed

- **User Interface** — Refactored output channel behavior to avoid forced focus during active generations.
- **Documentation Update** — Enhanced details on multi-vendor architecture and Gemini integration.

## [0.1.1] — 2026-03-27

### Added

- **Gemini 3 Thinking Support** — Support for `gemini-2.0-flash-thinking-exp-01-21` with high thinking depth.
- **Thought Block Rendering** — Native support for thought signatures, allowing the model to "think" before generating an answer.
- **Parallel Tool Calling** — Support for concurrent tool execution in Gemini-based models.

## [0.1.0] — 2026-03-26

### Added

- **Multi-Vendor Dispatcher** — New `VertexChatModelDispatcher` architecture allowing the extension to support both Anthropic and Google native models.
- **Google GenAI Provider** — Integrated `VertexGoogleProvider` for native Gemini model support.
- **AI-Powered Commit Messages** — Automated commit message generation from staged git changes via `Vertex AI Models Chat Provider: Generate Commit Message`.
- **In-Input Generation Status** — Visual progress indicator in the VS Code chat input box during active generations.
- **Dashboard Billing Link** — Added a direct button to the Google Cloud Console billing dashboard for easier cost management.
- **Dynamic Log Filtering** — The dashboard now automatically detects the earliest available log date for usage metrics.

### Changed

- **Model Registry Refactor** — Switched from remote JSON fetching to a more robust internal provider registry.
- **Updated Pricing Catalog** — Refreshed `models.json` with the latest token pricing and context window limits for all Gemini and Claude models.
- **Enhanced Provider Logging** — More detailed message mapping and diagnostic output for multi-vendor requests.

## [0.0.4] — 2026-03-22

### Added

- **Interactive Webview Dashboard** — Native VS Code Webview dashboard tracking daily costs, cached tokens, and payload diagnostics via Apache ECharts.
- **API Payload Character Tracking** — Automatically computes literal byte sizing across User Text, System rules, Base64 Images, and Tool JSON calls.
- **Intelligent Prompt Caching** — Automatically injects `ephemeral` caching on systemic boundaries reducing token costs for repeating conversational setups.
- **Native Status Bar Item** — A persistent status bar icon displaying global live inference costs.
- **Local Persistence layer** — Native filesystem `YYYYMMDD.json` batching engine safely persisting AI costs mapped tightly to Local Timezones.
- **Webview Model Selector** — ECharts natively filters usage metrics via dropdown mapping to invoked Model histories.

## [0.0.3] — 2026-03-22

### Added

- **Extension Icon** — Added official Vertex AI Models Chat Provider branding image to extension via `images/` folder.

## [0.0.2] — 2026-03-21

### Added

- **Dynamic model discovery** — models are no longer hardcoded. On activation the extension pings each candidate model with a minimal `max_tokens: 1` request and registers only the ones that respond.
- **Auto region detection** — tries the `global` endpoint first, then falls back through `us-east5`, `europe-west1`, `asia-southeast1` until a working region is found. The `vertexAiChat.region` setting has been removed.
- **Remote model catalog** — the extension fetched a JSON model catalog from a remote URL. (Note: This has been replaced by a more robust internal provider registry).
- **Image / vision support** — `LanguageModelDataPart` (images pasted into chat) are now converted to Anthropic base64 image content blocks and sent to Claude for vision analysis.
- **System message extraction** — VS Code system-role messages are properly extracted and passed as the Anthropic `system` parameter instead of being silently dropped.
- **`onDidChangeLanguageModelChatInformation` event** — notifies VS Code when the available model list changes so the model picker updates dynamically.
- **Refresh Models command** — `Vertex AI Models Chat Provider: Refresh Models` (Ctrl+Shift+P) re-runs discovery on demand.
- **Config change listeners** — re-runs discovery automatically when `vertexAiChat.projectId` settings change.
- **Comprehensive diagnostics** — "Vertex AI Models Chat Provider" output channel with detailed logging:
    - Remote catalog fetch timing and diff against bundled catalog (new/removed models)
    - Per-region ping results for every candidate model
    - Full message dump before inference: role, part type, content preview (tail-truncated), tool call details
    - Mapped messages summary showing what is actually sent to the API
    - Token usage from stream events (input, output, cache read/create)
    - Stream lifecycle (creation, chunk count, cancellation, errors)
- **Heuristic token counting** — instant `Math.ceil(length / 4)` estimate, replacing the previous API-based approach that caused VS Code to hang.
- **Multi-model catalog** — bundled `models.json` with 3 candidate Claude models (Opus 4.6, Sonnet 4.6, Haiku 4.5).

### Changed

- **Removed `vertexAiChat.region` setting** — region is now fully auto-detected.
- **Provider vendor** changed from `"Anthropic"` to `"Google Cloud Vertex AI"`.
- **Model names** in the picker now prefixed with `Vertex` (e.g. "Vertex Claude Opus 4.6").

### Fixed

- Models not appearing in the VS Code model picker (missing `onDidChangeLanguageModelChatInformation` event).
- Inference hanging on first use (serial token-counting API calls were blocking the extension host).
- System messages being silently dropped instead of passed to Claude.
- Wrong region (`us-central1`) — Claude models are available on `us-east5`, `europe-west1`, `asia-southeast1`, and the `global` endpoint.
- Unknown part types in messages silently ignored — now logged with property details for debugging.

## [0.0.1] — 2026-03-19

### Added

- Initial release.
- Basic `LanguageModelChatProvider` implementation for a single hardcoded Claude model.
- Streaming responses via `@anthropic-ai/vertex-sdk`.
- Tool calling support (tool definitions, streamed tool-use responses).
- Authentication via Google Cloud Application Default Credentials (ADC).
- `vertexAiChat.projectId` and `vertexAiChat.region` settings.
