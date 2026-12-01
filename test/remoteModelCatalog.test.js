const assert = require("node:assert/strict");
const Module = require("node:module");
const test = require("node:test");

const logs = [];
const files = new Map();
let workspaceFolders;
let configuredBranch;
const statusBarItem = { show() {}, dispose() {} };

const vscode = {
    CancellationError: class extends Error {},
    EventEmitter: class {
        event = () => ({ dispose() {} });
        fire() {}
    },
    MarkdownString: class {
        value = "";
        appendMarkdown(text) {
            this.value += text;
        }
    },
    StatusBarAlignment: { Right: 2 },
    Uri: {
        joinPath(base, ...segments) {
            return {
                fsPath: [
                    base.fsPath,
                    ...segments,
                ].join("/"),
            };
        },
    },
    workspace: {
        get workspaceFolders() {
            return workspaceFolders;
        },
        getConfiguration: () => ({
            get: (key, fallback) => (key === "modelCatalogBranch" ? configuredBranch : fallback),
            inspect: () => ({}),
        }),
        fs: {
            async readFile(uri) {
                if (!files.has(uri.fsPath)) {
                    throw new Error(`ENOENT: ${uri.fsPath}`);
                }
                return Buffer.from(files.get(uri.fsPath), "utf8");
            },
            async stat(uri) {
                if (!files.has(uri.fsPath)) {
                    throw new Error(`ENOENT: ${uri.fsPath}`);
                }
                return { type: 1 };
            },
            async writeFile(uri, content) {
                files.set(uri.fsPath, Buffer.from(content).toString("utf8"));
            },
            async createDirectory() {},
        },
    },
    window: {
        showErrorMessage: () => Promise.resolve(undefined),
        showWarningMessage: () => Promise.resolve(undefined),
        createStatusBarItem: () => statusBarItem,
    },
};

class Logger {
    log(message) {
        logs.push(message);
    }
    error(message) {
        logs.push(message);
    }
}

const originalLoad = Module._load;
let ModelCatalogResolver, REMOTE_MODEL_CATALOG_URL, buildRemoteModelCatalogUrl, VertexChatModelDispatcher, CostStatusBar;
try {
    Module._load = function (request, parent, isMain) {
        if (request === "vscode") return vscode;
        if (request.endsWith("/Logger")) return { Logger };
        return originalLoad.call(this, request, parent, isMain);
    };
    ({ ModelCatalogResolver, REMOTE_MODEL_CATALOG_URL, buildRemoteModelCatalogUrl } = require("../out/ModelCatalogResolver.js"));
    ({ VertexChatModelDispatcher } = require("../out/VertexChatModelDispatcher.js"));
    ({ CostStatusBar } = require("../out/CostStatusBar.js"));
} finally {
    Module._load = originalLoad;
}

const bundled = require("../src/models.json");
const context = { globalStorageUri: { fsPath: "/globalStorage" } };

function makeRemoteCatalog(overridePricing = { input: 9.5, output: 29.5, cache_read: 0.95, cache_create: 0 }) {
    const remote = structuredClone(bundled);
    remote.candidateModels[0].pricing = overridePricing;
    return remote;
}

test.beforeEach(() => {
    logs.length = 0;
    files.clear();
    workspaceFolders = undefined;
    configuredBranch = undefined;
});

// Catches regressions where the default catalog ignores the GitHub raw main URL, fails to log the download, or re-fetches on every call.
test("downloads the remote catalog from GitHub main, logs it clearly, and caches across calls", async () => {
    const remote = makeRemoteCatalog();
    const calls = [];
    const resolver = new ModelCatalogResolver(context, {
        fetchFn: async (url, init) => {
            calls.push({ url: String(url), init });
            return new Response(JSON.stringify(remote), { status: 200 });
        },
    });

    const first = await resolver.getEffectiveCatalog();
    const second = await resolver.getEffectiveCatalog();
    const source = await resolver.getActiveSource();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, REMOTE_MODEL_CATALOG_URL);
    assert.equal(calls[0].url, "https://github.com/jorsm/vertex-ai-models-chat-provider/raw/refs/heads/main/src/models.json");
    assert.equal(calls[0].init.redirect, "follow");
    assert.deepEqual(first, remote);
    assert.deepEqual(second, remote);
    assert.equal(source, "remote");
    assert(logs.some((line) => line.includes("Downloading remote model catalog") && line.includes(REMOTE_MODEL_CATALOG_URL)));
    assert(logs.some((line) => line.includes("Loaded remote model catalog") && line.includes(REMOTE_MODEL_CATALOG_URL)));
});

// Catches regressions where an empty or whitespace modelCatalogBranch breaks backward compatibility instead of defaulting to main.
for (const value of [
    undefined,
    "",
    "   ",
]) {
    test(`defaults remote model catalog branch to main when modelCatalogBranch is ${JSON.stringify(value)}`, async () => {
        configuredBranch = value;
        const remote = makeRemoteCatalog();
        const urls = [];
        const resolver = new ModelCatalogResolver(context, {
            fetchFn: async (url) => {
                urls.push(String(url));
                return new Response(JSON.stringify(remote), { status: 200 });
            },
        });

        const catalog = await resolver.getEffectiveCatalog();
        assert.deepEqual(catalog, remote);
        assert.deepEqual(urls, ["https://github.com/jorsm/vertex-ai-models-chat-provider/raw/refs/heads/main/src/models.json"]);
    });
}

// Catches hardcoded main URLs that ignore vertexAiChat.modelCatalogBranch or break on nested branch names.
test("fetches from the configured branch on jorsm/vertex-ai-models-chat-provider and switches on cache invalidation", async () => {
    configuredBranch = "  develop  ";
    const developCatalog = makeRemoteCatalog({ input: 5, output: 25, cache_read: 0.5, cache_create: 0 });
    const featureCatalog = makeRemoteCatalog({ input: 6, output: 30, cache_read: 0.6, cache_create: 0 });
    const urls = [];
    const resolver = new ModelCatalogResolver(context, {
        fetchFn: async (url) => {
            urls.push(String(url));
            const payload = String(url).includes("/refs/heads/develop/") ? developCatalog : featureCatalog;
            return new Response(JSON.stringify(payload), { status: 200 });
        },
    });

    assert.deepEqual(await resolver.getEffectiveCatalog(), developCatalog);
    configuredBranch = "feature/gemini-costs-1december";
    resolver.invalidateCache();
    assert.deepEqual(await resolver.getEffectiveCatalog(), featureCatalog);
    assert.deepEqual(urls, [
        buildRemoteModelCatalogUrl("develop"),
        buildRemoteModelCatalogUrl("feature/gemini-costs-1december"),
    ]);
    assert(logs.some((line) => line.includes('branch "feature/gemini-costs-1december"') && line.includes("Loaded remote model catalog")));
});

// Catches security regressions where arbitrary URLs, path traversal, or query strings in modelCatalogBranch escape the fixed GitHub repo.
for (const invalidBranch of [
    "https://evil.example/models.json",
    "../other-owner/repo/main",
    "main?token=secret",
    "main#fragment",
    "main branch",
    "/main",
    "main/",
    "feature//test",
    "refs/heads/main.lock",
]) {
    test(`rejects invalid modelCatalogBranch (${JSON.stringify(invalidBranch)}) without network calls and falls back to bundled`, async () => {
        configuredBranch = invalidBranch;
        let fetchCount = 0;
        const resolver = new ModelCatalogResolver(context, {
            fetchFn: async () => {
                fetchCount++;
                return new Response(JSON.stringify(makeRemoteCatalog()), { status: 200 });
            },
        });

        const catalog = await resolver.getEffectiveCatalog();
        const source = await resolver.getActiveSource();
        assert.equal(fetchCount, 0);
        assert.deepEqual(catalog, bundled);
        assert.equal(source, "bundled");
        assert(logs.some((line) => line.includes("Invalid remote model catalog branch") && line.includes("Falling back to bundled models.json")));
    });
}

// Catches duplicate remote downloads when status bar and discovery resolve concurrently at startup.
test("concurrent direct catalog resolutions share a single remote fetch", async () => {
    const remote = makeRemoteCatalog();
    let fetchCount = 0;
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const resolver = new ModelCatalogResolver(context, {
        fetchFn: async () => {
            fetchCount++;
            await gate;
            return new Response(JSON.stringify(remote), { status: 200 });
        },
    });

    const pCatalog = resolver.getEffectiveCatalog();
    const pSource = resolver.getActiveSource();
    release();

    const [
        catalog,
        source,
    ] = await Promise.all([
        pCatalog,
        pSource,
    ]);
    assert.equal(fetchCount, 1);
    assert.deepEqual(catalog, remote);
    assert.equal(source, "remote");
});

// Catches broken fallback behavior when GitHub is unreachable, times out, returns HTTP errors, or serves malformed JSON/schema.
for (const [
    label,
    respond,
] of [
    [
        "HTTP 503",
        async () => new Response("Service Unavailable", { status: 503, statusText: "Service Unavailable" }),
    ],
    [
        "network error",
        async () => {
            throw new Error("getaddrinfo ENOTFOUND github.com");
        },
    ],
    [
        "timeout abort",
        async (_url, init) =>
            new Promise((_resolve, reject) => {
                init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            }),
    ],
    [
        "invalid JSON",
        async () => new Response("{not valid json", { status: 200 }),
    ],
    [
        "invalid schema",
        async () => new Response(JSON.stringify({ candidateModels: [{ id: "broken" }], regionPriority: ["global"] }), { status: 200 }),
    ],
]) {
    test(`falls back to bundled models.json with clear logs on remote ${label}`, async () => {
        const resolver = new ModelCatalogResolver(context, {
            remoteTimeoutMs: 25,
            fetchFn: respond,
        });

        const catalog = await resolver.getEffectiveCatalog();
        const source = await resolver.getActiveSource();

        assert.deepEqual(catalog, bundled);
        assert.equal(source, "bundled");
        assert(logs.some((line) => line.includes(REMOTE_MODEL_CATALOG_URL) && line.includes("Falling back to bundled models.json")));
        assert(logs.some((line) => line.includes("Using bundled models.json fallback")));
    });
}

// Catches precedence violations where remote GitHub catalog overrides explicit local catalogs or leaks into proxy mode.
test("workspace, user, and proxy catalogs take precedence without fetching remote", async () => {
    let remoteCalls = 0;
    const resolver = new ModelCatalogResolver(context, {
        fetchFn: async () => {
            remoteCalls++;
            return new Response(JSON.stringify(makeRemoteCatalog()), { status: 200 });
        },
    });

    const userCatalog = makeRemoteCatalog({ input: 11, output: 22, cache_read: 1, cache_create: 0 });
    files.set("/globalStorage/models.json", JSON.stringify(userCatalog));
    assert.deepEqual(await resolver.getEffectiveCatalog(), userCatalog);
    assert.equal(await resolver.getActiveSource(), "user");
    assert.equal(remoteCalls, 0);

    workspaceFolders = [{ uri: { fsPath: "/workspace" } }];
    const wsCatalog = makeRemoteCatalog({ input: 33, output: 44, cache_read: 2, cache_create: 0 });
    files.set("/workspace/.vscode/models.json", JSON.stringify(wsCatalog));
    resolver.invalidateCache();
    assert.deepEqual(await resolver.getEffectiveCatalog(), wsCatalog);
    assert.equal(await resolver.getActiveSource(), "workspace");
    assert.equal(remoteCalls, 0);

    const proxyCatalog = { candidateModels: [bundled.candidateModels[0]], regionPriority: ["europe-west1"] };
    resolver.setProxyCatalog(proxyCatalog);
    assert.deepEqual(await resolver.getEffectiveCatalog(), proxyCatalog);
    assert.equal(await resolver.getActiveSource(), "proxy");
    assert.equal(remoteCalls, 0);
});

// Catches stale remote pricing after Refresh Models (which calls setProjectId -> resetConnection).
test("dispatcher resetConnection invalidates the catalog cache so Refresh Models re-fetches remote", async () => {
    let price = 4;
    let fetchCount = 0;
    const resolver = new ModelCatalogResolver(context, {
        fetchFn: async () => {
            fetchCount++;
            return new Response(JSON.stringify(makeRemoteCatalog({ input: price, output: 20, cache_read: 0.2, cache_create: 0 })), { status: 200 });
        },
    });
    class Dispatcher extends VertexChatModelDispatcher {
        registerProviders() {}
    }
    const dispatcher = new Dispatcher("test-project", {}, { onAuthUpdated() {}, clearProxyToken() {}, getResolvedAuthOptions: async () => undefined }, resolver);

    const first = await resolver.getEffectiveCatalog();
    assert.equal(first.candidateModels[0].pricing.input, 4);
    assert.equal(fetchCount, 1);

    price = 8;
    dispatcher.setProjectId("test-project");
    const second = await resolver.getEffectiveCatalog();
    assert.equal(second.candidateModels[0].pricing.input, 8);
    assert.equal(fetchCount, 2);
});

// Catches missing status bar label when the active catalog comes from the remote GitHub URL.
test("status bar reports Remote Catalog when active source is remote", async () => {
    const subscribe = () => ({ dispose() {} });
    const bar = new CostStatusBar({ getTodayTotalCost: async () => 0, onUsageUpdated: subscribe }, { getIdentity: async () => "user@example.com", getActiveMethod: () => ({ type: "adc", value: "adc" }), onAuthUpdated: subscribe }, { getActiveSource: async () => "remote" });

    await bar.updateStatusBar();
    assert.match(statusBarItem.tooltip.value, /\*\*Model Catalog:\*\* Remote Catalog/);
    bar.dispose();
});
