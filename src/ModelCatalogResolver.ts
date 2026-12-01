import * as vscode from "vscode";
import bundledCatalog from "./models.json";
import { ModelCatalog } from "./providers/VertexModelProvider";
import { Logger } from "./utils/Logger";
import { parseModelCatalog } from "./ModelCatalogParser";

export const REMOTE_MODEL_CATALOG_DEFAULT_BRANCH = "main";
export const REMOTE_MODEL_CATALOG_REPO = "jorsm/vertex-ai-models-chat-provider";
export const REMOTE_MODEL_CATALOG_TIMEOUT_MS = 10_000;

export function buildRemoteModelCatalogUrl(branch: string): string {
    return `https://github.com/${REMOTE_MODEL_CATALOG_REPO}/raw/refs/heads/${branch}/src/models.json`;
}

export const REMOTE_MODEL_CATALOG_URL = buildRemoteModelCatalogUrl(REMOTE_MODEL_CATALOG_DEFAULT_BRANCH);

export function resolveRemoteModelCatalogBranch(configuredBranch: unknown): { branch: string } | { invalid: string } {
    if (typeof configuredBranch !== "string") {
        return { branch: REMOTE_MODEL_CATALOG_DEFAULT_BRANCH };
    }
    const trimmed = configuredBranch.trim();
    if (!trimmed) {
        return { branch: REMOTE_MODEL_CATALOG_DEFAULT_BRANCH };
    }
    if (trimmed.startsWith("/") || trimmed.endsWith("/") || trimmed.includes("//") || trimmed.includes("..")) {
        return { invalid: trimmed };
    }
    const segments = trimmed.split("/");
    const valid = segments.every((segment) => /^[A-Za-z0-9._-]+$/.test(segment) && !segment.startsWith(".") && !segment.startsWith("-") && !segment.endsWith(".") && !segment.endsWith(".lock"));
    return valid ? { branch: trimmed } : { invalid: trimmed };
}

export type LocalCatalogSource = "workspace" | "user" | "remote" | "bundled";
export type CatalogSource = LocalCatalogSource | "proxy";

export interface ModelCatalogResolverOptions {
    remoteUrl?: string;
    remoteTimeoutMs?: number;
    fetchFn?: typeof fetch;
}

interface ResolvedCatalog {
    catalog: ModelCatalog;
    source: LocalCatalogSource;
}

/**
 * Resolves the effective model catalog at runtime with precedence:
 *   Workspace (.vscode/models.json)  >  User (globalStorageUri/models.json)  >  Remote (GitHub configured branch, default main)  >  Bundled (src/models.json)
 *
 * A custom file fully *replaces* the remote and bundled catalogs (it is not merged).
 * When no custom file is present (or it fails to parse), the resolver downloads the latest
 * default catalog from GitHub and falls back to the bundled catalog if the download or
 * schema validation fails.
 *
 * Both custom file paths are deterministic and covered by `contributes.jsonValidation`
 * globs in package.json, so they get full JSON schema validation + autocomplete in the editor.
 */
export class ModelCatalogResolver implements vscode.Disposable {
    private readonly logger = new Logger("ModelCatalogResolver");
    private readonly userCatalogUri: vscode.Uri;
    private readonly remoteUrlOverride: string | undefined;
    private readonly remoteTimeoutMs: number;
    private readonly fetchFn: typeof fetch | undefined;

    /** Cached effective catalog + its source. Invalidated by `invalidateCache()` (e.g. on file save or Refresh Models). */
    private cached: ResolvedCatalog | null = null;
    private inFlightResolution: Promise<ResolvedCatalog> | undefined = undefined;
    private cacheRevision = 0;
    private proxyCatalog: ModelCatalog | undefined;

    /** In proxy mode even an empty catalog is authoritative; never use a local fallback. */
    setProxyCatalog(catalog: ModelCatalog | undefined): void {
        this.proxyCatalog = catalog;
    }

    /** Suppresses repeated error popups for the same broken file until it changes. */
    private lastErroredPath: string | null = null;

    constructor(
        private readonly context: vscode.ExtensionContext,
        options: ModelCatalogResolverOptions = {},
    ) {
        this.userCatalogUri = vscode.Uri.joinPath(context.globalStorageUri, "models.json");
        this.remoteUrlOverride = options.remoteUrl;
        this.remoteTimeoutMs = options.remoteTimeoutMs ?? REMOTE_MODEL_CATALOG_TIMEOUT_MS;
        this.fetchFn = options.fetchFn;
    }

    dispose(): void {
        // No long-lived resources held here; watchers are owned by extension.ts.
    }

    // ── URI helpers ───────────────────────────────────────────────────────

    /**
     * URI of the workspace-level catalog for the first workspace folder, or `undefined`
     * when no workspace folder is open. Does NOT create the file.
     */
    getWorkspaceCatalogUri(): vscode.Uri | undefined {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            return undefined;
        }
        return vscode.Uri.joinPath(folder.uri, ".vscode", "models.json");
    }

    // ── Seeding (used by the open-file commands) ──────────────────────────

    /**
     * Ensures the user-level catalog exists, seeding it from the bundled catalog if absent.
     * Returns the URI of the (now-existing) file.
     */
    async ensureUserCatalogExists(): Promise<vscode.Uri> {
        await this.ensureStorageDir();
        await this.seedIfAbsent(this.userCatalogUri);
        this.invalidateCache();
        return this.userCatalogUri;
    }

    /**
     * Ensures the workspace-level catalog exists for the first workspace folder, seeding it
     * from the bundled catalog if absent. Returns `undefined` if no workspace folder is open.
     */
    async ensureWorkspaceCatalogExists(): Promise<vscode.Uri | undefined> {
        const uri = this.getWorkspaceCatalogUri();
        if (!uri) {
            return undefined;
        }
        await this.seedIfAbsent(uri);
        this.invalidateCache();
        return uri;
    }

    // ── Effective catalog resolution ──────────────────────────────────────

    /**
     * Returns the effective catalog following the Workspace > User > Remote > Bundled precedence.
     * Results are cached until `invalidateCache()` is called. On a parse error in a custom
     * file, logs the error, shows a one-shot error message, and falls back to the next tier
     * (never throws — callers always get a usable catalog).
     */
    async getEffectiveCatalog(): Promise<ModelCatalog> {
        if (this.proxyCatalog) {
            return this.proxyCatalog;
        }
        if (this.cached) {
            return this.cached.catalog;
        }
        return (await this.resolveDirectCatalog()).catalog;
    }

    /**
     * Returns the active source, including 'proxy' for the complete server catalog.
     */
    async getActiveSource(): Promise<CatalogSource> {
        if (this.proxyCatalog) {
            return "proxy";
        }
        if (this.cached) {
            return this.cached.source;
        }
        return (await this.resolveDirectCatalog()).source;
    }

    /** Clears the cache so the next `getEffectiveCatalog()` re-reads from disk or remote. */
    invalidateCache(): void {
        this.cacheRevision = (this.cacheRevision ?? 0) + 1;
        this.cached = null;
        this.inFlightResolution = undefined;
    }

    private async resolveDirectCatalog(): Promise<ResolvedCatalog> {
        if (this.cached) {
            return this.cached;
        }
        if (this.inFlightResolution) {
            return this.inFlightResolution;
        }

        const revision = this.cacheRevision ?? 0;
        const promise = this.resolveDirectCatalogImpl(revision).finally(() => {
            if (this.inFlightResolution === promise) {
                this.inFlightResolution = undefined;
            }
        });
        this.inFlightResolution = promise;
        return promise;
    }

    private async resolveDirectCatalogImpl(revision: number): Promise<ResolvedCatalog> {
        // 1. Workspace
        const wsUri = this.getWorkspaceCatalogUri();
        if (wsUri) {
            const parsed = await this.tryReadAndParse(wsUri, "workspace");
            if (parsed) {
                const resolved: ResolvedCatalog = { catalog: parsed, source: "workspace" };
                if (revision === (this.cacheRevision ?? 0)) {
                    this.cached = resolved;
                }
                return resolved;
            }
        }

        // 2. User
        const parsed = await this.tryReadAndParse(this.userCatalogUri, "user");
        if (parsed) {
            const resolved: ResolvedCatalog = { catalog: parsed, source: "user" };
            if (revision === (this.cacheRevision ?? 0)) {
                this.cached = resolved;
            }
            return resolved;
        }

        // 3. Remote (GitHub configured branch, default main)
        const remoteCatalog = await this.tryFetchRemoteCatalog();
        if (remoteCatalog) {
            const resolved: ResolvedCatalog = { catalog: remoteCatalog, source: "remote" };
            if (revision === (this.cacheRevision ?? 0)) {
                this.cached = resolved;
            }
            return resolved;
        }

        // 4. Bundled fallback
        const fallback = bundledCatalog as ModelCatalog;
        this.logger.log(`📦 Using bundled models.json fallback (${fallback.candidateModels.length} candidate model(s)).`);
        const resolved: ResolvedCatalog = { catalog: fallback, source: "bundled" };
        if (revision === (this.cacheRevision ?? 0)) {
            this.cached = resolved;
        }
        return resolved;
    }

    private async tryFetchRemoteCatalog(): Promise<ModelCatalog | null> {
        let remoteUrl: string;
        let branchLabel: string | undefined;
        if (this.remoteUrlOverride) {
            remoteUrl = this.remoteUrlOverride;
        } else {
            const configuredBranch = vscode.workspace.getConfiguration("vertexAiChat").get<string>("modelCatalogBranch");
            const resolvedBranch = resolveRemoteModelCatalogBranch(configuredBranch);
            if ("invalid" in resolvedBranch) {
                this.logger.log(`⚠️ Invalid remote model catalog branch "${resolvedBranch.invalid}" in vertexAiChat.modelCatalogBranch (only valid branch names for ${REMOTE_MODEL_CATALOG_REPO} are allowed). Falling back to bundled models.json.`);
                return null;
            }
            branchLabel = resolvedBranch.branch;
            remoteUrl = buildRemoteModelCatalogUrl(resolvedBranch.branch);
        }

        const timeoutMs = this.remoteTimeoutMs ?? REMOTE_MODEL_CATALOG_TIMEOUT_MS;
        const fetchFn = this.fetchFn ?? globalThis.fetch;

        if (typeof fetchFn !== "function") {
            this.logger.log(`⚠️ Remote model catalog download unavailable from ${remoteUrl}: fetch is not available. Falling back to bundled models.json.`);
            return null;
        }

        const startedAt = Date.now();
        const branchSuffix = branchLabel ? ` (branch "${branchLabel}")` : "";
        this.logger.log(`🌐 Downloading remote model catalog${branchSuffix} from ${remoteUrl} (timeout ${timeoutMs}ms)…`);

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let raw: string;
        try {
            const response = await fetchFn(remoteUrl, {
                method: "GET",
                headers: { Accept: "application/json" },
                redirect: "follow",
                signal: controller.signal,
            });
            if (!response.ok) {
                const statusDetail = response.statusText ? `${response.status} ${response.statusText}` : `${response.status}`;
                this.logger.log(`⚠️ Remote model catalog download failed from ${remoteUrl} (HTTP ${statusDetail}). Falling back to bundled models.json.`);
                return null;
            }
            raw = await response.text();
        } catch (error: unknown) {
            const detail = controller.signal.aborted ? `timed out after ${timeoutMs}ms` : error instanceof Error ? error.message : String(error);
            this.logger.log(`⚠️ Remote model catalog download failed from ${remoteUrl}: ${detail}. Falling back to bundled models.json.`);
            return null;
        } finally {
            clearTimeout(timer);
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch (error: unknown) {
            const detail = error instanceof Error ? error.message : String(error);
            this.logger.log(`⚠️ Remote model catalog from ${remoteUrl} returned invalid JSON: ${detail}. Falling back to bundled models.json.`);
            return null;
        }

        try {
            const catalog = parseModelCatalog(parsed);
            const elapsedMs = Date.now() - startedAt;
            this.logger.log(`✅ Loaded remote model catalog${branchSuffix} from ${remoteUrl} (${catalog.candidateModels.length} candidate model(s)) in ${elapsedMs}ms.`);
            return catalog;
        } catch (error: unknown) {
            const detail = error instanceof Error ? error.message : String(error);
            this.logger.log(`⚠️ Remote model catalog from ${remoteUrl} failed schema validation: ${detail}. Falling back to bundled models.json.`);
            return null;
        }
    }

    // ── Internals ─────────────────────────────────────────────────────────

    private async ensureStorageDir(): Promise<void> {
        try {
            await vscode.workspace.fs.createDirectory(this.context.globalStorageUri);
        } catch (e) {
            this.logger.log(`Error creating storage directory: ${e}`);
        }
    }

    /**
     * Writes the bundled catalog (pretty-printed) to `uri` only if it does not already exist.
     * Never overwrites an existing custom file.
     */
    private async seedIfAbsent(uri: vscode.Uri): Promise<void> {
        try {
            await vscode.workspace.fs.stat(uri);
            return; // already exists — leave the user's edits alone
        } catch {
            // not found — seed
        }
        const seed = JSON.stringify(bundledCatalog, null, 2);
        await vscode.workspace.fs.writeFile(uri, Buffer.from(seed, "utf8"));
        this.logger.log(`Seeded custom models.json from bundled catalog at: ${uri.fsPath}`);
    }

    /**
     * Reads + parses a custom catalog file. Returns `null` if the file is
     * absent, fails to parse, or doesn't match the `ModelCatalog` shape. Handles error
     * reporting with a one-shot popup per file path.
     */
    private async tryReadAndParse(uri: vscode.Uri, _tier: "workspace" | "user"): Promise<ModelCatalog | null> {
        let raw: string;
        try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            raw = new TextDecoder().decode(bytes);
        } catch {
            // File doesn't exist (or unreadable) — not an error, just absent.
            return null;
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch (e: any) {
            this.reportParseError(uri.fsPath, `Invalid JSON: ${e.message || e}`);
            return null;
        }

        const errors: string[] = [];
        let catalog: ModelCatalog;
        try {
            catalog = parseModelCatalog(parsed, (message) => errors.push(message));
        } catch (error) {
            this.reportParseError(uri.fsPath, error instanceof Error ? error.message : String(error));
            return null;
        }
        if (errors.length) {
            this.logger.log(`Invalid custom catalog definitions at ${uri.fsPath}: ${errors.join(" ")}`);
            if (this.lastErroredPath !== uri.fsPath) {
                this.lastErroredPath = uri.fsPath;
                void vscode.window.showErrorMessage(`Google Agent Platform: Unavailable definitions in '${uri.fsPath}': ${errors.join(" ")} Fix the file and save. This catalog remains authoritative.`);
            }
        } else {
            this.lastErroredPath = null;
        }
        return catalog;
    }

    private reportParseError(filePath: string, detail: string): void {
        this.logger.log(`⚠️  Custom models.json parse error at ${filePath}: ${detail}. Falling back to next catalog tier.`);
        if (this.lastErroredPath !== filePath) {
            this.lastErroredPath = filePath;
            void vscode.window.showErrorMessage(`Google Agent Platform: Could not parse "${filePath}". ${detail} Using fallback models. Fix the file and save to retry.`);
        }
    }
}
