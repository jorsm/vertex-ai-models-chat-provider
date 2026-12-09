import { setMaxListeners } from "events";
import * as path from "path";
import * as vscode from "vscode";
import { AuthManager } from "./auth/AuthManager";
import { getProxyAuthenticationTimeoutMs } from "./auth/AuthCredentials";
import { ProxyGateway, GatewayError } from "./ProxyGateway";
import { ModelCatalogResolver } from "./ModelCatalogResolver";
import { VertexAnthropicProvider } from "./providers/VertexAnthropicProvider";
import { VertexGoogleProvider } from "./providers/VertexGoogleProvider";
import { VertexGrokProvider } from "./providers/VertexGrokProvider";
import { ChatInferenceResult, ModelRefusalError, ModelSpec, VertexModelProvider } from "./providers/VertexModelProvider";
import { UsageTrackerService } from "./UsageTrackerService";
import { Logger } from "./utils/Logger";
import { DISCOVERY_PROBE_TIMEOUT_MS, getDiscoveryStartDelayMs, probeWithRetries, resolveDiscoveryTimeoutMs, runDiscoveryQueue } from "./utils/discovery";
import { estimateTokens } from "./utils/tokens";
import { EffortCatalog, type EffortPreferenceSnapshot, resolveCatalogModel, resolveEffort } from "./effort/Effort";
import { captureEffortPreferences } from "./effort/EffortConfiguration";
import { cancellableRequest, requestCancellation } from "./utils/cancellation";

// ─── Types ──────────────────────────────────────────────────────────────────

/** Raised before any network or credential access when `vertexAiChat.projectId` is unset. */
export class MissingProjectIdError extends Error {
    constructor(public readonly viaProxy: boolean) {
        super(viaProxy ? "'vertexAiChat.projectId' is required, also when a proxy is configured. The proxy was not contacted." : "'vertexAiChat.projectId' is required to call Vertex AI.");
        this.name = "MissingProjectIdError";
    }
}

export interface DiscoveryResult {
    region: string | undefined;
    availableModels: ModelSpec[];
}

// ─── Dispatcher ─────────────────────────────────────────────────────────────

export class VertexChatModelDispatcher implements vscode.LanguageModelChatProvider {
    private projectId: string;
    private gateway: ProxyGateway | undefined;
    private directDiscoveryController: AbortController | undefined;
    private authSubscription?: vscode.Disposable;
    private connectionRevision = 0;
    private inferenceController = new AbortController();
    private catalogRevision = 0;
    public getConnectionRevision(): number {
        return this.connectionRevision;
    }
    private catalogIndex?: EffortCatalog;
    private indexedModels?: ModelSpec[];
    private currentEffortCatalog(): EffortCatalog {
        if (!this.catalogIndex || this.indexedModels !== this.availableModels) {
            this.catalogIndex = new EffortCatalog(this.availableModels);
            this.indexedModels = this.availableModels;
        }
        return this.catalogIndex;
    }
    public getEffortModelSnapshot() {
        return { models: this.currentEffortCatalog().models, connectionRevision: this.connectionRevision, catalogRevision: this.catalogRevision };
    }
    public async ensureInitialDiscovery(token: vscode.CancellationToken): Promise<void> {
        if (!this.discoveryDone && !this._discoveryPromise) {
            // eslint-disable-next-line no-restricted-syntax -- waitForDiscovery below rethrows the failure; a cancelled caller no longer needs it.
            void this.discoverModelsAndRegion().catch(() => {});
        }
        await this.waitForDiscovery(token);
        if (token.isCancellationRequested) {
            throw new vscode.CancellationError();
        }
    }
    public refreshModelInformation(): void {
        this._onDidChange.fire();
    }
    public dispose(): void {
        this.resetConnection();
        this.authSubscription?.dispose();
        this._onDidChange.dispose();
    }
    private region: string | undefined;
    private availableModels: ModelSpec[] = [];
    private readonly activeProviders: Map<string, VertexModelProvider> = new Map();
    private discoveryDone = false;
    private readonly usageTracker: UsageTrackerService;
    private readonly authManager: AuthManager;
    private readonly catalogResolver: ModelCatalogResolver;
    private _discoveryPromise: Promise<DiscoveryResult> | null = null;
    private readonly discoveryStartDelayMs = getDiscoveryStartDelayMs;
    private _labelsPromise: Promise<void> | null = null;
    private labelUpdateRevision = 0;
    private cachedUserEmail: string | undefined;
    private static readonly LABEL_WARNING_COOLDOWN_MS = 30_000;
    private readonly missingLabelWarningTimestamps = new Map<"user" | "project", number>();
    private readonly logger = new Logger("VertexChatModelDispatcher");

    /** Fires when the available model list changes — VS Code re-queries provideLanguageModelChatInformation. */
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChangeLanguageModelChatInformation = this._onDidChange.event;

    constructor(projectId: string, usageTracker: UsageTrackerService, authManager: AuthManager, catalogResolver: ModelCatalogResolver) {
        this.projectId = projectId;
        this.usageTracker = usageTracker;
        this.authManager = authManager;
        this.catalogResolver = catalogResolver;
        this.catalogResolver.setProxyCatalog(this.getProxyUrl() ? { candidateModels: [], regionPriority: [] } : undefined);
        this.registerProviders();
        this._labelsPromise = this.updateLabels();

        // Re-resolve identity and update labels when authentication changes
        this.authSubscription = this.authManager.onAuthUpdated(() => {
            this.resetConnection();
            this.updateLabels().catch((err) => this.logger.log(`⚠️ Failed to update labels on auth change: ${err}`));
        });
    }

    private registerProviders() {
        // Currently hardcoded, could be dynamic in the future
        const anthropicProvider = new VertexAnthropicProvider();
        this.logger.log(`Registered plugin for vendor: ${anthropicProvider.vendor}`);
        this.activeProviders.set(anthropicProvider.vendor, anthropicProvider);

        const googleProvider = new VertexGoogleProvider();
        this.logger.log(`Registered plugin for vendor: ${googleProvider.vendor}`);
        this.activeProviders.set(googleProvider.vendor, googleProvider);

        const grokProvider = new VertexGrokProvider();
        grokProvider.setCatalogResolver(this.catalogResolver);
        this.logger.log(`Registered plugin for vendor: ${grokProvider.vendor}`);
        this.activeProviders.set(grokProvider.vendor, grokProvider);
    }

    public updateLabels(): Promise<void> {
        const revision = ++this.labelUpdateRevision;
        this._labelsPromise = this._updateLabelsImpl(revision);
        return this._labelsPromise;
    }

    private async _updateLabelsImpl(labelRevision: number): Promise<void> {
        const connectionRevision = this.connectionRevision;
        const config = vscode.workspace.getConfiguration("vertexAiChat");
        const enableUser = config.get<boolean>("enableUserLabel");

        let resolvedIdentity: string | undefined;
        if (enableUser) {
            try {
                resolvedIdentity = await this.authManager.getIdentity();
            } catch {
                this.logger.log("Identity is not available yet; enabled user labels will be resolved before inference.");
            }
        }
        if (connectionRevision !== this.connectionRevision || labelRevision !== this.labelUpdateRevision) {
            return;
        }
        this.cachedUserEmail = resolvedIdentity;

        // Still push the user label to providers as a baseline
        const labels: Record<string, string> = {};
        if (this.cachedUserEmail) {
            labels["vscode-vertex-ai-user"] = this.sanitizeLabelValue(this.cachedUserEmail);
        }

        this.logger.log(`Updating base labels for providers: ${JSON.stringify(labels)}`);
        for (const provider of this.activeProviders.values()) {
            provider.setLabels(labels);
        }
    }

    private sanitizeLabelValue(value: string): string {
        // GCP labels: lowercase letters, numbers, hyphens, underscores. Max 63 chars.
        // Must start with a lowercase letter or international character (we stick to a-z).
        let sanitized = value.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
        // Ensure it starts with a letter (if it doesn't, prepend 'v_')
        if (sanitized.length > 0 && !/^[a-z]/.test(sanitized)) {
            sanitized = "v_" + sanitized;
        }
        return sanitized.substring(0, 63);
    }

    private getValidLabelValue(value: string | undefined): string | undefined {
        const trimmed = value?.trim();
        if (!trimmed) {
            return undefined;
        }

        const sanitized = this.sanitizeLabelValue(trimmed);
        return sanitized || undefined;
    }

    public resetMissingLabelWarnings(): void {
        this.missingLabelWarningTimestamps.clear();
    }

    public logEnvironmentSummary(reason: string): void {
        const config = vscode.workspace.getConfiguration("vertexAiChat");
        const enableUser = Boolean(config.get<boolean>("enableUserLabel"));
        const enableProject = Boolean(config.get<boolean>("enableProjectLabel"));
        const enableUserScope = this.describeBooleanSettingScope(config.inspect<boolean>("enableUserLabel"), enableUser);
        const enableProjectScope = this.describeBooleanSettingScope(config.inspect<boolean>("enableProjectLabel"), enableProject);
        const wsFile = vscode.workspace.workspaceFile ? path.posix.basename(vscode.workspace.workspaceFile.path) : "none";
        const folders = vscode.workspace.workspaceFolders;
        const folderSummary = folders?.length ? `${folders.length} [${folders.map((f) => f.name).join(", ")}]` : "0 (none)";
        const proxyUrl = this.getProxyUrl();
        const transport = proxyUrl ? `proxy (${proxyUrl})` : "direct";
        this.logger.log(`🧭 Workspace context (${reason}): workspaceFile=${wsFile}, workspaceName=${vscode.workspace.name ?? "none"}, workspaceFolders=${folderSummary}`);
        this.logger.log(`🏷️  Label config (${reason}): enableUserLabel=${enableUserScope}; enableProjectLabel=${enableProjectScope}; transport=${transport}; projectId=${this.projectId.trim() || "(unset)"}`);
    }

    private describeBooleanSettingScope(
        inspection:
            | {
                  defaultValue?: boolean;
                  globalValue?: boolean;
                  workspaceValue?: boolean;
                  workspaceFolderValue?: boolean;
              }
            | undefined,
        effective: boolean,
    ): string {
        if (!inspection) {
            return `${effective} (scope=unavailable)`;
        }
        const overrides: string[] = [];
        if (inspection.workspaceFolderValue !== undefined) {
            overrides.push(`workspaceFolder=${inspection.workspaceFolderValue}`);
        }
        if (inspection.workspaceValue !== undefined) {
            overrides.push(`workspace=${inspection.workspaceValue}`);
        }
        if (inspection.globalValue !== undefined) {
            overrides.push(`global=${inspection.globalValue}`);
        }
        if (overrides.length === 0) {
            return `${effective} (default)`;
        }
        const activeSource = inspection.workspaceFolderValue !== undefined ? "workspaceFolder" : inspection.workspaceValue !== undefined ? "workspace" : "global";
        const extra = overrides.length > 1 ? `; ${overrides.join(", ")}` : "";
        return `${effective} (source=${activeSource}${extra})`;
    }

    private describeResourceContext(resource: vscode.Uri | undefined): string {
        if (!resource) {
            return "none (no active text editor)";
        }
        const folder = vscode.workspace.getWorkspaceFolder(resource);
        return folder ? `${resource.scheme ?? "uri"} (matched workspace folder '${folder.name}')` : `${resource.scheme ?? "uri"} (outside workspace folders)`;
    }

    private showBlockingNotification(label: "user" | "project", message: string): void {
        const now = Date.now();
        const lastShown = this.missingLabelWarningTimestamps.get(label);
        if (lastShown !== undefined && now - lastShown < VertexChatModelDispatcher.LABEL_WARNING_COOLDOWN_MS) {
            return;
        }
        this.missingLabelWarningTimestamps.set(label, now);
        void Promise.resolve(vscode.window.showErrorMessage(`Google Agent Platform: ${message}`, "Show Output")).then(
            (selection) => {
                if (selection === "Show Output") {
                    Logger.show(true);
                }
            },
            (err) => {
                this.logger.log(`⚠️ Failed to display blocking notification: ${err}`);
            },
        );
    }

    private failMissingLabelValue(label: "user" | "project", lookupFailed = false, diagnosticDetails?: string[]): never {
        const setting = label === "user" ? "vertexAiChat.userLabelValue" : "vertexAiChat.projectLabelValue";
        const reason = lookupFailed ? "automatic value lookup failed" : "no valid value is available";
        const message = `Local configuration error: 'vscode-vertex-ai-${label}' is enabled but ${reason}. No request was sent. Set '${setting}' or fix the automatic value.`;
        const proxyUrl = this.getProxyUrl();
        const target = proxyUrl ? `proxy (${proxyUrl})` : "Vertex AI";
        this.logger.log(`⛔ BLOCKING REQUEST (${target} was not contacted): ${message}`);
        if (diagnosticDetails) {
            for (const line of diagnosticDetails) {
                this.logger.log(`  ${line}`);
            }
        }
        this.showBlockingNotification(label, message);
        throw vscode.LanguageModelError.Blocked(message);
    }

    private clearMissingLabelWarning(label: "user" | "project"): void {
        this.missingLabelWarningTimestamps.delete(label);
    }

    // ── Discovery ───────────────────────────────────────────────────────────

    /** Only user/machine configuration may select an authenticated destination. */
    public getProxyUrl(): string {
        const setting = vscode.workspace.getConfiguration("vertexAiChat").inspect<string>("proxyUrl");
        return setting?.globalValue?.trim() || setting?.defaultValue?.trim() || "";
    }

    public resetConnection(): void {
        this.connectionRevision++;
        this.inferenceController.abort();
        this.inferenceController = new AbortController();
        this.gateway?.dispose();
        this.gateway = undefined;
        this.directDiscoveryController?.abort();
        this.directDiscoveryController = undefined;
        this.authManager.clearProxyToken();
        this._discoveryPromise = null;
        this.catalogResolver.invalidateCache();
        this.catalogResolver.setProxyCatalog(this.getProxyUrl() ? { candidateModels: [], regionPriority: [] } : undefined);
        this.clearModels("reset");
        this.discoveryDone = false;
    }

    discoverModelsAndRegion(): Promise<DiscoveryResult> {
        if (!this._discoveryPromise) {
            const promise = this._discoverModelsAndRegionImpl(this.connectionRevision);
            this._discoveryPromise = promise;
            void promise
                .finally(() => {
                    if (this._discoveryPromise === promise) {
                        this._discoveryPromise = null;
                    }
                })
                // eslint-disable-next-line no-restricted-syntax -- this chain only clears the in-flight promise; callers get the rejection from the returned promise.
                .catch(() => {});
        }
        return this._discoveryPromise;
    }

    private async _discoverModelsAndRegionImpl(revision: number): Promise<DiscoveryResult> {
        const startedAt = Date.now();
        const probeTimeoutMs = resolveDiscoveryTimeoutMs(vscode.workspace.getConfiguration("vertexAiChat").get<number>("modelDiscoveryTimeoutSeconds", DISCOVERY_PROBE_TIMEOUT_MS / 1000));

        const proxyUrl = this.getProxyUrl();
        if (revision !== this.connectionRevision) {
            throw new Error("Configuration changed during discovery.");
        }
        /*
         * The project ID is mandatory in every mode: it is the billing/quota project for
         * direct Vertex calls and is forwarded as-is to the proxy when proxyUrl is set.
         */
        const effectiveProjectId = this.projectId.trim();
        if (!effectiveProjectId) {
            this.logger.log(`❌ No Project ID configured (vertexAiChat.projectId). Discovery aborted${proxyUrl ? " before contacting the proxy" : ""}.`);
            this.clearModels();
            throw new MissingProjectIdError(Boolean(proxyUrl));
        }
        if (proxyUrl) {
            this.gateway?.dispose();
            const gateway = new ProxyGateway(proxyUrl, () => this.authManager.getProxyIdToken());
            this.gateway = gateway;
            this.availableModels = [];
            this.discoveryDone = false;
            this._onDidChange.fire();
            const authenticationTimeoutMs = getProxyAuthenticationTimeoutMs();
            this.logger.log(`🔍 Starting proxy model discovery for project "${effectiveProjectId}" via "${gateway.url}" (authentication timeout ${authenticationTimeoutMs}ms, HTTP timeout ${probeTimeoutMs}ms)…`);
            try {
                const catalog = await gateway.discover({ authenticationTimeoutMs, requestTimeoutMs: probeTimeoutMs }, gateway.signal);
                if (revision !== this.connectionRevision || gateway.signal.aborted) {
                    throw new GatewayError("Proxy configuration changed. Refresh Models before continuing.");
                }
                const region = catalog.regionPriority[0];
                if (region) {
                    for (const provider of this.activeProviders.values()) {
                        provider.initialize(effectiveProjectId, region, undefined, gateway);
                    }
                }
                this.region = region;
                this.availableModels = catalog.candidateModels;
                this.catalogRevision++;
                this.currentEffortCatalog();
                this.catalogResolver.setProxyCatalog(catalog);
                this.discoveryDone = true;
                this._onDidChange.fire();
                const elapsedMs = Date.now() - startedAt;
                if (catalog.candidateModels.length > 0) {
                    this.logger.log(`✅ Proxy model discovery completed in ${elapsedMs}ms — region "${region}", ${catalog.candidateModels.length} model(s) found: ${catalog.candidateModels.map((m: ModelSpec) => m.id).join(", ")}`);
                } else {
                    this.logger.log(`⚠️ Proxy model discovery completed in ${elapsedMs}ms — 0 models returned by server.`);
                }
                return { region, availableModels: catalog.candidateModels };
            } catch (error: any) {
                const elapsedMs = Date.now() - startedAt;
                this.logger.log(`❌ Proxy model discovery failed after ${elapsedMs}ms: ${error?.message || error}`);
                if (revision === this.connectionRevision) {
                    this.clearModels();
                    this.clearRejectedProxyToken(error);
                }
                throw error;
            }
        }

        const catalog = await this.catalogResolver.getEffectiveCatalog();
        if (revision !== this.connectionRevision) {
            throw new Error("Configuration changed during discovery.");
        }
        const candidates = catalog.candidateModels;
        const regions = catalog.regionPriority;
        const authOptions = await this.authManager.getResolvedAuthOptions();
        if (revision !== this.connectionRevision) {
            throw new Error("Configuration changed during discovery.");
        }
        /*
         * Resolve project ID: Strictly use the workspace setting.
         *
         * DESIGN CHOICE: We do NOT fall back to the project ID found in service account credentials.
         * The setting 'vertexAiChat.projectId' is the absolute source of truth for billing.
         * If the credentials provided (Service Account or ADC) do not match or have access
         * to this specific project, the extension is designed to fail loudly.
         */

        /*
         * Validation: If using a Service Account, warn if its home project doesn't match our setting.
         *
         * NOTE: This is a warning, not an error, because cross-project IAM is a valid GCP pattern
         * (e.g., a Service Account created in Project A having 'Vertex AI User' role in Project B).
         */
        if (authOptions?.projectId && authOptions.projectId !== effectiveProjectId) {
            const msg = `Configuration Note: Settings specify project '${effectiveProjectId}', but Service Account belongs to '${authOptions.projectId}'. Proceeding assuming cross-project IAM permissions.`;
            this.logger.log(`⚠️ ${msg}`);
            void vscode.window.showWarningMessage(`Vertex AI: ${msg}`);
            // We do NOT return or abort here, allowing the provider.pingModel to perform the actual access check.
        }

        this.logger.log(`🔍 Starting direct model discovery for project "${effectiveProjectId}" across region(s) [${regions.join(", ")}] (${candidates.length} candidate model(s), probe timeout ${probeTimeoutMs}ms)…`);

        // Probe each distinct vendor/backend pair once, resolving old effort aliases first.
        const targets = new Map<string, { provider: VertexModelProvider; modelId: string; models: ModelSpec[] }>();
        for (const model of candidates) {
            const provider = this.activeProviders.get(model.vendor);
            if (!provider) {
                this.logger.log(`  ⚠️  No provider registered for vendor "${model.vendor}", skipping ${model.id}`);
                continue;
            }
            const modelId = resolveCatalogModel(model).spec.version;
            const key = JSON.stringify([
                model.vendor,
                modelId,
            ]);
            const target = targets.get(key);
            if (target) {
                target.models.push(model);
            } else {
                targets.set(key, { provider, modelId, models: [model] });
            }
        }
        const probeTargets = [...targets.values()];

        for (const region of regions) {
            if (revision !== this.connectionRevision) {
                throw new Error("Configuration changed during discovery.");
            }
            this.logger.log(`  Probing region "${region}" (${probeTargets.length} unique model endpoints for ${candidates.length} catalog entries)…`);

            // Initialize each active provider once for this region
            for (const provider of this.activeProviders.values()) {
                provider.initialize(effectiveProjectId, region, authOptions);
            }

            // Probe each endpoint once and share its result with all catalog variants.
            const regionController = new AbortController();
            this.directDiscoveryController = regionController;
            setMaxListeners(probeTargets.length + 1, regionController.signal);
            const probeTarget = async ({ provider, modelId, models }: (typeof probeTargets)[number]) => {
                try {
                    const ok = await probeWithRetries(
                        (options) => {
                            regionController.signal.throwIfAborted();
                            return provider.pingModel(modelId, options);
                        },
                        regionController.signal,
                        (reachable) => this.logger.log(`  ⏱️ Ping timed out for ${modelId} in ${region} after ${probeTimeoutMs}ms; ${reachable ? "keeping" : "skipping"} ${models.length} catalog entries.`),
                        probeTimeoutMs,
                        (message) => this.logger.log(`  ${modelId} in ${region}: ${message}`),
                    );
                    if (ok) {
                        this.logger.log(`  ✓ ${modelId} reachable in "${region}" (${models.map((m) => m.id).join(", ")})`);
                        return models;
                    }
                    this.logger.log(`  ✗ ${modelId} unavailable in "${region}"`);
                } catch (e: any) {
                    // If we hit an authentication error, we should bubble it up immediately
                    if (e.name === "VertexAuthenticationError") {
                        this.logger.log(`❌ Authentication error during discovery for ${modelId}: ${e.message}`);
                        throw e;
                    }
                    this.logger.log(`  ⚠️ Ping failed for ${modelId} in ${region}: ${e.message || e}`);
                }
                return [];
            };

            let results: ModelSpec[][];
            try {
                results = await runDiscoveryQueue(probeTargets, probeTarget, regionController.signal, this.discoveryStartDelayMs);
            } finally {
                // Also stop sibling probes when an authentication failure aborts discovery.
                regionController.abort();
                if (this.directDiscoveryController === regionController) {
                    this.directDiscoveryController = undefined;
                }
            }

            if (revision !== this.connectionRevision) {
                throw new Error("Configuration changed during discovery.");
            }
            const reachableModels = new Set(results.flat());
            const available = candidates.filter((model) => reachableModels.has(model));

            if (available.length > 0) {
                const elapsedMs = Date.now() - startedAt;
                this.logger.log(`✅ Direct model discovery completed in ${elapsedMs}ms — region "${region}", ${available.length} model(s) available: ${available.map((m: ModelSpec) => m.id).join(", ")}`);

                this.region = region;
                this.availableModels = available;
                this.catalogRevision++;
                this.currentEffortCatalog();
                this.discoveryDone = true;
                this._onDidChange.fire();

                return { region, availableModels: available };
            }

            this.logger.log(`  ⚠️  No models responded in "${region}", trying next…`);
        }

        const elapsedMs = Date.now() - startedAt;
        this.logger.log(`❌ Direct model discovery completed in ${elapsedMs}ms — no models available in any region.`);
        this.region = undefined;
        this.availableModels = [];
        this.catalogRevision++;
        this.discoveryDone = true;
        this._onDidChange.fire();

        return { region: undefined, availableModels: [] };
    }

    // ── Re-discovery (project changed) ────────────────────────────────────

    setProjectId(projectId: string): void {
        this.projectId = projectId;
        this.resetConnection();
    }

    /**
     * Clears all available models and notifies VS Code of the change.
     * Useful when authentication fails or when resetting connection state before re-discovery.
     */
    public clearModels(reason: "error" | "reset" = "error"): void {
        const alreadyCleared = this.discoveryDone && this.region === undefined && this.availableModels.length === 0;
        this.region = undefined;
        this.availableModels = [];
        this.catalogRevision++;
        if (this.getProxyUrl()) {
            this.catalogResolver.setProxyCatalog({ candidateModels: [], regionPriority: [] });
        }
        this.discoveryDone = true;
        this._onDidChange.fire();
        if (reason === "error" && !alreadyCleared) {
            this.logger.log("🚫 Available models cleared due to error.");
        }
    }

    // ── Chat provider interface ───────────────────────────────────────────

    async provideLanguageModelChatInformation(_options: vscode.PrepareLanguageModelChatModelOptions, _token: vscode.CancellationToken): Promise<vscode.LanguageModelChatInformation[]> {
        return this.mapModels();
    }

    private mapModels(): vscode.LanguageModelChatInformation[] {
        // Check if we are running in VS Code 1.120 or higher
        const [
            major = "0",
            minor = "0",
        ] = vscode.version.split(".");
        const isV120OrHigher = Number.parseInt(major) > 1 || (Number.parseInt(major) === 1 && Number.parseInt(minor) >= 120);

        const catalog = this.currentEffortCatalog();
        let preferences: EffortPreferenceSnapshot | undefined;
        let configurationError: unknown;
        try {
            preferences = captureEffortPreferences();
        } catch (error) {
            configurationError = error;
        }
        return catalog.models.map((m) => {
            const pricing = this.formatPricingDisplay(m.pricing);
            let effortDetail = "";
            try {
                if (configurationError) {
                    throw configurationError;
                }
                const resolved = resolveEffort(catalog, m.id, preferences);
                if (resolved.effort) {
                    effortDetail = ` · Effort: ${resolved.effort.value} · ${resolved.effort.source}`;
                }
            } catch (error) {
                effortDetail = ` · Invalid effort: ${error instanceof Error ? error.message : String(error)}`;
            }
            const info: any = {
                id: m.id,
                name: m.displayName,
                detail: `Vertex AI (${this.region}) • ${pricing.detail}${effortDetail}`,
                tooltip: `Google Cloud Vertex AI · ${this.region}${effortDetail}\n\n${pricing.tooltip}`,
                family: m.family,
                version: m.version,
                maxInputTokens: m.maxInputTokens,
                maxOutputTokens: m.maxOutputTokens,
                capabilities: {
                    imageInput: m.capabilities.imageInput,
                    toolCalling: m.capabilities.toolCalling,
                },
            };

            if (isV120OrHigher) {
                // Internal/Proposed properties to ensure visibility in Copilot Chat picker (VS Code 1.120+)
                info.vendor = "google-vertex";
                info.isUserSelectable = true;
            }

            return info as vscode.LanguageModelChatInformation;
        });
    }

    private formatPricingDisplay(pricing: ModelSpec["pricing"]): { detail: string; tooltip: string } {
        const basic = `$${pricing.input} in · $${pricing.output} out /1M`;
        if (!pricing.longContext) {
            return {
                detail: basic,
                tooltip: `**Pricing per 1M tokens**\n\n${this.formatRateCard(pricing)}`,
            };
        }

        const threshold = `${pricing.longContext.inputThresholdTokens / 1_000}K`;
        return {
            detail: `≤${threshold}: ${basic}*`,
            tooltip: [
                "**Pricing per 1M tokens**",
                "",
                `**Up to ${threshold} input context**  `,
                this.formatRateCard(pricing),
                "",
                `**Over ${threshold} input context**  `,
                this.formatRateCard(pricing.longContext),
                "",
                `Above ${threshold}, long-context rates apply to every token in the request.`,
            ].join("\n"),
        };
    }

    private formatRateCard(rates: Pick<ModelSpec["pricing"], "input" | "output" | "cache_read" | "cache_create">): string {
        const parts = [
            `Input: **$${rates.input}**`,
            `Output: **$${rates.output}**`,
        ];
        if (rates.cache_read !== undefined) {
            parts.push(`Cache hit: **$${rates.cache_read}**`);
        }
        if (rates.cache_create !== undefined && rates.cache_create > 0) {
            parts.push(`Cache write: **$${rates.cache_create}**`);
        }
        return parts.join(" · ");
    }

    async provideTokenCount(modelChatInfo: vscode.LanguageModelChatInformation, text: string | vscode.LanguageModelChatRequestMessage, token: vscode.CancellationToken): Promise<number> {
        const spec = this.currentEffortCatalog().get(modelChatInfo.id);
        const provider = this.activeProviders.get(spec?.vendor || "");

        if (provider?.provideTokenCount) {
            return provider.provideTokenCount(text, token);
        }

        return estimateTokens(text);
    }

    // ── Chat response (inference) ─────────────────────────────────────────

    private async waitForDiscovery(token: vscode.CancellationToken): Promise<void> {
        if (token.isCancellationRequested) {
            throw new vscode.CancellationError();
        }
        const discovery = this._discoveryPromise;
        if (!discovery) {
            return;
        }
        this.logger.log(`  ⏳ Waiting for model discovery to complete before inference...`);
        let subscription: vscode.Disposable | undefined;
        try {
            await new Promise<void>((resolve, reject) => {
                const cancel = () => reject(new vscode.CancellationError());
                subscription = token.onCancellationRequested(cancel);
                if (token.isCancellationRequested) {
                    cancel();
                }
                discovery.then(() => resolve(), reject);
            });
        } finally {
            subscription?.dispose();
        }
    }

    async provideLanguageModelChatResponse(
        model: vscode.LanguageModelChatInformation,
        messages: readonly vscode.LanguageModelChatRequestMessage[],
        options: vscode.ProvideLanguageModelChatResponseOptions,
        progress: vscode.Progress<vscode.LanguageModelResponsePart>,
        token: vscode.CancellationToken,
    ): Promise<void> {
        const resource = vscode.window.activeTextEditor?.document.uri;
        try {
            const preferences = captureEffortPreferences();
            await this.infer(model.id, messages, options, progress, token, resource, preferences);
        } catch (error) {
            // Generic Error loses the HTTP classification across the VS Code RPC boundary.
            if (error instanceof GatewayError) {
                const message = `HTTP ${error.status ?? "unknown"}: ${error.message}`;
                if (error.status === 400) {
                    const missingLabelMatch = /Missing required label '(vscode-vertex-ai-(project|user))'/i.exec(error.message);
                    if (missingLabelMatch?.[1] && missingLabelMatch[2]) {
                        const missingLabelName = missingLabelMatch[1];
                        const labelKey = missingLabelMatch[2].toLowerCase() as "project" | "user";
                        const settingName = labelKey === "project" ? "vertexAiChat.enableProjectLabel" : "vertexAiChat.enableUserLabel";
                        const shortKey = labelKey === "project" ? "enableProjectLabel" : "enableUserLabel";
                        const config = vscode.workspace.getConfiguration("vertexAiChat", resource);
                        const effective = Boolean(config.get<boolean>(shortKey));
                        const scopeDesc = this.describeBooleanSettingScope(config.inspect<boolean>(shortKey), effective);
                        this.logger.log(
                            `⛔ Request rejected by server (${message}). In this VS Code window '${settingName}' evaluated to ${scopeDesc}. If you started Copilot SDK / Agent Host from another VS Code window, its shared bridge may have routed the request to this window's workspace configuration.`,
                        );
                        this.showBlockingNotification(labelKey, `Request blocked by server: Missing required label '${missingLabelName}'. In this window '${settingName}' is ${scopeDesc}.`);
                    }
                }
                if (error.status === 401 || error.status === 403) {
                    throw vscode.LanguageModelError.NoPermissions(message);
                }
                if (error.status === 404) {
                    throw vscode.LanguageModelError.NotFound(message);
                }
                if (
                    (error.status &&
                        error.status >= 400 &&
                        error.status < 500 &&
                        ![
                            408,
                            429,
                        ].includes(error.status)) ||
                    error.policyCode === "UPSTREAM_AUTHENTICATION_FAILED"
                ) {
                    throw vscode.LanguageModelError.Blocked(message);
                }
            }
            throw error;
        }
    }

    /**
     * Resolves the user label for inference requests (`vscode-vertex-ai-user`), evaluating
     * resolution strategies in descending order of precedence:
     * 1. Explicit configuration: Uses `vertexAiChat.userLabelValue` if configured in settings.
     * 2. Dynamic identity resolution: Queries `AuthManager.getIdentity()` to retrieve the user's
     *    authenticated Google identity (e.g. gcloud active account or service account).
     *
     * Throws `vscode.LanguageModelError.Blocked` via `failMissingLabelValue("user")` if an enabled
     * user label cannot be resolved.
     */
    private async resolveUserLabel(config: vscode.WorkspaceConfiguration, token: vscode.CancellationToken, revision: number, enableScope: string): Promise<string> {
        // 1. Check for an explicitly configured user label, which overrides automatic identity resolution.
        const rawConfigured = config.get<string>("userLabelValue");
        const configuredValue = this.getValidLabelValue(rawConfigured);
        if (configuredValue) {
            this.logger.log(`  🏷️  User label 'vscode-vertex-ai-user' resolved from vertexAiChat.userLabelValue.`);
            return configuredValue;
        }
        const inspection = config.inspect<string>("userLabelValue");
        const configuredScopeHint = rawConfigured?.trim() ? "configured userLabelValue sanitized to empty" : "userLabelValue unset";

        // 2. Resolve user identity dynamically from active credentials or gcloud account.
        let identity: string | undefined;
        try {
            identity = await this.authManager.getIdentity();
        } catch (error) {
            if (error instanceof vscode.CancellationError || token.isCancellationRequested) {
                throw new vscode.CancellationError();
            }
            const reasonDetail = error instanceof Error ? error.message : String(error);
            this.failMissingLabelValue("user", true, [
                `enableUserLabel: ${enableScope}`,
                `userLabelValue inspection: ${configuredScopeHint} (workspaceFolder=${Boolean(inspection?.workspaceFolderValue)}, workspace=${Boolean(inspection?.workspaceValue)}, global=${Boolean(inspection?.globalValue)})`,
                `AuthManager.getIdentity() threw: ${reasonDetail}`,
                `Remediation: Sign in with gcloud / ADC or configure 'vertexAiChat.userLabelValue'.`,
            ]);
        }

        if (token.isCancellationRequested) {
            throw new vscode.CancellationError();
        }
        if (revision !== this.connectionRevision) {
            throw new Error("Configuration changed before inference. Refresh Models.");
        }

        const resolvedIdentityValue = this.getValidLabelValue(identity);
        if (resolvedIdentityValue) {
            this.logger.log(`  🏷️  User label 'vscode-vertex-ai-user' resolved from active Google identity.`);
            return resolvedIdentityValue;
        }

        // Fallback: No valid user label could be determined.
        const identityState = identity?.trim() ? "non-empty identity sanitized to empty" : "AuthManager.getIdentity() returned no identity";
        return this.failMissingLabelValue("user", false, [
            `enableUserLabel: ${enableScope}`,
            `userLabelValue inspection: ${configuredScopeHint} (workspaceFolder=${Boolean(inspection?.workspaceFolderValue)}, workspace=${Boolean(inspection?.workspaceValue)}, global=${Boolean(inspection?.globalValue)})`,
            `Identity lookup result: ${identityState}`,
            `Remediation: Sign in with gcloud / ADC or configure 'vertexAiChat.userLabelValue'.`,
        ]);
    }

    /**
     * Resolves a clean workspace name suitable for project labeling, addressing specific VS Code edge cases:
     * 1. Multi-root workspace file: When a `.code-workspace` file is loaded, `vscode.workspace.workspaceFile`
     *    points directly to it. Extracting the basename without the `.code-workspace` extension yields the
     *    intended multi-root project identifier (e.g. 'my-project') rather than the first folder.
     * 2. Suffix stripping: In VS Code, `vscode.workspace.name` is formatted by LabelService and frequently
     *    includes a localized suffix such as " (Workspace)" or " (Area di lavoro)". If not cleaned,
     *    sanitization converts parenthesis into underscores (e.g. 'project__workspace_').
     * 3. Fallback: If no `.code-workspace` URI exists (e.g. single-folder or untitled workspace), falls back
     *    to the cleaned `vscode.workspace.name`.
     */
    private resolveCleanWorkspaceName(): string | undefined {
        // Case 1: Multi-root workspace opened via a .code-workspace file
        const wsFile = vscode.workspace.workspaceFile;
        if (wsFile) {
            const basename = path.posix.basename(wsFile.path);
            const nameWithoutExt = basename.replace(/\.code-workspace$/i, "");
            const valid = this.getValidLabelValue(nameWithoutExt);
            if (valid) {
                return valid;
            }
        }

        // Case 2 & 3: Fall back to vscode.workspace.name, stripping localized suffixes like "(Workspace)"
        if (vscode.workspace.name) {
            const cleaned = vscode.workspace.name.replace(/\s*\([^)]*\)$/, "");
            return this.getValidLabelValue(cleaned);
        }

        return undefined;
    }

    /**
     * Resolves the project label for inference requests (`vscode-vertex-ai-project`), evaluating
     * resolution strategies in descending order of precedence:
     * 1. Explicit configuration: Uses `vertexAiChat.projectLabelValue` if configured in settings
     *    (supporting workspace-folder or workspace overrides).
     * 2. Active resource folder (multi-root): In multi-root workspaces with an active editor or
     *    resource, uses the name of the folder containing that resource.
     * 3. Multi-root workspace name: In multi-root workspaces without an active resource, uses the
     *    clean workspace identifier via `resolveCleanWorkspaceName()` (`.code-workspace` filename
     *    or cleaned `vscode.workspace.name`).
     * 4. Single-folder / folderless workspace name: Uses the cleaned workspace name.
     * 5. Active resource folder fallback: If workspace name is unavailable, uses the folder of the resource.
     * 6. Single open folder fallback: Uses the single opened workspace folder if exactly one exists.
     *
     * Throws `vscode.LanguageModelError.Blocked` via `failMissingLabelValue("project")` if an enabled
     * project label cannot be resolved.
     */
    private resolveProjectLabel(config: vscode.WorkspaceConfiguration, resource: vscode.Uri | undefined, enableScope: string): string {
        // Check for an explicitly configured value first, which overrides any automatic inference.
        const inspection = config.inspect<string>("projectLabelValue");
        const workspaceFolderRaw = inspection?.workspaceFolderValue;
        const workspaceRaw = inspection?.workspaceValue;
        const globalRaw = inspection?.globalValue;

        const workspaceFolderValue = this.getValidLabelValue(workspaceFolderRaw);
        if (workspaceFolderValue) {
            this.logger.log(`  🏷️  Project label 'vscode-vertex-ai-project' resolved to '${workspaceFolderValue}' via explicit vertexAiChat.projectLabelValue (workspaceFolder scope).`);
            return workspaceFolderValue;
        }
        const workspaceValue = this.getValidLabelValue(workspaceRaw);
        if (workspaceValue) {
            this.logger.log(`  🏷️  Project label 'vscode-vertex-ai-project' resolved to '${workspaceValue}' via explicit vertexAiChat.projectLabelValue (workspace scope).`);
            return workspaceValue;
        }

        // If not set, infer a value from the workspace context.
        const activeResourceFolder = resource ? vscode.workspace.getWorkspaceFolder(resource) : undefined;
        const workspaceFolders = vscode.workspace.workspaceFolders;
        const workspaceName = this.resolveCleanWorkspaceName();
        const isMultiRootWorkspace = (workspaceFolders?.length ?? 0) > 1;

        // 1. In a multi-root workspace, use the folder containing the active resource.
        if (isMultiRootWorkspace && activeResourceFolder) {
            const activeResourceFolderValue = this.getValidLabelValue(activeResourceFolder.name);
            if (activeResourceFolderValue) {
                this.logger.log(`  🏷️  Project label 'vscode-vertex-ai-project' resolved to '${activeResourceFolderValue}' via multi-root active editor folder ('${activeResourceFolder.name}').`);
                return activeResourceFolderValue;
            }
        }

        // 2. In a multi-root workspace without a matching resource folder, use the workspace name.
        if (isMultiRootWorkspace && workspaceName) {
            this.logger.log(`  🏷️  Project label 'vscode-vertex-ai-project' resolved to '${workspaceName}' via multi-root workspace name.`);
            return workspaceName;
        }

        // 3. In a single-folder or folderless context, use the workspace name.
        if (!isMultiRootWorkspace && workspaceName) {
            this.logger.log(`  🏷️  Project label 'vscode-vertex-ai-project' resolved to '${workspaceName}' via workspace name.`);
            return workspaceName;
        }

        // 4. If the workspace name was unavailable, use the folder containing the resource.
        if (resource) {
            const resourceFolderValue = this.getValidLabelValue(activeResourceFolder?.name);
            if (resourceFolderValue) {
                this.logger.log(`  🏷️  Project label 'vscode-vertex-ai-project' resolved to '${resourceFolderValue}' via active resource folder ('${activeResourceFolder?.name}').`);
                return resourceFolderValue;
            }
        }

        // 5. If exactly one folder is open, use it as the final automatic fallback.
        if (workspaceFolders?.length === 1) {
            const singleFolderValue = this.getValidLabelValue(workspaceFolders[0]?.name);
            if (singleFolderValue) {
                this.logger.log(`  🏷️  Project label 'vscode-vertex-ai-project' resolved to '${singleFolderValue}' via single open workspace folder ('${workspaceFolders[0]?.name}').`);
                return singleFolderValue;
            }
        }

        // Fallback: No valid project label could be determined — collect verbose diagnostics before blocking.
        const wsFile = vscode.workspace.workspaceFile ? path.posix.basename(vscode.workspace.workspaceFile.path) : "none";
        const rawWsName = vscode.workspace.name ?? "none";
        const cleanedWsName = vscode.workspace.name ? vscode.workspace.name.replace(/\s*\([^)]*\)$/, "") : "none";
        const folderNames = workspaceFolders?.length ? workspaceFolders.map((f) => `'${f.name}'`).join(", ") : "none";
        const describeRawSetting = (raw: string | undefined, label: string) => {
            if (raw === undefined || raw === "") {
                return `${label}=unset`;
            }
            if (!raw.trim()) {
                return `${label}=whitespace-only (ignored)`;
            }
            return `${label}='${raw}' (sanitized to empty; ignored)`;
        };
        const globalNote = globalRaw?.trim() ? `global='${globalRaw}' (IGNORED: projectLabelValue only reads workspaceFolder/workspace scope, not User/global)` : "global=unset";

        const diagnostics: string[] = [
            `Why resolution failed for 'vscode-vertex-ai-project':`,
            `  - Setting 'vertexAiChat.enableProjectLabel': ${enableScope}`,
            `  - Active resource context: ${this.describeResourceContext(resource)}`,
            `  - Setting 'vertexAiChat.projectLabelValue': ${describeRawSetting(workspaceFolderRaw, "workspaceFolder")}, ${describeRawSetting(workspaceRaw, "workspace")}, ${globalNote}`,
            `  - Workspace state: workspaceFile=${wsFile}, workspace.name='${rawWsName}' (cleaned='${cleanedWsName}'), workspaceFolders=${workspaceFolders?.length ?? 0} [${folderNames}]`,
            `  - Checked strategies:`,
            `      1. Explicit projectLabelValue (workspaceFolder/workspace): ${workspaceFolderRaw?.trim() || workspaceRaw?.trim() ? "present but invalid/empty after sanitization" : "not configured"}`,
            `      2. Multi-root active resource folder: ${!isMultiRootWorkspace ? `skipped (workspaceFolders=${workspaceFolders?.length ?? 0}, not multi-root)` : !resource ? "skipped (no active editor resource)" : !activeResourceFolder ? "skipped (active resource is outside workspace folders)" : `folder '${activeResourceFolder.name}' sanitized to empty`}`,
            `      3. Multi-root workspace name: ${!isMultiRootWorkspace ? "skipped (not multi-root)" : "skipped (no valid .code-workspace filename or workspace.name)"}`,
            `      4. Workspace name: ${isMultiRootWorkspace ? "skipped (multi-root)" : rawWsName === "none" && wsFile === "none" ? "failed (no workspace or folder open in this VS Code window)" : "failed (workspace name/file sanitized to empty)"}`,
            `      5. Active resource folder fallback: ${!resource ? "skipped (no active editor resource)" : !activeResourceFolder ? "skipped (active resource does not belong to any workspace folder)" : `folder '${activeResourceFolder.name}' sanitized to empty`}`,
            `      6. Single open folder fallback: ${workspaceFolders?.length === 1 ? `failed (folder '${workspaceFolders[0]?.name}' sanitized to empty)` : `skipped (workspaceFolders=${workspaceFolders?.length ?? 0})`}`,
            `  - How to fix: Open a workspace or folder in this VS Code window, set 'vertexAiChat.projectLabelValue' in Workspace/Folder settings, or disable 'vertexAiChat.enableProjectLabel'.`,
        ];

        return this.failMissingLabelValue("project", false, diagnostics);
    }

    private async resolveRequestLabels(resource: vscode.Uri | undefined, token: vscode.CancellationToken, modelId?: string): Promise<Record<string, string>> {
        if (token.isCancellationRequested) {
            throw new vscode.CancellationError();
        }
        const revision = this.connectionRevision;
        // Resolve labels for this specific request (resource-aware)
        const config = vscode.workspace.getConfiguration("vertexAiChat", resource);
        const enableUser = Boolean(config.get<boolean>("enableUserLabel"));
        const enableProject = Boolean(config.get<boolean>("enableProjectLabel"));
        const userEnableScope = this.describeBooleanSettingScope(config.inspect<boolean>("enableUserLabel"), enableUser);
        const projectEnableScope = this.describeBooleanSettingScope(config.inspect<boolean>("enableProjectLabel"), enableProject);
        const requestLabels: Record<string, string> = {};

        this.logger.log(`🏷️  Evaluating request labels${modelId ? ` for model '${modelId}'` : ""}: enableUserLabel=${userEnableScope}, enableProjectLabel=${projectEnableScope}, resource=${this.describeResourceContext(resource)}`);

        if (enableUser) {
            const userLabelValue = await this.resolveUserLabel(config, token, revision, userEnableScope);
            this.clearMissingLabelWarning("user");
            requestLabels["vscode-vertex-ai-user"] = userLabelValue;
        }

        if (enableProject) {
            const projectLabelValue = this.resolveProjectLabel(config, resource, projectEnableScope);
            this.clearMissingLabelWarning("project");
            requestLabels["vscode-vertex-ai-project"] = projectLabelValue;
        } else {
            this.logger.log(`  ℹ️  Project label 'vscode-vertex-ai-project' is disabled (${projectEnableScope}); it will not be sent with this request.`);
        }

        return requestLabels;
    }

    public async infer(
        modelId: string,
        messages: readonly vscode.LanguageModelChatRequestMessage[],
        options: vscode.ProvideLanguageModelChatResponseOptions,
        progress: vscode.Progress<vscode.LanguageModelResponsePart>,
        token: vscode.CancellationToken,
        resource?: vscode.Uri,
        preferences?: EffortPreferenceSnapshot,
    ): Promise<void> {
        const revision = this.connectionRevision;
        const connectionSignal = this.inferenceController.signal;
        const requestToken: vscode.CancellationToken = {
            get isCancellationRequested() {
                return token.isCancellationRequested || connectionSignal.aborted;
            },
            onCancellationRequested: (listener, thisArgs, disposables) => {
                const abort = () => listener.call(thisArgs, undefined);
                connectionSignal.addEventListener("abort", abort, { once: true });
                const caller = token.onCancellationRequested?.(listener, thisArgs);
                const disposable = {
                    dispose: () => {
                        caller?.dispose();
                        connectionSignal.removeEventListener("abort", abort);
                    },
                };
                disposables?.push(disposable);
                return disposable;
            },
        };
        const cancellation = requestCancellation(requestToken);
        try {
            if (cancellation.signal.aborted) {
                throw new vscode.CancellationError();
            }
            const labelsPromise = this.resolveRequestLabels(resource, requestToken, modelId);
            const requestLabels = await cancellableRequest(() => labelsPromise, cancellation.signal);
            if (revision !== this.connectionRevision) {
                throw new Error("Configuration changed before inference. Refresh Models.");
            }
            return await this.inferWithLabels(modelId, messages, options, progress, requestToken, requestLabels, preferences);
        } catch (error) {
            if (revision !== this.connectionRevision) {
                throw new Error("Configuration changed during inference. Refresh Models.");
            }
            throw error;
        } finally {
            cancellation.dispose();
        }
    }

    private async inferWithLabels(
        modelId: string,
        messages: readonly vscode.LanguageModelChatRequestMessage[],
        options: vscode.ProvideLanguageModelChatResponseOptions,
        progress: vscode.Progress<vscode.LanguageModelResponsePart>,
        token: vscode.CancellationToken,
        requestLabels: Record<string, string>,
        preferences?: EffortPreferenceSnapshot,
    ): Promise<void> {
        if (token.isCancellationRequested) {
            throw new vscode.CancellationError();
        }
        const revision = this.connectionRevision;
        // All features share discovery and retry one empty/error state per request.
        if (!this._discoveryPromise && (!this.discoveryDone || this.availableModels.length === 0)) {
            // eslint-disable-next-line no-restricted-syntax -- waitForDiscovery below rethrows the failure; a cancelled caller no longer needs it.
            void this.discoverModelsAndRegion().catch(() => {});
        }
        await this.waitForDiscovery(token);
        if (token.isCancellationRequested) {
            throw new vscode.CancellationError();
        }
        if (revision !== this.connectionRevision) {
            throw new Error("Configuration changed before inference. Refresh Models.");
        }
        const request = resolveEffort(this.currentEffortCatalog(), modelId, preferences);
        const spec = request.spec;
        this.logger.log(`Request resolution: model=${modelId}, backend=${spec.version}, effort=${request.effort?.value ?? "not configured"}, source=${request.effort?.source ?? "catalog"}`);
        const provider = this.activeProviders.get(spec.vendor);
        if (!provider) {
            throw new Error(`No provider is registered for vendor '${spec.vendor}' (model '${modelId}').`);
        }

        try {
            const result = await provider.provideLanguageModelChatResponse(modelId, messages, options, progress, token, requestLabels, spec, request);
            if (revision !== this.connectionRevision) {
                throw new Error("Configuration changed during inference. Refresh Models.");
            }
            if (token.isCancellationRequested) {
                throw new vscode.CancellationError();
            }
            this.logger.log(`  ✅ Successfully completed request via plugin ${provider.vendor}`);

            await this.recordUsage(modelId, result, spec);
        } catch (e) {
            if (e instanceof ModelRefusalError) {
                // A refused request is still billed.
                await this.recordUsage(modelId, e.result, spec);
            }
            if (revision === this.connectionRevision) {
                this.clearRejectedProxyToken(e);
            }
            this.logger.error(`  ❌ provideLanguageModelChatResponse error`, e);
            throw e;
        }
    }

    /** Clears the cached proxy ID token after the proxy rejects it, so the next request asks gcloud for the current login. */
    private clearRejectedProxyToken(error: unknown): void {
        if (error instanceof GatewayError && error.status === 401) {
            this.authManager.clearProxyToken();
        }
    }

    /** Records nonzero token usage; a tracker failure is logged, never thrown. */
    private async recordUsage(modelId: string, result: ChatInferenceResult, spec: ModelSpec): Promise<void> {
        if (result.usage.input > 0 || result.usage.output > 0) {
            await this.usageTracker
                .recordUsage(
                    modelId,
                    {
                        input: result.usage.input,
                        output: result.usage.output,
                        cache_read: result.usage.cache_read,
                        cache_create: result.usage.cache_create,
                        characters: result.charCount,
                    },
                    spec.pricing,
                )
                .catch((err) => this.logger.log(`  ⚠️ Failed to record usage: ${err}`));
        }
    }
}
