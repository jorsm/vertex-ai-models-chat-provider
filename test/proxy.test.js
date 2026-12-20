const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");
const settings = {};
const inspections = {};
const logs = [];
const loggerShowCalls = [];
class TextPart {
    constructor(value) {
        this.value = value;
    }
}
class ToolCallPart {
    constructor(callId, name, input) {
        Object.assign(this, { callId, name, input });
    }
}
class ToolResultPart {
    constructor(callId, content) {
        Object.assign(this, { callId, content });
    }
}
class DataPart {
    constructor(data, mimeType) {
        Object.assign(this, { data, mimeType });
    }
}
class CancellationError extends Error {}
const rootA = { fsPath: "/a" },
    rootB = { fsPath: "/b" };
const vscode = {
    Uri: {
        file: (p) => ({ fsPath: p, path: p }),
    },
    StatusBarAlignment: { Right: 1 },
    MarkdownString: class {
        value = "";
        appendMarkdown(value) {
            this.value += value;
        }
    },
    extensions: {},
    ProgressLocation: { Notification: 1 },
    CancellationTokenSource: class {
        constructor() {
            this.source = cancellation();
            this.token = this.source.token;
        }
        cancel() {
            this.source.cancel();
        }
        dispose() {}
    },
    LanguageModelChatMessage: class {
        constructor(role, content) {
            this.role = role;
            this.content = [new TextPart(content)];
        }
        static User(content) {
            return new this(1, content);
        }
    },
    LanguageModelError: class extends Error {
        constructor(message, code) {
            super(message);
            this.name = "LanguageModelError";
            this.code = code;
        }
        static Blocked(message) {
            return new this(message, "Blocked");
        }
        static NoPermissions(message) {
            return new this(message, "NoPermissions");
        }
        static NotFound(message) {
            return new this(message, "NotFound");
        }
    },
    CancellationError,
    LanguageModelTextPart: TextPart,
    LanguageModelToolCallPart: ToolCallPart,
    LanguageModelToolResultPart: ToolResultPart,
    LanguageModelDataPart: DataPart,
    LanguageModelChatMessageRole: { User: 1, Assistant: 2 },
    LanguageModelChatToolMode: { Auto: 1 },
    EventEmitter: class {
        event = () => ({ dispose() {} });
        fire() {}
        dispose() {}
    },
    version: "1.120.0",
    workspace: {
        name: "workspace",
        workspaceFolders: [
            { name: "a", uri: rootA },
            { name: "b", uri: rootB },
        ],
        getWorkspaceFolder: (uri) => ({ name: uri === rootB ? "b" : "a" }),
        getConfiguration: (_section, uri) => ({
            get: (key, fallback) => settings[key] ?? fallback,
            inspect: (key) => (key === "projectLabelValue" && uri === rootB ? { workspaceFolderValue: "repository-b", workspaceValue: "wrong-workspace" } : (inspections[key] ?? {})),
        }),
    },
    window: { activeTextEditor: { document: { uri: rootA } }, showWarningMessage() {}, showErrorMessage() {} },
};
let credentialCommand;
let commandResult;
let credentialCommandCount = 0;
const originalLoad = Module._load;
let AuthManager, ProxyGateway, GatewayError, validateProxyUrl, parseProxyCatalog, ModelCatalogResolver, UsageTrackerService;
let VertexChatModelDispatcher, MissingProjectIdError, VertexGoogleProvider, VertexAnthropicProvider, CostStatusBar;
let generateCommitMessage;
try {
    Module._load = function (request, parent, main) {
        if (request === "vscode") return vscode;
        if (request.endsWith("/Logger"))
            return {
                Logger: class {
                    static show(preserveFocus = true) {
                        loggerShowCalls.push(preserveFocus);
                    }
                    log(v) {
                        logs.push(v);
                    }
                    error(v) {
                        logs.push(v);
                    }
                },
            };
        if (request === "child_process") {
            const actual = originalLoad.call(this, request, parent, main);
            const execFile = (...args) => {
                credentialCommandCount++;
                credentialCommand = args.slice(0, -1);
                const cb = args.at(-1);
                if (commandResult instanceof Error) cb(commandResult);
                else if (typeof commandResult === "function") {
                    Promise.resolve(commandResult(...args.slice(0, -1))).then(
                        (result) => cb(null, result.stdout, result.stderr),
                        (error) => cb(error),
                    );
                } else cb(null, commandResult, "");
            };
            execFile[require("node:util").promisify.custom] = async (...args) => {
                credentialCommandCount++;
                credentialCommand = args;
                if (commandResult instanceof Error) throw commandResult;
                if (typeof commandResult === "function") return commandResult(...args);
                return { stdout: commandResult, stderr: "" };
            };
            return { ...actual, execFile };
        }
        return originalLoad.call(this, request, parent, main);
    };
    ({ AuthManager } = require("../out/auth/AuthManager.js"));
    ({ ProxyGateway, GatewayError, validateProxyUrl, parseProxyCatalog } = require("../out/ProxyGateway.js"));
    ({ ModelCatalogResolver } = require("../out/ModelCatalogResolver.js"));
    ({ UsageTrackerService } = require("../out/UsageTrackerService.js"));
    ({ CostStatusBar } = require("../out/CostStatusBar.js"));
    ({ VertexChatModelDispatcher, MissingProjectIdError } = require("../out/VertexChatModelDispatcher.js"));
    ({ VertexGoogleProvider } = require("../out/providers/VertexGoogleProvider.js"));
    ({ VertexAnthropicProvider } = require("../out/providers/VertexAnthropicProvider.js"));
    ({ generateCommitMessage } = require("../out/commitMessage/CommitMessage.js"));
} finally {
    Module._load = originalLoad;
}
const { withRetry, isRetryableError } = require("../out/utils/retry.js");
const catalog = require("../src/models.json");
const { OAuth2Client } = require("google-auth-library");
const model = (id, vendor = "google", version = id) => {
    const spec = { ...catalog.candidateModels[0], id, version, vendor };
    delete spec.effort;
    return spec;
};
const deferred = () => {
    let resolve;
    const promise = new Promise((r) => {
        resolve = r;
    });
    return { promise, resolve };
};
const flush = () => new Promise(setImmediate);
function cancellation() {
    const listeners = new Set();
    const token = {
        isCancellationRequested: false,
        onCancellationRequested(fn) {
            listeners.add(fn);
            return { dispose: () => listeners.delete(fn) };
        },
    };
    return {
        token,
        cancel() {
            token.isCancellationRequested = true;
            for (const fn of listeners) fn();
        },
        listeners,
    };
}
const userMessage = () => [{ role: 1, content: [new TextPart("hello")] }];
const jwt = (claims = {}) => `header.${Buffer.from(JSON.stringify({ email: "developer@example.com", email_verified: true, exp: Date.now() / 1000 + 3600, ...claims })).toString("base64url")}.signature`;
test.afterEach(() => {
    for (const key of Object.keys(settings)) delete settings[key];
    for (const key of Object.keys(inspections)) delete inspections[key];
    logs.length = 0;
    loggerShowCalls.length = 0;
    credentialCommandCount = 0;
    commandResult = undefined;
});

test("proxy URL validates HTTPS, optional base path and loopback; rejects token/query/arbitrary schemes", () => {
    assert.equal(validateProxyUrl("https://gateway.test/proxy/"), "https://gateway.test/proxy");
    assert.equal(validateProxyUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
    for (const url of [
        "http://public.test",
        "https://user:pass@gateway.test",
        "https://gateway.test/?token=secret",
        "https://gateway.test/#token",
        "file:///tmp/x",
        "relative",
    ]) {
        assert.throws(() => validateProxyUrl(url), GatewayError);
    }
});
test("only user settings select a credential destination; workspace override is ignored", () => {
    class Dispatcher extends VertexChatModelDispatcher {
        registerProviders() {}
    }
    const d = new Dispatcher("", {}, { onAuthUpdated() {}, clearProxyToken() {} }, { setProxyCatalog() {}, invalidateCache() {} });
    inspections.proxyUrl = { workspaceValue: "https://evil.test" };
    assert.equal(d.getProxyUrl(), "");
    inspections.proxyUrl.globalValue = "https://trusted.test";
    assert.equal(d.getProxyUrl(), "https://trusted.test");
});
test("token acquisition uses a bounded personal CLI command, caches until JWT expiry and refreshes explicitly", async () => {
    const auth = new AuthManager({});
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
        commandResult = jwt({ exp: now / 1000 + 3600 });
        const first = await auth.getProxyIdToken();
        assert.equal(first, commandResult);
        assert.equal(credentialCommand[2].maxBuffer, 64 * 1024);
        assert.equal(credentialCommand[2].env.CLOUDSDK_CORE_DISABLE_PROMPTS, "true");
        assert.equal(credentialCommand[2].env.CLOUDSDK_CORE_LOG_HTTP, "false");
        assert.ok(!credentialCommand[1].join(" ").includes("--audiences"));

        now += 2 * 60_000;
        commandResult = jwt({ sub: "next", exp: now / 1000 + 3600 });
        assert.equal(await auth.getProxyIdToken(), first);
        assert.equal(credentialCommandCount, 1);

        auth.clearProxyToken();
        assert.equal(await auth.getProxyIdToken(), commandResult);
        assert.equal(credentialCommandCount, 2);
    } finally {
        Date.now = realNow;
    }
});
test("token acquisition rejects SA, expired, unverified and malformed tokens without exposing stderr", async () => {
    for (const output of [
        jwt({ email: "service@project.iam.gserviceaccount.com" }),
        jwt({ email_verified: false }),
        jwt({ exp: 1 }),
        "not-a-token",
        new Error("Authorization: Bearer secret"),
    ]) {
        commandResult = output;
        const auth = new AuthManager({});
        await assert.rejects(auth.getProxyIdToken(), (error) => error.status === 401 && !error.message.includes("secret"));
    }
});
test("client identity resolution is shared and caches the last successful gcloud account", async (t) => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    t.after(() => {
        Date.now = realNow;
    });
    const auth = new AuthManager({ workspaceState: { get: () => undefined } });
    commandResult = "developer@example.com\n";
    assert.equal(await auth.getIdentity(), "developer@example.com");
    commandResult = new Error("temporary gcloud failure");
    assert.equal(await auth.getIdentity(), "developer@example.com");
    assert.equal(credentialCommandCount, 1);
    now += 61_000;
    logs.length = 0;
    assert.equal(await auth.getIdentity(), "developer@example.com");
    assert.ok(logs.some((line) => line.includes("Failed to refresh gcloud account email (temporary gcloud failure); keeping the last valid identity.")));
});
test("transient gcloud timeouts retry up to 3 times and share recovery across callers", async () => {
    const auth = new AuthManager({ workspaceState: { get: () => undefined } });
    const expected = jwt();
    let attempts = 0;
    commandResult = async () => {
        if (++attempts < 4) throw Object.assign(new Error("timeout with secret stderr"), { code: "GCLOUD_TIMEOUT", killed: true });
        return { stdout: expected, stderr: "" };
    };
    assert.deepEqual(
        await Promise.all([
            auth.getProxyIdToken(),
            auth.getProxyIdToken(),
        ]),
        [
            expected,
            expected,
        ],
    );
    assert.equal(attempts, 4);

    let identityAttempts = 0;
    commandResult = async () => {
        if (++identityAttempts < 4) throw Object.assign(new Error("timeout"), { code: "GCLOUD_TIMEOUT", killed: true });
        return { stdout: "developer@example.com\n", stderr: "" };
    };
    assert.equal(await auth.getIdentity(), "developer@example.com");
    assert.equal(identityAttempts, 4);
});
test("persistent timeout is bounded and is not reported as expired authentication", async () => {
    commandResult = Object.assign(new Error("secret stderr"), { code: "GCLOUD_TIMEOUT", killed: true });
    await assert.rejects(new AuthManager({}).getProxyIdToken(), (error) => error.status === 503 && /timed out/.test(error.message) && !/gcloud auth login|secret stderr/.test(error.message));
    assert.equal(credentialCommandCount, 4);
});
test("proxy mode skips direct ADC log messages and logs the launched gcloud command", async () => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    logs.length = 0;
    const auth = new AuthManager({ workspaceState: { get: () => undefined } });
    commandResult = "developer@example.com\n";
    assert.equal(await auth.getIdentity(), "developer@example.com");
    assert.ok(!logs.some((line) => line.includes("Application Default Credentials")));
    assert.ok(logs.some((line) => line.includes("Running gcloud command:") && line.includes("config get-value account")));
});
test("resetConnection and setProjectId do not log an error when clearing models for refresh", () => {
    const h = harness([model("gemini-test")]);
    logs.length = 0;
    h.dispatcher.setProjectId("user-project");
    h.dispatcher.resetConnection();
    assert.ok(!logs.some((line) => line.includes("Available models cleared due to error")));
    h.dispatcher.clearModels();
    assert.equal(logs.filter((line) => line.includes("Available models cleared due to error")).length, 1);
    h.dispatcher.clearModels();
    assert.equal(logs.filter((line) => line.includes("Available models cleared due to error")).length, 1);
});
test("refresh during timeout recovery prevents a superseded request from retrying", async () => {
    const auth = new AuthManager({});
    commandResult = async () => {
        auth.clearProxyToken();
        throw Object.assign(new Error("timeout"), { code: "GCLOUD_TIMEOUT", killed: true });
    };
    await assert.rejects(auth.getProxyIdToken());
    assert.equal(credentialCommandCount, 1);
});
test("client identity and proxy token gcloud commands are serialized", async () => {
    const auth = new AuthManager({ workspaceState: { get: () => undefined } });
    const firstStarted = deferred();
    const releaseFirst = deferred();
    const expectedToken = jwt();
    let active = 0;
    let maxActive = 0;
    let invocation = 0;
    commandResult = async (_executable, args) => {
        active++;
        maxActive = Math.max(maxActive, active);
        if (++invocation === 1) {
            firstStarted.resolve();
            await releaseFirst.promise;
        }
        const stdout = args.join(" ").includes("print-identity-token") ? expectedToken : "developer@example.com\n";
        active--;
        return { stdout, stderr: "" };
    };

    const identity = auth.getIdentity();
    await firstStarted.promise;
    const token = auth.getProxyIdToken();
    await flush();
    assert.equal(maxActive, 1);
    releaseFirst.resolve();
    assert.equal(await identity, "developer@example.com");
    assert.equal(await token, expectedToken);
    assert.equal(maxActive, 1);
});
test("server catalog supplies complete metadata and validates IDs, prices, limits, capabilities and duplicates", () => {
    const entry = model("server-only-high", "google", "backend-high");
    const catalog = {
        candidateModels: [entry],
        regionPriority: [
            "europe-west8",
            "us-east5",
        ],
    };
    assert.deepEqual(parseProxyCatalog({ models: [entry], regionPriority: catalog.regionPriority }), catalog);
    assert.deepEqual(parseProxyCatalog(catalog), catalog);
    assert.deepEqual(parseProxyCatalog({ candidateModels: [], regionPriority: [] }), { candidateModels: [], regionPriority: [] });
    const namespaced = model("grok", "grok", "xai/grok-4.6");
    const custom = model("future-model", "future-provider", "organization/model");
    const mixed = {
        candidateModels: [
            entry,
            namespaced,
            custom,
        ],
        regionPriority: catalog.regionPriority,
    };
    assert.deepEqual(parseProxyCatalog(mixed), mixed);
    for (const invalid of [
        model("https://evil.test"),
        model("model", ""),
        { ...entry, version: "https://elsewhere" },
        { ...entry, version: "/v1/projects/elsewhere" },
        { ...entry, version: "xai/../model" },
        { ...entry, pricing: { input: -1, output: 1 } },
        { ...entry, pricing: { input: 1, output: Infinity } },
        { ...entry, maxOutputTokens: 0 },
        { ...entry, capabilities: {} },
        { id: "incomplete", vendor: "google" },
        { ...entry, pricing: { input: 1, output: 2, longContext: { input: 3, output: 4, inputThresholdTokens: -1 } } },
    ]) {
        assert.throws(() => parseProxyCatalog({ models: [invalid], regionPriority: catalog.regionPriority }), GatewayError);
    }
    for (const payload of [
        {},
        { models: null },
        {
            models: [
                entry,
                entry,
            ],
            regionPriority: catalog.regionPriority,
        },
        { candidateModels: [entry] },
        { models: [entry] },
        { candidateModels: [entry], regionPriority: [] },
        { models: [entry], regionPriority: [] },
        { models: [entry], regionPriority: ["https://elsewhere"] },
        {
            candidateModels: [entry],
            regionPriority: [
                "europe-west8",
                42,
            ],
        },
        { candidateModels: [entry], regionPriority: ["https://elsewhere"] },
        { candidateModels: [entry], regionPriority: [], models: [] },
        { candidateModels: [{ id: "incomplete" }], regionPriority: ["global"] },
    ])
        assert.throws(() => parseProxyCatalog(payload), GatewayError);
});
test("authenticated discovery sends only an ID token and bounds a stalled credential provider", async () => {
    const calls = [];
    const gateway = new ProxyGateway(
        "https://gateway.test/base",
        async () => "personal-token",
        async (url, init) => {
            calls.push([
                url,
                init,
            ]);
            return Response.json({ candidateModels: [], regionPriority: ["global"] });
        },
    );
    assert.deepEqual(await gateway.discover({ authenticationTimeoutMs: 100, requestTimeoutMs: 100 }), { candidateModels: [], regionPriority: ["global"] });
    assert.equal(calls[0][0], "https://gateway.test/base/discovery");
    assert.equal(new Headers(calls[0][1].headers).get("Authorization"), "Bearer personal-token");
    assert.equal(calls[0][1].body, undefined);
    assert.equal(calls[0][1].redirect, "error");
    await assert.rejects(new ProxyGateway("https://gateway.test", () => new Promise(() => {})).discover({ authenticationTimeoutMs: 5, requestTimeoutMs: 100 }), /timed out/);
});
test("proxy discovery gives HTTP and response reading a fresh deadline after authentication", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const credentials = deferred(),
        entered = deferred();
    let requestSignal;
    const gateway = new ProxyGateway(
        "https://gateway.test",
        () => credentials.promise,
        async (_url, init) => {
            requestSignal = init.signal;
            const body = new ReadableStream({
                start(controller) {
                    requestSignal.addEventListener("abort", () => controller.error(new Error("Catalog response timed out")), { once: true });
                },
            });
            entered.resolve();
            return new Response(body);
        },
    );
    const discovery = gateway.discover({ authenticationTimeoutMs: 90_000, requestTimeoutMs: 100 });
    let settled = false;
    void discovery.then(
        () => {
            settled = true;
        },
        () => {
            settled = true;
        },
    );
    t.mock.timers.tick(89_999);
    credentials.resolve("personal-token");
    await entered.promise;
    await flush();
    t.mock.timers.tick(99);
    await flush();
    assert.equal(settled, false);
    assert.equal(requestSignal.aborted, false);
    t.mock.timers.tick(1);
    await assert.rejects(discovery, (error) => error instanceof GatewayError && /Catalog response timed out/.test(error.message));
    assert.equal(requestSignal.aborted, true);
});
test("authentication deadline bounds credential waiting and a late token sends no discovery request", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const credentials = deferred();
    let calls = 0;
    const gateway = new ProxyGateway(
        "https://gateway.test",
        () => credentials.promise,
        async () => {
            calls++;
            return Response.json({ candidateModels: [], regionPriority: [] });
        },
    );
    const discovery = gateway.discover({ authenticationTimeoutMs: 100, requestTimeoutMs: 45_000 });
    t.mock.timers.tick(100);
    await assert.rejects(discovery, /timed out/);
    credentials.resolve("late-token");
    await flush();
    assert.equal(calls, 0);
});
test("already cancelled discovery never starts authentication or HTTP", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const gateway = new ProxyGateway(
        "https://gateway.test",
        async () => {
            calls++;
            return "token";
        },
        async () => {
            calls++;
            return Response.json({});
        },
    );
    await assert.rejects(gateway.discover({ authenticationTimeoutMs: 90_000, requestTimeoutMs: 45_000 }, controller.signal), /cancelled/);
    assert.equal(calls, 0);
});
test("gateway transport rejects another origin/base path and removes quota/API-key headers", async () => {
    let headers;
    const gateway = new ProxyGateway(
        "https://gateway.test/base",
        async () => "token",
        async (_url, init) => {
            headers = init.headers;
            return Response.json({});
        },
    );
    await assert.rejects(gateway.fetch("https://other.test/base"), /another destination/);
    await assert.rejects(gateway.fetch("https://gateway.test/elsewhere"), /another destination/);
    await gateway.fetch("https://gateway.test/base/v1/models", { headers: { "x-goog-user-project": "personal-project", "x-goog-api-key": "key" } });
    assert.equal(headers.get("x-goog-user-project"), null);
    assert.equal(headers.get("x-goog-api-key"), null);
});
test("canonical discovery failures never try another endpoint or catalog source", async () => {
    for (const status of [
        401,
        403,
        404,
        500,
    ]) {
        const calls = [];
        const gateway = new ProxyGateway(
            "https://gateway.test/base",
            async () => "token",
            async (url) => {
                calls.push(url);
                return Response.json({ error: { code: status } }, { status });
            },
        );
        await assert.rejects(gateway.discover({ authenticationTimeoutMs: 100, requestTimeoutMs: 100 }), (error) => error instanceof GatewayError && error.status === status);
        assert.deepEqual(calls, ["https://gateway.test/base/discovery"]);
    }
});
test("policy and caller/upstream authentication errors never retry even with quota-like text", async () => {
    for (const error of [
        { status: 400 },
        { status: 401 },
        { status: 403 },
        { status: 404 },
        { status: 413 },
        { status: 502, policyCode: "UPSTREAM_AUTHENTICATION_FAILED" },
        { status: 502, error: { error: { reason: "UPSTREAM_AUTHENTICATION_FAILED" } } },
    ]) {
        let calls = 0;
        await assert.rejects(
            withRetry(
                async () => {
                    calls++;
                    throw { ...error, message: "quota temporarily unavailable 503" };
                },
                { maxRetries: 2 },
            ),
        );
        assert.equal(calls, 1);
    }
    assert.equal(isRetryableError({ status: 429 }), true);
    assert.equal(isRetryableError({ status: 502 }), true);
    assert.equal(isRetryableError({ status: 503 }), true);
});

function harness(models, authOverrides = {}) {
    class Dispatcher extends VertexChatModelDispatcher {
        registerProviders() {}
    }
    const records = [],
        calls = [];
    const auth = {
        onAuthUpdated() {},
        clearProxyToken() {},
        getProxyIdToken: async () => "personal-token",
        getResolvedAuthOptions: async () => {
            throw Error("must not resolve Vertex credentials");
        },
        getIdentity: async () => "developer@example.com",
        ...authOverrides,
    };
    let proxyCatalog;
    const resolver = {
        setProxyCatalog(value) {
            proxyCatalog = value;
        },
        invalidateCache() {},
        getEffectiveCatalog: async () => proxyCatalog ?? { candidateModels: models, regionPriority: ["forbidden-client-region"] },
    };
    const dispatcher = new Dispatcher("user-project", { recordUsage: async (...args) => records.push(args) }, auth, resolver);
    for (const vendor of [
        "google",
        "anthropic",
        "grok",
    ]) {
        dispatcher.activeProviders.set(vendor, {
            vendor,
            initialize(...args) {
                calls.push([
                    "initialize",
                    vendor,
                    ...args,
                ]);
            },
            setLabels() {},
            pingModel() {
                throw Error("no inference probes allowed");
            },
            provideLanguageModelChatResponse: async (...args) => {
                calls.push([
                    "infer",
                    vendor,
                    ...args,
                ]);
                return { usage: { input: 1, output: 2, cache_read: 0, cache_create: 0 }, charCount: {} };
            },
        });
    }
    return { dispatcher, calls, records, auth, resolver };
}
test("proxy authentication budget is independent of discovery settings and respects CLI timeout limits", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const received = [];
    t.mock.method(ProxyGateway.prototype, "discover", async (timeouts) => {
        received.push(timeouts);
        return { candidateModels: [], regionPriority: [] };
    });
    for (const [
        discoverySeconds,
        gcloudSeconds,
    ] of [
        [
            1,
            20,
        ],
        [
            44,
            20,
        ],
        [
            45,
            20,
        ],
        [
            120,
            20,
        ],
        [
            45,
            35,
        ],
        [
            45,
            0,
        ],
        [
            45,
            300,
        ],
        [
            45,
            301,
        ],
        [
            45,
            2_147_483,
        ],
    ]) {
        settings.modelDiscoveryTimeoutSeconds = discoverySeconds;
        settings.gcloudCommandTimeoutSeconds = gcloudSeconds;
        const h = harness([]);
        await h.dispatcher.discoverModelsAndRegion();
        h.dispatcher.dispose();
    }
    assert.deepEqual(received, [
        { authenticationTimeoutMs: 90_000, requestTimeoutMs: 1_000 },
        { authenticationTimeoutMs: 90_000, requestTimeoutMs: 44_000 },
        { authenticationTimeoutMs: 90_000, requestTimeoutMs: 45_000 },
        { authenticationTimeoutMs: 90_000, requestTimeoutMs: 120_000 },
        { authenticationTimeoutMs: 150_000, requestTimeoutMs: 45_000 },
        { authenticationTimeoutMs: 90_000, requestTimeoutMs: 45_000 },
        { authenticationTimeoutMs: 1_210_000, requestTimeoutMs: 45_000 },
        { authenticationTimeoutMs: 90_000, requestTimeoutMs: 45_000 },
        { authenticationTimeoutMs: 90_000, requestTimeoutMs: 45_000 },
    ]);
    assert.ok(logs.some((line) => line.includes("authentication timeout 90000ms, HTTP timeout 44000ms")));
});
function fakeDiscovery(
    t,
    allowed,
    status = 200,
    regionPriority = [
        "europe-west8",
        "us-east5",
    ],
) {
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, init) => {
        calls.push([
            url,
            init,
        ]);
        return Response.json(
            {
                candidateModels: allowed.map((entry) => ({ ...model(entry.id, entry.vendor), ...entry })),
                regionPriority,
            },
            { status },
        );
    };
    t.after(() => {
        global.fetch = originalFetch;
    });
    return calls;
}
test("proxy dispatcher uses the server catalog and sends only an explicit custom user label", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableUserLabel = true;
    settings.userLabelValue = "Custom.User@example.com";
    const remote = [
        model("gemini-test"),
        { ...model("remote", "google", "backend"), displayName: "Remote model", pricing: { input: 10, output: 20 } },
        { ...model("remote-high", "google", "backend-high"), displayName: "Remote model (High)", pricing: { input: 10, output: 20 } },
    ];
    const requests = fakeDiscovery(t, remote);
    const h = harness([
        model("denied"),
        model("grok", "grok"),
    ]);
    h.resolver.getEffectiveCatalog = async () => {
        throw new Error("must not read local catalog during proxy discovery");
    };
    const result = await h.dispatcher.discoverModelsAndRegion();
    assert.deepEqual(result.availableModels, remote);
    assert.equal(result.region, "europe-west8");
    h.resolver.getEffectiveCatalog = async () => ({ candidateModels: remote, regionPriority: [] });
    assert.equal(requests.length, 1);
    assert.equal(h.calls.filter((c) => c[0] === "initialize").length, 3);
    assert.ok(h.calls.every((c) => c[2] === "user-project" && c[3] === "europe-west8"));
    await h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token);
    assert.deepEqual(h.calls.at(-1)[7], { "vscode-vertex-ai-user": "custom_user_example_com" });
    assert.equal(h.records.length, 1);
    assert.deepEqual(h.records[0][2], remote[0].pricing);
    const info = await h.dispatcher.provideLanguageModelChatInformation();
    assert.deepEqual(
        info.map((m) => m.id),
        [
            "gemini-test",
            "remote",
            "remote-high",
        ],
    );
    assert.equal(info[1].name, "Remote model");
    assert.match(info[1].detail, /europe-west8/);
    assert.match(info[1].detail, /\$10 in/);
});
test("proxy user label falls back to the client Google identity when no custom value is set", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableUserLabel = true;
    const remote = [model("gemini-test")];
    fakeDiscovery(t, remote);
    const h = harness(remote);
    await h.dispatcher.discoverModelsAndRegion();
    await h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token);
    assert.deepEqual(h.calls.at(-1)[7], {
        "vscode-vertex-ai-user": "developer_example_com",
    });
});
test("a request retries client identity resolution once when startup left the user label empty", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableUserLabel = true;
    let identityCalls = 0;
    const remote = [model("gemini-test")];
    fakeDiscovery(t, remote);
    const h = harness(remote, {
        getIdentity: async () => (++identityCalls === 1 ? undefined : "retry@example.com"),
    });
    await h.dispatcher.discoverModelsAndRegion();
    await h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token);
    assert.equal(identityCalls, 2);
    assert.deepEqual(h.calls.at(-1)[7], { "vscode-vertex-ai-user": "retry_example_com" });
});
test("a stale label refresh cannot overwrite a newer resolved client identity", async () => {
    settings.enableUserLabel = true;
    const first = deferred();
    const latest = deferred();
    let identityCalls = 0;
    class Dispatcher extends VertexChatModelDispatcher {
        registerProviders() {}
    }
    const dispatcher = new Dispatcher(
        "",
        {},
        {
            onAuthUpdated() {},
            clearProxyToken() {},
            getIdentity: () => (++identityCalls === 1 ? first.promise : latest.promise),
        },
        { setProxyCatalog() {}, invalidateCache() {} },
    );
    const applied = [];
    dispatcher.activeProviders.set("google", { setLabels: (labels) => applied.push(labels) });
    const newestUpdate = dispatcher.updateLabels();
    latest.resolve("new@example.com");
    await newestUpdate;
    first.resolve("old@example.com");
    await flush();
    assert.equal(dispatcher.cachedUserEmail, "new@example.com");
    assert.deepEqual(applied.at(-1), { "vscode-vertex-ai-user": "new_example_com" });
});
test("proxyUrl without projectId fails before any token request, connection or provider setup", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const requests = fakeDiscovery(t, [model("gemini-test")]);
    const h = harness([model("denied")]);
    let tokenRequests = 0;
    h.auth.getProxyIdToken = async () => {
        tokenRequests++;
        return "token";
    };
    for (const projectId of [
        "",
        "   ",
    ]) {
        h.dispatcher.setProjectId(projectId);
        await assert.rejects(h.dispatcher.discoverModelsAndRegion(), (error) => error instanceof MissingProjectIdError && error.viaProxy === true && /proxy was not contacted/.test(error.message));
    }
    assert.deepEqual(await h.dispatcher.provideLanguageModelChatInformation(), []);
    assert.equal(requests.length, 0);
    assert.equal(tokenRequests, 0);
    assert.equal(h.calls.length, 0);
});
test("direct mode without projectId also fails before touching credentials", async () => {
    const h = harness([model("gemini-test")]);
    let credentialLookups = 0;
    h.auth.getResolvedAuthOptions = async () => {
        credentialLookups++;
        return undefined;
    };
    h.dispatcher.setProjectId("");
    await assert.rejects(h.dispatcher.discoverModelsAndRegion(), (error) => error instanceof MissingProjectIdError && error.viaProxy === false);
    assert.equal(credentialLookups, 0);
    assert.equal(h.calls.length, 0);
});
test("inference without projectId never reaches the proxy", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const requests = fakeDiscovery(t, [model("gemini-test")]);
    const h = harness([model("gemini-test")]);
    h.dispatcher.setProjectId("");
    await assert.rejects(h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token), /MissingProjectIdError|projectId|Model not available/);
    assert.equal(requests.length, 0);
    assert.equal(h.calls.filter((c) => c[0] === "infer").length, 0);
});
test("proxyUrl and projectId are used together: the proxy receives the configured project", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    const h = harness([model("gemini-test")]);
    h.dispatcher.setProjectId("direct-project");
    const result = await h.dispatcher.discoverModelsAndRegion();
    assert.equal(result.region, "europe-west8");
    assert.ok(h.calls.filter((c) => c[0] === "initialize").every((c) => c[2] === "direct-project" && c[5] !== undefined));
});
test("failed or empty server discovery never exposes the unfiltered local catalog", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const h = harness([model("denied")]);
    assert.deepEqual(await h.dispatcher.provideLanguageModelChatInformation(), []);
    fakeDiscovery(t, [], 403);
    await assert.rejects(h.dispatcher.discoverModelsAndRegion(), (e) => e.status === 403);
    assert.deepEqual(await h.dispatcher.provideLanguageModelChatInformation(), []);
    await assert.rejects(h.dispatcher.infer("denied", [], {}, {}, cancellation().token), (error) => error.status === 403);
    assert.equal(h.calls.length, 0);
});
test("shared inference resolves the target repository labels and records usage only once", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableProjectLabel = true;
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    const h = harness([model("gemini-test")]);
    await h.dispatcher.infer("gemini-test", [], { tools: [] }, { report() {} }, cancellation().token, rootB);
    const request = h.calls.find((c) => c[0] === "infer");
    assert.deepEqual(request[7], { "vscode-vertex-ai-project": "repository-b" });
    assert.equal(h.records.length, 1);
});
test("project label uses the workspace name without an active resource and the folder name with one", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableProjectLabel = true;
    const previousProjectLabelInspection = inspections.projectLabelValue;
    inspections.projectLabelValue = {};
    const originalGetConfiguration = vscode.workspace.getConfiguration;
    vscode.workspace.getConfiguration = (section, uri) => {
        const configuration = originalGetConfiguration(section, uri);
        return { ...configuration, inspect: (key) => (key === "projectLabelValue" ? {} : configuration.inspect(key)) };
    };
    t.after(() => {
        vscode.workspace.getConfiguration = originalGetConfiguration;
        if (previousProjectLabelInspection === undefined) delete inspections.projectLabelValue;
        else inspections.projectLabelValue = previousProjectLabelInspection;
    });
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    const h = harness([model("gemini-test")]);
    const infer = (resource) => h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token, resource);

    await infer();
    await infer(rootB);

    const requests = h.calls.filter((call) => call[0] === "infer");
    assert.deepEqual(requests[0][7], { "vscode-vertex-ai-project": "workspace" });
    assert.deepEqual(requests[1][7], { "vscode-vertex-ai-project": "b" });
});
test("project label prefers workspaceFile over workspace.name when available", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableProjectLabel = true;
    const previousWorkspaceFile = vscode.workspace.workspaceFile;
    vscode.workspace.workspaceFile = vscode.Uri.file("/workspace/multi-root-project.code-workspace");
    t.after(() => {
        vscode.workspace.workspaceFile = previousWorkspaceFile;
    });
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    const h = harness([model("gemini-test")]);
    await h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token, undefined);

    const request = h.calls.find((call) => call[0] === "infer");
    assert.deepEqual(request[7], { "vscode-vertex-ai-project": "multi-root-project" });
});
test("project label strips workspace suffix from workspace.name", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableProjectLabel = true;
    const previousWorkspaceName = vscode.workspace.name;
    const previousWorkspaceFile = vscode.workspace.workspaceFile;
    vscode.workspace.workspaceFile = undefined;
    vscode.workspace.name = "multi-root-project (Workspace)";
    t.after(() => {
        vscode.workspace.name = previousWorkspaceName;
        vscode.workspace.workspaceFile = previousWorkspaceFile;
    });
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    const h = harness([model("gemini-test")]);
    await h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token, undefined);

    const request = h.calls.find((call) => call[0] === "infer");
    assert.deepEqual(request[7], { "vscode-vertex-ai-project": "multi-root-project" });
});
test("proxy discovery rejects models without a configured region before initializing adapters", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    fakeDiscovery(t, [model("gemini-test")], 200, []);
    const h = harness([model("local-only")]);
    await assert.rejects(h.dispatcher.discoverModelsAndRegion(), /regionPriority/);
    assert.deepEqual(await h.dispatcher.provideLanguageModelChatInformation(), []);
    assert.equal(h.dispatcher.region, undefined);
    assert.deepEqual(await h.resolver.getEffectiveCatalog(), { candidateModels: [], regionPriority: [] });
    assert.equal(h.calls.length, 0);
});
test("an empty proxy catalog needs no region and clears the previous selection", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    fakeDiscovery(t, [], 200, []);
    const h = harness([model("local-only")]);
    h.dispatcher.region = "previous-region";
    const result = await h.dispatcher.discoverModelsAndRegion();
    assert.deepEqual(result, { region: undefined, availableModels: [] });
    assert.equal(h.dispatcher.region, undefined);
    assert.deepEqual(await h.resolver.getEffectiveCatalog(), { candidateModels: [], regionPriority: [] });
    assert.equal(h.calls.length, 0);
});
test("shared inference retries discovery after a previous empty error state", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const h = harness([model("local-denied")]);
    h.dispatcher.clearModels();
    const requests = fakeDiscovery(t, [model("gemini-3.8-flash")]);
    await h.dispatcher.infer("gemini-3.8-flash", [], { tools: [] }, { report() {} }, cancellation().token, rootB);
    assert.equal(requests.length, 1);
    assert.equal(h.calls.find((call) => call[0] === "infer")[2], "gemini-3.8-flash");
});
test("shared inference executes exactly the requested authorized model", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const remote = [
        model("gemini-3.8-flash"),
        model("company-claude", "anthropic"),
    ];
    fakeDiscovery(t, remote);
    const h = harness(remote);
    await h.dispatcher.infer("company-claude", [], { tools: [] }, { report() {} }, cancellation().token, rootB);
    const request = h.calls.find((call) => call[0] === "infer");
    assert.equal(request[1], "anthropic");
    assert.equal(request[2], "company-claude");
});
test("shared inference rejects an unavailable model without substituting another", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const remote = [model("gemini-3.8-flash")];
    fakeDiscovery(t, remote);
    const h = harness(remote);
    await assert.rejects(h.dispatcher.infer("gemini-disabled", [], { tools: [] }, { report() {} }, cancellation().token, rootB), /Model not available: gemini-disabled/);
    assert.equal(h.calls.filter((call) => call[0] === "infer").length, 0);
});
test("proxy discovery retains every advertised vendor and initializes registered adapters without a vendor allowlist", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const remote = [
        model("gemini-test"),
        model("grok-4.6", "grok", "xai/grok-4.6"),
        model("future-model", "future-provider"),
    ];
    fakeDiscovery(t, remote);
    const h = harness([model("local-only")]);
    assert.deepEqual((await h.dispatcher.discoverModelsAndRegion()).availableModels, remote);
    assert.deepEqual(
        (await h.dispatcher.provideLanguageModelChatInformation()).map((m) => m.id),
        remote.map((m) => m.id),
    );
    assert.deepEqual(
        h.calls.filter((c) => c[0] === "initialize").map((c) => c[1]),
        [
            "google",
            "anthropic",
            "grok",
        ],
    );
    await h.dispatcher.infer("grok-4.6", userMessage(), {}, { report() {} }, cancellation().token);
    assert.equal(h.calls.find((c) => c[0] === "infer")[1], "grok");
    await assert.rejects(h.dispatcher.infer("future-model", userMessage(), {}, { report() {} }, cancellation().token), /No provider is registered.*future-provider/);
});
test("configuration reset aborts in-flight discovery and a late result cannot publish stale models", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const originalFetch = global.fetch;
    const pending = deferred();
    global.fetch = async () => pending.promise;
    t.after(() => {
        global.fetch = originalFetch;
    });
    const h = harness([model("gemini-test")]);
    const old = h.dispatcher.discoverModelsAndRegion();
    await flush();
    h.dispatcher.resetConnection();
    pending.resolve(Response.json({ candidateModels: [model("gemini-test")], regionPriority: ["europe-west8"] }));
    await assert.rejects(old);
    assert.deepEqual(await h.dispatcher.provideLanguageModelChatInformation(), []);
});

/** Initializes a vendor provider on the direct transport (static token) or the proxy transport; returns the expected request base URL. */
function initializeOn(provider, transport) {
    if (transport === "proxy") {
        provider.initialize("p", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
        return "https://gateway.test/";
    }
    const authClient = new OAuth2Client();
    authClient.setCredentials({ access_token: "token", expiry_date: Date.now() + 3_600_000 });
    provider.initialize("p", "global", { authClient });
    return "https://aiplatform.googleapis.com/";
}
function streamingFetch(t, events, gate) {
    const originalFetch = global.fetch;
    const requests = [];
    global.fetch = async (url, init) => {
        requests.push({ url: String(url), init, body: JSON.parse(init.body) });
        const encoder = new TextEncoder();
        const body = new ReadableStream({
            async start(controller) {
                const onAbort = () => {
                    try {
                        controller.error(new Error("aborted"));
                    } catch {}
                };
                init.signal?.addEventListener("abort", onAbort, { once: true });
                try {
                    for (let i = 0; i < events.length; i++) {
                        if (i === 1 && gate) await gate.promise;
                        if (init.signal?.aborted) return;
                        controller.enqueue(encoder.encode(events[i]));
                    }
                    controller.close();
                } finally {
                    init.signal?.removeEventListener("abort", onAbort);
                }
            },
        });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    };
    t.after(() => {
        global.fetch = originalFetch;
    });
    return requests;
}
const geminiEvent = (data) => `data: ${JSON.stringify(data)}\n\n`;
const claudeEvent = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
test("pinned Gemini SDK sends ID-token Vertex wire format and delivers output before EOF", async (t) => {
    const gate = deferred();
    const requests = streamingFetch(
        t,
        [
            geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: "first " }] } }] }),
            geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: "last" }] } }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, cachedContentTokenCount: 3 } }),
        ],
        gate,
    );
    const provider = new VertexGoogleProvider();
    provider.initialize("gateway", "europe-west8", undefined, new ProxyGateway("https://gateway.test/base", async () => "personal-id-token"));
    const first = deferred(),
        parts = [];
    const resultPromise = provider.provideLanguageModelChatResponse(
        "gemini-test",
        userMessage(),
        { tools: [] },
        {
            report(p) {
                parts.push(p);
                if (p instanceof TextPart) first.resolve();
            },
        },
        cancellation().token,
        { "vscode-vertex-ai-project": "test-project" },
        model("gemini-test"),
    );
    await first.promise;
    assert.equal(parts[0].value, "first ");
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /^https:\/\/gateway.test\/base\/v1\/projects\/gateway\/locations\/europe-west8\/publishers\/google\/models\/gemini-test:streamGenerateContent\?alt=sse$/);
    assert.equal(new Headers(requests[0].init.headers).get("authorization"), "Bearer personal-id-token");
    assert.deepEqual(requests[0].body.labels, { "vscode-vertex-ai-project": "test-project" });
    gate.resolve();
    assert.deepEqual((await resultPromise).usage, { input: 4, output: 2, cache_read: 3, cache_create: 0 });
});
test("pinned Claude SDK uses gateway token, native SSE and label header, preserving signed continuation", async (t) => {
    const requests = streamingFetch(t, [
        claudeEvent({ type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 5, output_tokens: 0 } } }),
        claudeEvent({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
        claudeEvent({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "private" } }),
        claudeEvent({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "signed" } }),
        claudeEvent({ type: "content_block_stop", index: 0 }),
        claudeEvent({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tool-1", name: "lookup", input: {} } }),
        claudeEvent({ type: "content_block_stop", index: 1 }),
        claudeEvent({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } }),
        claudeEvent({ type: "message_stop" }),
    ]);
    const provider = new VertexAnthropicProvider();
    provider.initialize("gateway", "europe-west8", undefined, new ProxyGateway("https://gateway.test/base", async () => "personal-id-token"));
    const parts = [];
    const run = (messages) =>
        provider.provideLanguageModelChatResponse(
            "claude-test",
            messages,
            { tools: [] },
            {
                report(p) {
                    parts.push(p);
                },
            },
            cancellation().token,
            { "vscode-vertex-ai-project": "project" },
            model("claude-test", "anthropic"),
        );
    assert.equal((await run(userMessage())).usage.input, 5);
    assert.match(requests[0].url, /\/base\/v1\/projects\/gateway\/locations\/europe-west8\/publishers\/anthropic\/models\/claude-test:streamRawPredict$/);
    const headers = new Headers(requests[0].init.headers);
    assert.equal(headers.get("authorization"), "Bearer personal-id-token");
    assert.deepEqual(JSON.parse(Buffer.from(headers.get("X-Vertex-AI-Labels"), "base64")), { "vscode-vertex-ai-project": "project" });
    assert.ok(!parts.some((p) => p.value?.includes("private")));
    await run([
        ...userMessage(),
        { role: 2, content: [new ToolCallPart("tool-1", "lookup", {})] },
        { role: 1, content: [new ToolResultPart("tool-1", [new TextPart("done")])] },
    ]);
    assert.equal(requests[1].body.messages[1].content[0].signature, "signed");
});
for (const transport of [
    "direct",
    "proxy",
])
    // Catches a Claude refusal that ends as an empty answer instead of an error the user can see.
    test(`claude ${transport} refusal fails with its category and explanation and keeps the billed usage`, async (t) => {
        const requests = streamingFetch(t, [
            claudeEvent({ type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 5, output_tokens: 0 } } }),
            claudeEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
            claudeEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } }),
            claudeEvent({ type: "content_block_stop", index: 0 }),
            claudeEvent({ type: "message_delta", delta: { stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "This looks like exploit development." } }, usage: { output_tokens: 2 } }),
            claudeEvent({ type: "message_stop" }),
        ]);
        const spec = catalog.candidateModels.find((m) => m.id === "claude-fable-5-2");
        const provider = new VertexAnthropicProvider();
        const base = initializeOn(provider, transport);
        const parts = [];
        const run = provider.provideLanguageModelChatResponse(spec.id, userMessage(), {}, { report: (p) => parts.push(p) }, cancellation().token, {}, spec);
        await assert.rejects(run, (error) => {
            assert.equal(error.name, "ModelRefusalError");
            assert.equal(error.message, "Claude declined this request (cyber). This looks like exploit development.");
            // Loggers print the stack: it carries the category, never the explanation text.
            assert.equal(error.stack, "ModelRefusalError: the model declined the request (category: cyber)");
            assert.deepEqual(error.result.usage, { input: 5, output: 2, cache_read: 0, cache_create: 0 });
            return true;
        });
        assert.equal(requests.length, 1);
        assert.ok(requests[0].url.startsWith(base), requests[0].url);
        assert.deepEqual(
            parts.filter((p) => p instanceof TextPart).map((p) => p.value),
            ["partial"],
        );
    });
/**
 * Points ADC at a user-login file whose refresh token Google rejects with a
 * reauthentication demand until `login()` replaces it, like a Workspace session
 * that expired overnight followed by `gcloud auth application-default login`.
 */
function expiringAdcLogin(t) {
    const fs = require("node:fs"),
        os = require("node:os"),
        path = require("node:path");
    const { Gaxios } = require("gaxios");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adc-"));
    const file = path.join(dir, "application_default_credentials.json");
    const write = (refreshToken) => fs.writeFileSync(file, JSON.stringify({ type: "authorized_user", client_id: "client", client_secret: "secret", refresh_token: refreshToken }));
    write("expired-login");
    const previousCredentials = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    process.env.GOOGLE_APPLICATION_CREDENTIALS = file;
    const refreshTokens = [];
    const originalRequest = Gaxios.prototype.request;
    // google-auth-library refreshes tokens through gaxios, not the global fetch the SDKs use.
    Gaxios.prototype.request = function (options = {}) {
        return originalRequest.call(this, {
            ...options,
            fetchImplementation: async (url, init) => {
                assert.match(String(url), /^https:\/\/oauth2\.googleapis\.com\/token/);
                const refreshToken = new URLSearchParams(String(init.body)).get("refresh_token");
                refreshTokens.push(refreshToken);
                if (refreshToken === "expired-login") {
                    return Response.json({ error: "invalid_grant", error_description: "reauth related error (invalid_rapt)", error_subtype: "invalid_rapt" }, { status: 400 });
                }
                return Response.json({ access_token: `access-for-${refreshToken}`, expires_in: 3600, token_type: "Bearer" });
            },
        });
    };
    t.after(() => {
        Gaxios.prototype.request = originalRequest;
        if (previousCredentials === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
        else process.env.GOOGLE_APPLICATION_CREDENTIALS = previousCredentials;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return { login: () => write("new-login"), refreshTokens };
}
const geminiAnswer = [geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } })];
const claudeAnswer = [
    claudeEvent({ type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 3, output_tokens: 0 } } }),
    claudeEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    claudeEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }),
    claudeEvent({ type: "content_block_stop", index: 0 }),
    claudeEvent({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }),
    claudeEvent({ type: "message_stop" }),
];
/**
 * Puts the dispatcher behind a proxy that rejects every ID token except the one
 * from the new login, with the real token cache and a fake gcloud. `checked`
 * selects the URLs whose token is checked and recorded.
 */
function rejectingProxy(t, accepted, checked = () => true) {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const auth = new AuthManager({});
    const h = harness([], { getProxyIdToken: () => auth.getProxyIdToken(), clearProxyToken: () => auth.clearProxyToken() });
    const oldToken = jwt({ sub: "old-login" }),
        newToken = jwt({ sub: "new-login" });
    commandResult = oldToken;
    const authorizations = [];
    const originalFetch = global.fetch;
    global.fetch = async (url, init) => {
        if (checked(String(url))) {
            const authorization = new Headers(init.headers).get("authorization");
            authorizations.push(authorization);
            if (authorization !== `Bearer ${newToken}`) {
                return Response.json({ error: { code: 401, message: "Invalid ID token.", status: "UNAUTHENTICATED" } }, { status: 401 });
            }
        }
        return accepted(String(url));
    };
    t.after(() => {
        global.fetch = originalFetch;
    });
    return {
        h,
        authorizations,
        tokens: [
            `Bearer ${oldToken}`,
            `Bearer ${newToken}`,
        ],
        login: () => {
            commandResult = newToken;
        },
    };
}
const isDiscovery = (url) => url.endsWith("/discovery");
const proxyCatalog = (id, vendor) => Response.json({ candidateModels: [model(id, vendor)], regionPriority: ["europe-west8"] });
const credentialVendors = {
    google: { id: "gemini-test", create: () => new VertexGoogleProvider(), answer: geminiAnswer },
    anthropic: { id: "claude-test", create: () => new VertexAnthropicProvider(), answer: claudeAnswer },
};
for (const [
    vendor,
    { id, create, answer },
] of Object.entries(credentialVendors)) {
    // Catches a client that keeps the credentials it loaded at startup, so a new login only works after Refresh Models.
    test(`${vendor} direct request after an expired login uses the new ADC login without Refresh Models`, async (t) => {
        const adc = expiringAdcLogin(t);
        const requests = streamingFetch(t, answer);
        const provider = create();
        provider.initialize("p", "global");
        const run = () => provider.provideLanguageModelChatResponse(id, userMessage(), { tools: [] }, { report() {} }, cancellation().token, {}, model(id, vendor));
        await assert.rejects(run(), (error) => {
            assert.equal(error.name, "VertexAuthenticationError");
            assert.match(error.message, /requires you to sign in again/);
            assert.match(error.message, /gcloud auth application-default login/);
            return true;
        });
        assert.equal(requests.filter((r) => r.url.includes(id)).length, 0);
        adc.login();
        await run();
        const inference = requests.filter((r) => r.url.includes(id));
        assert.equal(inference.length, 1);
        assert.equal(new Headers(inference[0].init.headers).get("authorization"), "Bearer access-for-new-login");
        assert.equal(adc.refreshTokens.at(-1), "new-login");
    });
    // Catches a proxy ID token kept in cache after the proxy rejected it, so a new gcloud login only works after Refresh Models.
    test(`${vendor} proxy request after a rejected ID token asks gcloud for the current login without Refresh Models`, async (t) => {
        const proxy = rejectingProxy(
            t,
            (url) => (isDiscovery(url) ? proxyCatalog(id, vendor) : new Response(new Blob(answer).stream(), { headers: { "Content-Type": "text/event-stream" } })),
            (url) => !isDiscovery(url),
        );
        proxy.h.dispatcher.activeProviders.set(vendor, create());
        await assert.rejects(proxy.h.dispatcher.infer(id, userMessage(), { tools: [] }, { report() {} }, cancellation().token), (error) => error instanceof GatewayError && error.status === 401);
        proxy.login();
        await proxy.h.dispatcher.infer(id, userMessage(), { tools: [] }, { report() {} }, cancellation().token);
        assert.deepEqual(proxy.authorizations, proxy.tokens);
    });
}
// Catches a rejected ID token kept in cache after proxy discovery fails, so the automatic rediscovery sends it again.
test("proxy discovery after a rejected ID token asks gcloud for the current login on the next request", async (t) => {
    const proxy = rejectingProxy(t, () => proxyCatalog("gemini-test"));
    await assert.rejects(proxy.h.dispatcher.discoverModelsAndRegion(), (error) => error instanceof GatewayError && error.status === 401);
    proxy.login();
    await proxy.h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token);
    assert.deepEqual(proxy.authorizations, proxy.tokens);
    assert.equal(proxy.h.calls.filter((c) => c[0] === "infer").length, 1);
});
test("Gemini cancellation during streaming aborts the actual SDK transport without retry", async (t) => {
    const gate = deferred();
    const requests = streamingFetch(
        t,
        [
            geminiEvent({ candidates: [{ content: { parts: [{ text: "first" }] } }] }),
            geminiEvent({}),
        ],
        gate,
    );
    const provider = new VertexGoogleProvider();
    provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
    const cancel = cancellation(),
        first = deferred();
    const result = provider.provideLanguageModelChatResponse(
        "gemini-test",
        userMessage(),
        { tools: [] },
        {
            report() {
                first.resolve();
            },
        },
        cancel.token,
        {},
        model("gemini-test"),
    );
    await first.promise;
    cancel.cancel();
    gate.resolve();
    await assert.rejects(result, CancellationError);
    assert.equal(requests[0].init.signal.aborted, true);
    assert.equal(requests.length, 1);
    assert.equal(cancel.listeners.size, 0);
});
test("partial Gemini stream failure preserves delivered text and does not restart generation", async (t) => {
    const originalFetch = global.fetch;
    let requests = 0,
        controller;
    const first = deferred();
    global.fetch = async () => {
        requests++;
        return new Response(
            new ReadableStream({
                start(c) {
                    controller = c;
                    c.enqueue(new TextEncoder().encode(geminiEvent({ candidates: [{ content: { parts: [{ text: "partial" }] } }] })));
                },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
        );
    };
    t.after(() => {
        global.fetch = originalFetch;
    });
    const provider = new VertexGoogleProvider();
    provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
    const parts = [];
    const result = provider.provideLanguageModelChatResponse(
        "gemini-test",
        userMessage(),
        { tools: [] },
        {
            report(p) {
                parts.push(p);
                first.resolve();
            },
        },
        cancellation().token,
        {},
        model("gemini-test"),
    );
    await first.promise;
    controller.error(new Error("stream broken"));
    await assert.rejects(result);
    assert.equal(parts[0].value, "partial");
    assert.equal(requests, 1);
});
for (const transport of [
    "direct",
    "proxy",
])
    // Catches a Gemini SDK that ignores an error event sent mid-stream, ending with a silent truncated answer.
    test(`Gemini ${transport} mid-stream error event fails the request after the delivered text, without retry`, async (t) => {
        const requests = streamingFetch(t, [
            geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: "partial" }] } }] }),
            geminiEvent({ error: { code: 503, message: "The service is currently unavailable.", status: "UNAVAILABLE" } }),
            geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: " never shown" }] }, finishReason: "STOP" }] }),
        ]);
        const provider = new VertexGoogleProvider();
        const base = initializeOn(provider, transport);
        const parts = [];
        const run = provider.provideLanguageModelChatResponse("gemini-test", userMessage(), { tools: [] }, { report: (p) => parts.push(p) }, cancellation().token, {}, model("gemini-test"));
        await assert.rejects(run, (error) => {
            assert.equal(error.status, 503);
            assert.match(error.message, /currently unavailable/);
            return true;
        });
        assert.equal(requests.length, 1);
        assert.ok(requests[0].url.startsWith(base), requests[0].url);
        assert.deepEqual(
            parts.filter((p) => p instanceof TextPart).map((p) => p.value),
            ["partial"],
        );
    });

test("pinned Gemini SDK replays signed tool calls on the following gateway request", async (t) => {
    const requests = streamingFetch(t, [geminiEvent({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "lookup", args: { query: "value" } }, thoughtSignature: "gemini-signed" }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } })]);
    const provider = new VertexGoogleProvider();
    provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
    const parts = [];
    const run = (messages) =>
        provider.provideLanguageModelChatResponse(
            "gemini-test",
            messages,
            { tools: [] },
            {
                report(p) {
                    parts.push(p);
                },
            },
            cancellation().token,
            {},
            model("gemini-test"),
        );
    await run(userMessage());
    const call = parts.find((p) => p instanceof ToolCallPart);
    assert.ok(call);
    await run([
        ...userMessage(),
        { role: 2, content: [call] },
        { role: 1, content: [new ToolResultPart(call.callId, [new TextPart('{"value":42}')])] },
    ]);
    assert.equal(requests[1].body.contents[1].parts[0].thoughtSignature, "gemini-signed");
    assert.equal(requests[1].body.contents[2].parts[0].functionResponse.name, "lookup");
});
for (const [
    vendor,
    Provider,
] of [
    [
        "google",
        VertexGoogleProvider,
    ],
    [
        "anthropic",
        VertexAnthropicProvider,
    ],
]) {
    test(`${vendor} SDK denies gateway 403 once; 401 remains a gateway error without ADC login classification`, async (t) => {
        const originalFetch = global.fetch;
        t.after(() => {
            global.fetch = originalFetch;
        });
        for (const status of [
            400,
            403,
            401,
            502,
        ]) {
            let calls = 0;
            global.fetch = async () => {
                calls++;
                return Response.json({ error: { code: status, message: "quota service unavailable", status: status === 502 ? "UPSTREAM_AUTHENTICATION_FAILED" : "PERMISSION_DENIED" } }, { status });
            };
            const provider = new Provider();
            provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
            await assert.rejects(provider.provideLanguageModelChatResponse("model", userMessage(), { tools: [] }, { report() {} }, cancellation().token, {}, model("model", vendor)), (e) => e instanceof GatewayError && e.status === status);
            assert.equal(calls, 1);
        }
    });
    test(`${vendor} Stop before first chunk aborts SDK transport and cleans cancellation subscriptions`, async (t) => {
        const originalFetch = global.fetch;
        const entered = deferred();
        let signal;
        global.fetch = async (_url, init) => {
            signal = init.signal;
            entered.resolve();
            return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
        };
        t.after(() => {
            global.fetch = originalFetch;
        });
        const provider = new Provider();
        provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
        const cancel = cancellation();
        const result = provider.provideLanguageModelChatResponse("model", userMessage(), { tools: [] }, { report() {} }, cancel.token, {}, model("model", vendor));
        await entered.promise;
        cancel.cancel();
        await assert.rejects(result, CancellationError);
        assert.equal(signal.aborted, true);
        assert.equal(cancel.listeners.size, 0);
    });
}
test("cancelling backoff is immediate and temporary failures recover without unbounded retry", async () => {
    let calls = 0;
    const cancel = cancellation();
    const entered = deferred();
    const promise = withRetry(
        async () => {
            calls++;
            entered.resolve();
            throw { status: 429 };
        },
        { token: cancel.token, retryDelayMs: () => 60_000, maxRetries: 2 },
    );
    await entered.promise;
    await flush();
    cancel.cancel();
    await assert.rejects(promise, CancellationError);
    assert.equal(calls, 1);
    assert.equal(cancel.listeners.size, 0);
    const originalRandom = Math.random;
    Math.random = () => 0;
    try {
        logs.length = 0;
        let attempts = 0;
        assert.equal(
            await withRetry(
                async () => {
                    if (++attempts < 3) throw { status: 503, message: "Backend unavailable" };
                    return "ok";
                },
                { baseDelayMs: 1, maxDelayMs: 1, maxRetries: 2 },
            ),
            "ok",
        );
        assert.equal(attempts, 3);
        assert.ok(logs.some((line) => line.includes("Attempt 1 failed with retryable error: [HTTP 503] Backend unavailable")));
        assert.ok(logs.some((line) => line.includes("Executing retry 1/2 (attempt 2)")));
        assert.ok(logs.some((line) => line.includes("Attempt 2 failed with retryable error: [HTTP 503] Backend unavailable")));
        assert.ok(logs.some((line) => line.includes("Executing retry 2/2 (attempt 3)")));
        assert.ok(logs.some((line) => line.includes("Retry 2 succeeded (operation completed after 3 total attempts)")));
    } finally {
        Math.random = originalRandom;
    }
});
test("discovery rejects oversized, malformed and empty responses", async () => {
    for (const body of [
        "",
        "not-json",
        JSON.stringify({ models: [] }) + " ".repeat(1_048_576),
    ]) {
        const gateway = new ProxyGateway(
            "https://gateway.test",
            async () => "token",
            async () => new Response(body),
        );
        await assert.rejects(gateway.discover({ authenticationTimeoutMs: 500, requestTimeoutMs: 500 }), GatewayError);
    }
});

for (const [
    vendor,
    Provider,
] of [
    [
        "google",
        VertexGoogleProvider,
    ],
    [
        "anthropic",
        VertexAnthropicProvider,
    ],
]) {
    test(`${vendor} cancellation while acquiring credentials returns immediately and sends no late request`, async (t) => {
        const originalFetch = global.fetch;
        let calls = 0;
        global.fetch = async (_url, init) => {
            init.signal.throwIfAborted();
            calls++;
            return Response.json({});
        };
        t.after(() => {
            global.fetch = originalFetch;
        });
        const credentials = deferred(),
            entered = deferred();
        const provider = new Provider();
        provider.initialize(
            "gateway",
            "global",
            undefined,
            new ProxyGateway("https://gateway.test", async () => {
                entered.resolve();
                return credentials.promise;
            }),
        );
        const cancel = cancellation();
        const result = provider.provideLanguageModelChatResponse("model", userMessage(), { tools: [] }, { report() {} }, cancel.token, {}, model("model", vendor));
        await entered.promise;
        cancel.cancel();
        await assert.rejects(result, CancellationError);
        credentials.resolve("token");
        await flush();
        assert.equal(calls, 0);
    });
}
test("token cache automatically refreshes one minute before JWT expiry", async () => {
    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;
    try {
        const auth = new AuthManager({});
        commandResult = jwt({ sub: "first", exp: now / 1000 + 300 });
        const first = await auth.getProxyIdToken();
        commandResult = jwt({ sub: "second" });
        now += 239_000;
        assert.equal(await auth.getProxyIdToken(), first);
        now += 2_000;
        assert.notEqual(await auth.getProxyIdToken(), first);
    } finally {
        Date.now = originalNow;
    }
});
test("resetting proxy mode reinitializes direct providers instead of reusing gateway authentication", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    const h = harness([model("gemini-test")]);
    await h.dispatcher.discoverModelsAndRegion();
    const gateway = h.calls[0][5];
    delete inspections.proxyUrl;
    h.auth.getResolvedAuthOptions = async () => undefined;
    for (const provider of h.dispatcher.activeProviders.values()) provider.pingModel = async () => true;
    h.dispatcher.discoveryStartDelayMs = () => 0;
    h.dispatcher.setProjectId("personal-project");
    await h.dispatcher.discoverModelsAndRegion();
    assert.equal(gateway.signal.aborted, true);
    assert.ok(h.calls.some((c) => c[0] === "initialize" && c[2] === "personal-project" && c[5] === undefined));
});

test("late direct credentials cannot reinitialize providers after switching to the proxy", async (t) => {
    const h = harness([model("gemini-test")]);
    const credentials = deferred(),
        entered = deferred();
    h.auth.getResolvedAuthOptions = async () => {
        entered.resolve();
        return credentials.promise;
    };
    h.dispatcher.setProjectId("direct-project");
    const old = h.dispatcher.discoverModelsAndRegion();
    await entered.promise;
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    h.dispatcher.setProjectId("proxy-project");
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    await h.dispatcher.discoverModelsAndRegion();
    credentials.resolve(undefined);
    await assert.rejects(old, /Configuration changed/);
    assert.ok(h.calls.every((c) => c[0] !== "initialize" || c[2] === "proxy-project"));
    assert.equal((await h.dispatcher.provideLanguageModelChatInformation())[0].id, "gemini-test");
});
test("inference cancellation while initial discovery is pending returns without waiting for its timeout", async () => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const h = harness([model("gemini-test")]);
    const entered = deferred(),
        credentials = deferred();
    h.auth.getProxyIdToken = async () => {
        entered.resolve();
        return credentials.promise;
    };
    const cancel = cancellation();
    const args = [
        [],
        { tools: [] },
        { report() {} },
        cancel.token,
        rootB,
    ];
    const promise = h.dispatcher.infer("gemini-test", ...args);
    await entered.promise;
    cancel.cancel();
    await assert.rejects(promise, CancellationError);
    assert.equal(cancel.listeners.size, 0);
    assert.equal(h.calls.length, 0);
    h.dispatcher.dispose();
    credentials.resolve("token");
    await flush();
});

test("SCM command uses shared inference, target repository and cancellable progress", async (t) => {
    settings.commitMessageModel = "company-gemini";
    const originalWindow = { ...vscode.window };
    const originalGetExtension = vscode.extensions.getExtension;
    t.after(() => {
        Object.assign(vscode.window, originalWindow);
        vscode.extensions.getExtension = originalGetExtension;
    });
    const repo = { rootUri: rootB, state: { indexChanges: [{ uri: { fsPath: "/b/file.ts" } }] }, inputBox: { value: "" }, diffIndexWithHEAD: async () => "+code" };
    vscode.extensions.getExtension = () => ({ isActive: true, exports: { getAPI: () => ({ getRepository: () => repo }) } });
    let errors = 0;
    vscode.window.showErrorMessage = () => errors++;
    const progressCancel = cancellation();
    let progressOptions;
    vscode.window.withProgress = async (options, callback) => {
        progressOptions = options;
        return callback({}, progressCancel.token);
    };
    let count = 0;
    await generateCommitMessage(
        {
            async infer(modelId, _messages, _options, progress, token, resource) {
                count++;
                assert.equal(modelId, "company-gemini");
                assert.equal(resource, rootB);
                assert.equal(token, progressCancel.token);
                progress.report(new TextPart("feat: change"));
            },
        },
        rootB,
    );
    assert.equal(repo.inputBox.value, "feat: change");
    assert.equal(count, 1);
    assert.equal(progressOptions.cancellable, true);
    assert.equal(progressCancel.listeners.size, 0);
    await generateCommitMessage(
        {
            async infer(_modelId, _messages, _options, _progress, token) {
                progressCancel.cancel();
                assert.equal(token.isCancellationRequested, true);
                throw new CancellationError();
            },
        },
        rootB,
    );
    assert.equal(repo.inputBox.value, "feat: change");
    assert.equal(errors, 0);
    assert.equal(progressCancel.listeners.size, 0);
});

test("SCM reports a saved model removed from the proxy catalog without executing another model", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.commitMessageModel = "previously-available-model";
    let remote = [
        model("previously-available-model"),
        model("company-gemini"),
    ];
    const originalFetch = global.fetch;
    global.fetch = async () => Response.json({ candidateModels: remote, regionPriority: ["global"] });
    const originalWindow = { ...vscode.window };
    const originalGetExtension = vscode.extensions.getExtension;
    t.after(() => {
        global.fetch = originalFetch;
        Object.assign(vscode.window, originalWindow);
        vscode.extensions.getExtension = originalGetExtension;
    });
    const h = harness([model("local-only")]);
    await h.dispatcher.discoverModelsAndRegion();
    remote = [model("company-gemini")];
    h.dispatcher.clearModels();
    const repo = {
        rootUri: rootB,
        state: { indexChanges: [{ uri: { fsPath: "/b/file.ts" } }] },
        inputBox: { value: "" },
        diffIndexWithHEAD: async () => "+code",
    };
    vscode.extensions.getExtension = () => ({ isActive: true, exports: { getAPI: () => ({ getRepository: () => repo }) } });
    const errors = [];
    vscode.window.showErrorMessage = (message) => errors.push(message);
    vscode.window.withProgress = async (_options, callback) => callback({}, cancellation().token);
    await generateCommitMessage(h.dispatcher, rootB);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Model not available: previously-available-model/);
    assert.equal(h.calls.filter((call) => call[0] === "infer").length, 0);
    assert.equal(h.records.length, 0);
    assert.equal(settings.commitMessageModel, "previously-available-model");
});

test("proxy catalog takes precedence for all consumers and an empty response never restores local models", async () => {
    const resolver = Object.create(ModelCatalogResolver.prototype);
    resolver.cached = { catalog: { candidateModels: [model("local")], regionPriority: ["global"] }, source: "bundled" };
    const remote = [{ ...model("server-only"), pricing: { input: 3, output: 9, cache_read: 1 } }];
    const catalog = {
        candidateModels: remote,
        regionPriority: [
            "europe-west8",
            "us-east5",
        ],
    };
    resolver.setProxyCatalog(catalog);
    assert.equal(await resolver.getActiveSource(), "proxy");
    assert.deepEqual(await resolver.getEffectiveCatalog(), catalog);
    const tracker = new UsageTrackerService({ globalStorageUri: { fsPath: "/tmp" } }, resolver);
    const tokens = { input: 1_000_000, output: 1_000_000, cache_read: 1_000_000, cache_create: 0, characters: {} };
    assert.equal(await tracker.calculateCost("server-only", tokens), 13);
    resolver.setProxyCatalog({ candidateModels: [], regionPriority: [] });
    assert.deepEqual((await resolver.getEffectiveCatalog()).candidateModels, []);
    assert.equal(await tracker.calculateCost("server-only", tokens, remote[0].pricing), 13);
    resolver.setProxyCatalog(undefined);
    assert.equal(await resolver.getActiveSource(), "bundled");
    assert.equal((await resolver.getEffectiveCatalog()).candidateModels[0].id, "local");
});
test("proxy status bar describes server catalog and personal login without resolving Vertex identity", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const original = vscode.window.createStatusBarItem;
    t.after(() => {
        vscode.window.createStatusBarItem = original;
    });
    const item = { show() {}, dispose() {} };
    vscode.window.createStatusBarItem = () => item;
    const subscribe = () => ({ dispose() {} });
    const bar = new CostStatusBar(
        { getTodayTotalCost: async () => 1.5, onUsageUpdated: subscribe },
        {
            getIdentity: async () => {
                throw new Error("must not resolve Vertex identity");
            },
            getActiveMethod: () => undefined,
            onAuthUpdated: subscribe,
        },
        { getActiveSource: async () => "proxy" },
    );
    await bar.updateStatusBar();
    assert.match(item.text, /\$1.50/);
    assert.match(item.tooltip.value, /Server Catalog/);
    assert.match(item.tooltip.value, /\*\*Project:\*\*/);
    assert.match(item.tooltip.value, /personal gcloud login/);
    bar.dispose();
});

for (const [
    vendor,
    Provider,
] of [
    [
        "google",
        VertexGoogleProvider,
    ],
    [
        "anthropic",
        VertexAnthropicProvider,
    ],
]) {
    test(`${vendor} changing the gateway during streaming aborts the transport without sending further output`, async (t) => {
        const gate = deferred();
        const firstEvent =
            vendor === "google"
                ? geminiEvent({ candidates: [{ content: { parts: [{ text: "first" }] } }] })
                : claudeEvent({ type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 0 } } }) +
                  claudeEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
                  claudeEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "first" } });
        const requests = streamingFetch(
            t,
            [
                firstEvent,
                vendor === "google" ? geminiEvent({}) : claudeEvent({ type: "message_stop" }),
            ],
            gate,
        );
        const gateway = new ProxyGateway("https://gateway.test", async () => "token");
        const provider = new Provider();
        provider.initialize("gateway", "global", undefined, gateway);
        const first = deferred(),
            parts = [];
        const result = provider.provideLanguageModelChatResponse(
            "model",
            userMessage(),
            { tools: [] },
            {
                report(p) {
                    parts.push(p);
                    first.resolve();
                },
            },
            cancellation().token,
            {},
            model("model", vendor),
        );
        await first.promise;
        gateway.dispose();
        gate.resolve();
        await assert.rejects(result, CancellationError);
        assert.equal(requests[0].init.signal.aborted, true);
        assert.equal(requests.length, 1);
        assert.equal(parts.length, 1);
    });
}
test("partial Claude stream failure preserves delivered text and does not restart generation", async (t) => {
    const originalFetch = global.fetch;
    let requests = 0,
        controller;
    const first = deferred();
    const events =
        claudeEvent({ type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 0 } } }) +
        claudeEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
        claudeEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } });
    global.fetch = async () => {
        requests++;
        return new Response(
            new ReadableStream({
                start(c) {
                    controller = c;
                    c.enqueue(new TextEncoder().encode(events));
                },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
        );
    };
    t.after(() => {
        global.fetch = originalFetch;
    });
    const provider = new VertexAnthropicProvider();
    provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
    const parts = [];
    const result = provider.provideLanguageModelChatResponse(
        "claude-test",
        userMessage(),
        { tools: [] },
        {
            report(p) {
                parts.push(p);
                first.resolve();
            },
        },
        cancellation().token,
        {},
        model("claude-test", "anthropic"),
    );
    await first.promise;
    controller.error(new Error("stream broken"));
    await assert.rejects(result);
    assert.equal(parts[0].value, "partial");
    assert.equal(requests, 1);
});

for (const proxy of [
    false,
    true,
]) {
    test(`user label uses the same client identity resolver in ${proxy ? "proxy" : "direct"} mode`, async () => {
        if (proxy) inspections.proxyUrl = { globalValue: "https://gateway.test" };
        settings.enableUserLabel = true;
        let tokenCalls = 0;
        const h = harness([model("gemini-test")], {
            getIdentity: async () => "client@example.com",
            getProxyIdToken: async () => {
                tokenCalls++;
                return jwt({ email: "different@example.com" });
            },
        });
        const labels = await h.dispatcher.resolveRequestLabels(rootB, cancellation().token);
        assert.equal(labels["vscode-vertex-ai-user"], "client_example_com");
        assert.equal(tokenCalls, 0);
    });
}

test("a folder-enabled checkbox resolves the user label even when the startup checkbox is off", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    fakeDiscovery(t, [model("gemini-test")]);
    const original = vscode.workspace.getConfiguration;
    vscode.workspace.getConfiguration = (section, uri) => {
        const config = original(section, uri);
        return { ...config, get: (key, fallback) => (key === "enableUserLabel" ? uri === rootB : config.get(key, fallback)) };
    };
    t.after(() => {
        vscode.workspace.getConfiguration = original;
    });
    const h = harness([model("gemini-test")]);
    await h.dispatcher.discoverModelsAndRegion();
    await h.dispatcher.infer("gemini-test", userMessage(), {}, { report() {} }, cancellation().token, rootB);
    assert.equal(h.calls.at(-1)[7]["vscode-vertex-ai-user"], "developer_example_com");
});

test("an enabled unresolved user label stops before sending an inference request", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableUserLabel = true;
    fakeDiscovery(t, [model("gemini-test")]);
    const h = harness([model("gemini-test")], { getIdentity: async () => undefined });
    await h.dispatcher.discoverModelsAndRegion();
    await assert.rejects(h.dispatcher.provideLanguageModelChatResponse({ id: "gemini-test" }, userMessage(), {}, { report() {} }, cancellation().token), (error) => error.code === "Blocked" && /Local configuration error.*vscode-vertex-ai-user/.test(error.message));
    assert.equal(h.calls.filter((call) => call[0] === "infer").length, 0);
});

for (const [
    status,
    code,
] of [
    [
        400,
        "Blocked",
    ],
    [
        401,
        "NoPermissions",
    ],
    [
        403,
        "NoPermissions",
    ],
    [
        404,
        "NotFound",
    ],
    [
        422,
        "Blocked",
    ],
]) {
    test(`HTTP ${status} reaches VS Code as ${code}, preserving the original status and message`, async (t) => {
        inspections.proxyUrl = { globalValue: "https://gateway.test" };
        fakeDiscovery(t, [model("gemini-test")]);
        const h = harness([model("gemini-test")]);
        await h.dispatcher.discoverModelsAndRegion();
        let attempts = 0;
        h.dispatcher.activeProviders.get("google").provideLanguageModelChatResponse = async () => {
            attempts++;
            throw new GatewayError("Missing required label 'vscode-vertex-ai-user'.", status, "FAILED_PRECONDITION");
        };
        await assert.rejects(h.dispatcher.provideLanguageModelChatResponse({ id: "gemini-test" }, userMessage(), {}, { report() {} }, cancellation().token), (error) => error.name === "LanguageModelError" && error.code === code && error.message.startsWith(`HTTP ${status}: Missing required label`));
        assert.equal(attempts, 1);
    });
}

test("a custom user label remains usable when automatic identity is unavailable", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    settings.enableUserLabel = true;
    settings.userLabelValue = "jan-custom";
    fakeDiscovery(t, [model("gemini-test")]);
    const h = harness([model("gemini-test")], {
        getIdentity: async () => {
            throw Error("identity unavailable");
        },
    });
    await h.dispatcher.discoverModelsAndRegion();
    await h.dispatcher.infer("gemini-test", userMessage(), {}, { report() {} }, cancellation().token);
    assert.equal(h.calls.at(-1)[7]["vscode-vertex-ai-user"], "jan-custom");
});

test("SDK JSON messages preserve proxy policy details and remain non-retryable", () => {
    const { normalizeGatewayError } = require("../out/ProxyGateway.js");
    const error = normalizeGatewayError({
        status: 400,
        message: JSON.stringify({
            error: {
                code: 400,
                message: "Missing required label 'vscode-vertex-ai-user'.",
                status: "FAILED_PRECONDITION",
            },
        }),
    });
    assert.equal(error.status, 400);
    assert.equal(error.policyCode, "FAILED_PRECONDITION");
    assert.equal(error.message, "Missing required label 'vscode-vertex-ai-user'.");
    assert.equal(isRetryableError(error), false);
});

test("proxy network errors include the underlying cause in diagnostics", () => {
    const { normalizeGatewayError } = require("../out/ProxyGateway.js");
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND gateway.test"), { code: "ENOTFOUND" });
    const error = normalizeGatewayError(Object.assign(new Error("fetch failed"), { cause }));

    assert.match(error.message, /fetch failed/);
    assert.match(error.message, /ENOTFOUND: getaddrinfo ENOTFOUND gateway\.test/);
    assert.equal(error.cause, cause);
});

for (const proxy of [
    false,
    true,
]) {
    for (const [
        reason,
        lookup,
    ] of [
        [
            "missing",
            async () => undefined,
        ],
        [
            "empty",
            async () => "  ",
        ],
        [
            "failed",
            async () => {
                throw new Error("lookup failed");
            },
        ],
    ]) {
        test(`${proxy ? "proxy" : "direct"} inference blocks a ${reason} enabled user label before discovery`, async (t) => {
            if (proxy) inspections.proxyUrl = { globalValue: "https://gateway.test" };
            settings.enableUserLabel = true;
            const originalFetch = global.fetch;
            let requests = 0;
            global.fetch = async () => {
                requests++;
                throw Error("no backend may be contacted");
            };
            t.after(() => {
                global.fetch = originalFetch;
            });
            const h = harness([model("gemini-test")], { getIdentity: lookup });
            const args = [
                "gemini-test",
                userMessage(),
                {},
                { report() {} },
                cancellation().token,
                rootB,
            ];
            await assert.rejects(h.dispatcher.infer(...args), (error) => error.code === "Blocked" && /Local configuration error.*vscode-vertex-ai-user.*No request was sent/.test(error.message));
            assert.equal(requests, 0);
            assert.equal(h.calls.length, 0);
            assert.equal(h.records.length, 0);
        });
    }

    test(`${proxy ? "proxy" : "direct"} inference blocks an enabled project label without a workspace`, async (t) => {
        if (proxy) inspections.proxyUrl = { globalValue: "https://gateway.test" };
        settings.enableProjectLabel = true;
        const originalConfiguration = vscode.workspace.getConfiguration;
        vscode.workspace.getConfiguration = (section, uri) => {
            const config = originalConfiguration(section, uri);
            return { ...config, inspect: (key) => (key === "projectLabelValue" ? {} : config.inspect(key)) };
        };
        t.after(() => {
            vscode.workspace.getConfiguration = originalConfiguration;
        });
        const { name, workspaceFolders, getWorkspaceFolder } = vscode.workspace;
        Object.assign(vscode.workspace, { name: undefined, workspaceFolders: undefined, getWorkspaceFolder: () => undefined });
        t.after(() => Object.assign(vscode.workspace, { name, workspaceFolders, getWorkspaceFolder }));
        const originalFetch = global.fetch;
        let requests = 0;
        global.fetch = async () => {
            requests++;
            throw Error("no backend may be contacted");
        };
        t.after(() => {
            global.fetch = originalFetch;
        });
        const h = harness([model("gemini-test")]);
        const args = [
            "gemini-test",
            userMessage(),
            {},
            { report() {} },
            cancellation().token,
            rootB,
        ];
        await assert.rejects(h.dispatcher.infer(...args), (error) => error.code === "Blocked" && /Local configuration error.*vscode-vertex-ai-project/.test(error.message));
        assert.equal(requests, 0);
        assert.equal(h.calls.length, 0);
        assert.equal(h.records.length, 0);
    });

    test(`${proxy ? "proxy" : "direct"} verbose project-label diagnostics block before HTTP and throttle repeated notifications`, async (t) => {
        if (proxy) inspections.proxyUrl = { globalValue: "https://gateway.test" };
        settings.enableProjectLabel = true;
        inspections.enableProjectLabel = { globalValue: true };
        const originalConfiguration = vscode.workspace.getConfiguration;
        vscode.workspace.getConfiguration = (section, uri) => {
            const config = originalConfiguration(section, uri);
            return {
                ...config,
                inspect: (key) => (key === "projectLabelValue" ? { globalValue: "user-scope-ignored" } : config.inspect(key)),
            };
        };
        const originalShowError = vscode.window.showErrorMessage;
        const shownNotifications = [];
        vscode.window.showErrorMessage = (message, ...items) => {
            shownNotifications.push({ message, items });
            return Promise.resolve(items[0]);
        };
        t.after(() => {
            vscode.workspace.getConfiguration = originalConfiguration;
            vscode.window.showErrorMessage = originalShowError;
        });
        const { name, workspaceFolders, getWorkspaceFolder } = vscode.workspace;
        Object.assign(vscode.workspace, { name: undefined, workspaceFolders: undefined, getWorkspaceFolder: () => undefined });
        t.after(() => Object.assign(vscode.workspace, { name, workspaceFolders, getWorkspaceFolder }));
        const originalFetch = global.fetch;
        let requests = 0;
        global.fetch = async () => {
            requests++;
            throw Error("no backend may be contacted");
        };
        t.after(() => {
            global.fetch = originalFetch;
        });
        const h = harness([model("gemini-test")]);
        const args = [
            "gemini-test",
            userMessage(),
            {},
            { report() {} },
            cancellation().token,
            rootB,
        ];
        // First failure: blocks before HTTP, emits verbose diagnostics, shows blocking notification with Show Output.
        await assert.rejects(h.dispatcher.infer(...args), (error) => error.code === "Blocked" && /Local configuration error.*vscode-vertex-ai-project/.test(error.message));
        await Promise.resolve();
        assert.equal(requests, 0);
        assert.equal(shownNotifications.length, 1);
        assert.deepEqual(shownNotifications[0].items, ["Show Output"]);
        assert.deepEqual(loggerShowCalls, [true]);
        const logText = logs.join("\n");
        assert.match(logText, /BLOCKING REQUEST/);
        assert.match(logText, /Why resolution failed for 'vscode-vertex-ai-project'/);
        assert.match(logText, /IGNORED: projectLabelValue only reads workspaceFolder\/workspace scope/);
        assert.match(logText, /Checked strategies:/);
        assert.match(logText, /How to fix:/);

        // Second immediate failure (retry burst): blocks & logs again, suppresses duplicate popup within cooldown.
        await assert.rejects(h.dispatcher.infer(...args), (error) => error.code === "Blocked");
        assert.equal(shownNotifications.length, 1);

        // Resetting warning state (config/workspace change) allows the blocking notification to appear again.
        h.dispatcher.resetMissingLabelWarnings();
        await assert.rejects(h.dispatcher.infer(...args), (error) => error.code === "Blocked");
        assert.equal(shownNotifications.length, 2);
    });

    test(`${proxy ? "proxy" : "direct"} logs workspace override when enableProjectLabel is disabled locally and never leaks user identity in new label logs`, async (t) => {
        if (proxy) {
            inspections.proxyUrl = { globalValue: "https://gateway.test" };
            fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
        }
        settings.enableProjectLabel = false;
        inspections.enableProjectLabel = { globalValue: true, workspaceValue: false };
        settings.enableUserLabel = true;
        settings.userLabelValue = "SECRET_USER_MARKER@example.com";
        inspections.enableUserLabel = { globalValue: true };
        const h = harness([model("gemini-test")], { getResolvedAuthOptions: async () => ({}) });
        if (!proxy) {
            h.dispatcher.activeProviders.get("google").pingModel = async () => true;
        }
        await h.dispatcher.discoverModelsAndRegion();
        logs.length = 0;
        await h.dispatcher.infer("gemini-test", userMessage(), { tools: [] }, { report() {} }, cancellation().token, rootB);
        const logText = logs.join("\n");
        assert.match(logText, /enableProjectLabel=false \(source=workspace; workspace=false, global=true\)/);
        assert.match(logText, /Project label 'vscode-vertex-ai-project' is disabled/);
        assert.equal(logText.toLowerCase().includes("secret_user_marker"), false);
    });
}

test("proxy gateway missing-label 400 logs local setting scope and triggers blocking notification", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    fakeDiscovery(t, [{ id: "gemini-test", vendor: "google" }]);
    settings.enableProjectLabel = false;
    inspections.enableProjectLabel = { globalValue: true, workspaceValue: false };
    const originalShowError = vscode.window.showErrorMessage;
    const shownNotifications = [];
    vscode.window.showErrorMessage = (message, ...items) => {
        shownNotifications.push({ message, items });
        return Promise.resolve(undefined);
    };
    t.after(() => {
        vscode.window.showErrorMessage = originalShowError;
    });
    const h = harness([model("gemini-test")]);
    await h.dispatcher.discoverModelsAndRegion();
    h.dispatcher.activeProviders.get("google").provideLanguageModelChatResponse = async () => {
        throw new GatewayError("Missing required label 'vscode-vertex-ai-project'.", 400, "FAILED_PRECONDITION");
    };
    await assert.rejects(
        h.dispatcher.provideLanguageModelChatResponse({ id: "gemini-test" }, userMessage(), {}, { report() {} }, cancellation().token),
        (error) => error.name === "LanguageModelError" && error.code === "Blocked" && error.message.startsWith("HTTP 400: Missing required label 'vscode-vertex-ai-project'"),
    );
    const logText = logs.join("\n");
    assert.match(logText, /Request rejected by server.*vertexAiChat\.enableProjectLabel.*source=workspace; workspace=false, global=true/);
    assert.equal(shownNotifications.length, 1);
    assert.deepEqual(shownNotifications[0].items, ["Show Output"]);

    // Repeated 400 within cooldown (e.g. Copilot SDK retries) must not spam duplicate notifications even when project label is disabled locally.
    await assert.rejects(h.dispatcher.provideLanguageModelChatResponse({ id: "gemini-test" }, userMessage(), {}, { report() {} }, cancellation().token), (error) => error.name === "LanguageModelError" && error.code === "Blocked");
    assert.equal(shownNotifications.length, 1);
});

for (const changed of [
    "tools",
    "system",
    "history",
    "assistant",
]) {
    test(`Claude continuation drops invalidated thinking when ${changed} changes, before HTTP`, async (t) => {
        const requests = streamingFetch(t, [
            claudeEvent({ type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 0 } } }),
            claudeEvent({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
            claudeEvent({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "signed" } }),
            claudeEvent({ type: "content_block_stop", index: 0 }),
            claudeEvent({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tool-guard", name: "lookup", input: {} } }),
            claudeEvent({ type: "content_block_stop", index: 1 }),
            claudeEvent({ type: "message_stop" }),
        ]);
        const provider = new VertexAnthropicProvider();
        provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
        const first = [
            { role: 0, content: [new TextPart("system")] },
            ...userMessage(),
        ];
        const tools = [{ name: "lookup", description: "original", inputSchema: { type: "object", properties: {} } }];
        const run = (messages, requestTools) => provider.provideLanguageModelChatResponse("claude-sonnet-5-5", messages, { tools: requestTools }, { report() {} }, cancellation().token, {}, { ...model("claude-sonnet-5-5", "anthropic"), effort: { values: ["high"], default: "high" } });
        await run(first, tools);
        const next = [
            ...first,
            { role: 2, content: [new ToolCallPart("tool-guard", "lookup", {})] },
            { role: 1, content: [new ToolResultPart("tool-guard", [new TextPart("done")])] },
        ];
        if (changed === "system") next[0] = { role: 0, content: [new TextPart("different system")] };
        if (changed === "history") next[1] = { role: 1, content: [new TextPart("different user content")] };
        if (changed === "assistant") next[2] = { role: 2, content: [new ToolCallPart("tool-guard", "lookup", { changed: true })] };
        await run(
            next,
            changed === "tools"
                ? [
                      ...tools,
                      { name: "added", description: "new", inputSchema: { type: "object" } },
                  ]
                : tools,
        );
        assert.equal(requests.length, 2);
        const body = requests[1].body;
        assert.ok(body.messages.every((m) => m.content.every((b) => b.type !== "thinking" && b.type !== "redacted_thinking")));
        assert.equal(body.messages[1].content[0].type, "tool_use");
        assert.deepEqual(body.messages[1].content[0].input, changed === "assistant" ? { changed: true } : {});
        assert.equal(body.messages[2].content[0].type, "tool_result");
        assert.equal(body.thinking.type, "adaptive");
    });
}

const { EffortCatalog, resolveEffort } = require("../out/effort/Effort.js");
const enhancedFixture = require("./fixtures/effort-proxy-enhanced.json");

test("proxy effort policies are accepted directly and legacy capability metadata is ignored", () => {
    const basic = require("./fixtures/effort-proxy-basic.json");
    assert.deepEqual(parseProxyCatalog(basic), basic);
    const parsed = parseProxyCatalog(enhancedFixture);
    assert.deepEqual(parsed.candidateModels, enhancedFixture.candidateModels);
    assert.deepEqual(
        new EffortCatalog(parsed.candidateModels).models.map((m) => m.id),
        parsed.candidateModels.map((m) => m.id),
    );
    assert.deepEqual(parsed, enhancedFixture);
    for (const caps of [
        ["effort-v1"],
        ["effort-v2"],
        [
            "effort-v1",
            "effort-v1",
        ],
        "effort-v1",
    ])
        assert.deepEqual(parseProxyCatalog({ ...enhancedFixture, catalogCapabilities: caps }), parsed);
    const invalid = structuredClone(enhancedFixture);
    invalid.candidateModels[0].effort.default = "low";
    assert.throws(() => parseProxyCatalog(invalid), /default must belong/);
    const collision = structuredClone(enhancedFixture);
    collision.candidateModels[0].id = collision.candidateModels[1].id;
    assert.throws(() => parseProxyCatalog(collision), /Duplicate model ID/);
});
test("discovery accepts effort metadata with only authentication and no capability or billing headers", async () => {
    const requests = [];
    const gateway = new ProxyGateway(
        "https://gateway.test/base",
        async () => "personal-token",
        async (url, init) => {
            requests.push({ url, headers: new Headers(init.headers) });
            return Response.json(enhancedFixture);
        },
    );
    assert.deepEqual(await gateway.discover({ authenticationTimeoutMs: 500, requestTimeoutMs: 500 }), enhancedFixture);
    assert.deepEqual(
        [...requests[0].headers],
        [
            [
                "authorization",
                "Bearer personal-token",
            ],
        ],
    );
    assert.equal(requests[0].headers.get("X-Vertex-AI-Catalog-Capabilities"), null);
    assert.equal(requests[0].headers.get("X-Vertex-AI-Labels"), null);
    assert.equal(requests[0].headers.get("x-goog-user-project"), null);
    await gateway.fetch("https://gateway.test/base/v1/request", { headers: { Authorization: "Bearer personal-token" } });
    assert.equal(requests[1].headers.get("X-Vertex-AI-Catalog-Capabilities"), null);
});
test("server-only IDs and restricted policies remain authoritative over saved local preferences", async (t) => {
    inspections.proxyUrl = { globalValue: "https://gateway.test" };
    const originalFetch = global.fetch;
    global.fetch = async () => Response.json(enhancedFixture);
    t.after(() => {
        global.fetch = originalFetch;
    });
    const h = harness([model("local-only")]);
    await h.dispatcher.discoverModelsAndRegion();
    assert.deepEqual(
        (await h.dispatcher.provideLanguageModelChatInformation()).map((m) => m.id),
        enhancedFixture.candidateModels.map((m) => m.id),
    );
    settings.thinkingEffortByModel = { "server-gemini": "low" };
    inspections.thinkingEffortByModel = { globalValue: settings.thinkingEffortByModel };
    await assert.rejects(h.dispatcher.provideLanguageModelChatResponse({ id: "server-gemini" }, userMessage(), {}, { report() {} }, cancellation().token), /not permitted/);
    assert.equal(h.calls.filter((c) => c[0] === "infer").length, 0);
    settings.thinkingEffortByModel = { "server-gemini": "high" };
    inspections.thinkingEffortByModel = { globalValue: settings.thinkingEffortByModel };
    await h.dispatcher.provideLanguageModelChatResponse({ id: "server-gemini" }, userMessage(), {}, { report() {} }, cancellation().token);
    const request = h.calls.find((c) => c[0] === "infer");
    assert.equal(request.at(-1).effort.value, "high");
    assert.equal(request.at(-1).spec.version, "gemini-3.8-flash");
    global.fetch = async () => Response.json({ candidateModels: [], regionPriority: [] });
    await h.dispatcher.discoverModelsAndRegion();
    assert.deepEqual(h.dispatcher.getEffortModelSnapshot().models, []);
    await assert.rejects(h.dispatcher.provideLanguageModelChatResponse({ id: "server-gemini" }, userMessage(), {}, { report() {} }, cancellation().token), /not available/);
});
for (const [
    vendor,
    Provider,
] of [
    [
        "google",
        VertexGoogleProvider,
    ],
    [
        "anthropic",
        VertexAnthropicProvider,
    ],
])
    test(`${vendor} resolved efforts reach native serialized proxy bodies, including named catalog defaults`, async (t) => {
        const requests = streamingFetch(t, vendor === "google" ? [geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] })] : [claudeEvent({ type: "message_stop" })]);
        const spec = require("../src/models.json").candidateModels.find((m) => m.vendor === vendor && m.effort);
        const index = new EffortCatalog([spec]);
        const provider = new Provider();
        provider.initialize("test-project", "global", undefined, new ProxyGateway("https://gateway.test/base", async () => "token"));
        for (const preference of [
            ...spec.effort.values,
            undefined,
        ]) {
            const request = resolveEffort(index, spec.id, preference === undefined ? undefined : { preferences: { [spec.id]: preference }, sourceByModel: {} });
            await provider.provideLanguageModelChatResponse(spec.id, userMessage(), {}, { report() {} }, cancellation().token, {}, request.spec, request);
            const wire = requests.at(-1);
            assert(wire.url.startsWith("https://gateway.test/base/"));
            const expected = request.effort.value;
            if (vendor === "google") assert.equal(wire.body.generationConfig?.thinkingConfig?.thinkingLevel, expected?.toUpperCase());
            else {
                assert.equal(wire.body.output_config?.effort, expected);
                assert.equal(wire.body.thinking?.type, expected ? "adaptive" : undefined);
            }
            assert.equal(new Headers(wire.init.headers).get("X-Vertex-AI-Catalog-Capabilities"), null);
        }
    });
for (const [
    vendor,
    Provider,
] of [
    [
        "google",
        VertexGoogleProvider,
    ],
    [
        "anthropic",
        VertexAnthropicProvider,
    ],
]) {
    test(`${vendor} unnegotiated legacy catalogs serialize their base route and fixed effort`, async (t) => {
        const alias = require("./fixtures/legacy-effort-aliases.json").find((a) => a.vendor === vendor);
        const legacySpec = { ...model(alias.id, vendor, alias.version) };
        const parsed = parseProxyCatalog({ candidateModels: [legacySpec], regionPriority: ["global"] });
        const request = resolveEffort(new EffortCatalog(parsed.candidateModels), alias.id);
        const requests = streamingFetch(t, vendor === "google" ? [geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] })] : [claudeEvent({ type: "message_stop" })]);
        const provider = new Provider();
        provider.initialize("test-project", "global", undefined, new ProxyGateway("https://gateway.test/base", async () => "token"));
        await provider.provideLanguageModelChatResponse(alias.id, userMessage(), {}, { report() {} }, cancellation().token, {}, request.spec, request);
        const wire = requests[0];
        assert(wire.url.includes(`/models/${alias.backend}`));
        assert(!wire.url.includes(alias.version));
        assert.equal(vendor === "google" ? wire.body.generationConfig.thinkingConfig.thinkingLevel : wire.body.output_config.effort, vendor === "google" ? alias.effort.toUpperCase() : alias.effort);
        assert.equal(new Headers(wire.init.headers).get("X-Vertex-AI-Catalog-Capabilities"), null);
        assert.equal(parsed.candidateModels[0].version, alias.version);
    });
}

test("Claude effort change on a tool continuation retains signed and redacted blocks in serialized payload", async (t) => {
    const events = [
        { type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "private", signature: "signed" } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "redacted_thinking", data: "opaque" } },
        { type: "content_block_stop", index: 1 },
        { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "effort-tool", name: "lookup", input: {} } },
        { type: "content_block_stop", index: 2 },
        { type: "message_stop" },
    ];
    const requests = streamingFetch(t, events.map(claudeEvent));
    const spec = require("../src/models.json").candidateModels[0],
        index = new EffortCatalog([spec]);
    const provider = new VertexAnthropicProvider();
    provider.initialize("test-project", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
    const run = async (effort, messages) => {
        const request = resolveEffort(index, spec.id, { preferences: { [spec.id]: effort }, sourceByModel: {} });
        await provider.provideLanguageModelChatResponse(spec.id, messages, {}, { report() {} }, cancellation().token, {}, request.spec, request);
    };
    await run("high", userMessage());
    await run("max", [
        ...userMessage(),
        { role: 2, content: [new ToolCallPart("effort-tool", "lookup", {})] },
        { role: 1, content: [new ToolResultPart("effort-tool", [new TextPart("done")])] },
    ]);
    assert.equal(requests[0].body.output_config.effort, "high");
    assert.equal(requests[1].body.output_config.effort, "max");
    assert.deepEqual(requests[1].body.messages[1].content.slice(0, 2), [
        { type: "thinking", thinking: "private", signature: "signed" },
        { type: "redacted_thinking", data: "opaque" },
    ]);
});
test("Gemini effort change on a tool continuation preserves the thought signature", async (t) => {
    const requests = streamingFetch(t, [geminiEvent({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "lookup", args: {} }, thoughtSignature: "effort-signed" }] } }] })]);
    const base = require("../src/models.json").candidateModels.find((m) => m.id === "gemini-3.8-flash");
    const spec = {
        ...base,
        effort: {
            values: [
                "low",
                "high",
            ],
            default: "high",
        },
    };
    const index = new EffortCatalog([spec]);
    const provider = new VertexGoogleProvider();
    provider.initialize("test-project", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
    const parts = [];
    const run = async (effort, messages) => {
        const request = resolveEffort(index, spec.id, { preferences: { [spec.id]: effort }, sourceByModel: {} });
        await provider.provideLanguageModelChatResponse(
            spec.id,
            messages,
            {},
            {
                report(p) {
                    parts.push(p);
                },
            },
            cancellation().token,
            {},
            request.spec,
            request,
        );
    };
    await run("high", userMessage());
    const call = parts.find((p) => p instanceof ToolCallPart);
    await run("low", [
        ...userMessage(),
        { role: 2, content: [call] },
        { role: 1, content: [new ToolResultPart(call.callId, [new TextPart("done")])] },
    ]);
    assert.equal(requests[0].body.generationConfig.thinkingConfig.thinkingLevel, "HIGH");
    assert.equal(requests[1].body.generationConfig.thinkingConfig.thinkingLevel, "LOW");
    assert.equal(requests[1].body.contents[1].parts[0].thoughtSignature, "effort-signed");
});

for (const modelId of [
    "gemini-3.1-pro-preview",
    "gemini-3-flash-preview",
    "gemini-3.7-flash",
    "gemini-3.8-flash",
    "gemini-4-argon",
    "gemini-4-carbon",
    "gemini-4-neon",
    "gemini-4-hydrogen",
    "gemini-helium",
])
    test(`${modelId} SDK transport preserves tool IDs and reasoning usage without following checkpoints`, async (t) => {
        const requests = streamingFetch(t, [
            geminiEvent({
                candidates: [
                    {
                        content: { role: "model", parts: [{ functionCall: { id: "argon-call-1", name: "lookup", args: { query: "value" } }, thoughtSignature: "argon-signed" }] },
                        finishReason: "CONTINUATION",
                        continuationToken: "checkpoint-token",
                    },
                ],
                usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 2, thoughtsTokenCount: 5, cachedContentTokenCount: 3 },
            }),
        ]);
        const spec = require("../src/models.json").candidateModels.find((m) => m.id === modelId);
        const provider = new VertexGoogleProvider();
        provider.initialize("gateway", "global", undefined, new ProxyGateway("https://gateway.test", async () => "token"));
        const parts = [];
        const run = (messages) =>
            provider.provideLanguageModelChatResponse(
                spec.id,
                messages,
                {},
                {
                    report(p) {
                        parts.push(p);
                    },
                },
                cancellation().token,
                {},
                spec,
            );
        const result = await run(userMessage());
        assert.equal(requests.length, 1);
        assert.ok(requests[0].url.includes(`/v1/projects/gateway/locations/global/publishers/google/models/${modelId}:streamGenerateContent`));
        assert.equal(requests[0].body.generationConfig.maxOutputTokens, 65536);
        assert.deepEqual(requests[0].body.generationConfig.thinkingConfig, { thinkingLevel: spec.effort.default.toUpperCase() });
        assert.equal(requests[0].body.automaticContinuation, undefined);
        assert.equal(requests[0].body.generationConfig.automaticContinuation, undefined);
        assert.deepEqual(result.usage, { input: 6, output: 7, cache_read: 3, cache_create: 0 });
        const call = parts.find((p) => p instanceof ToolCallPart);
        assert.equal(call.callId, "argon-call-1");
        await run([
            ...userMessage(),
            { role: 2, content: [call] },
            { role: 1, content: [new ToolResultPart(call.callId, [new TextPart('{"value":42}')])] },
        ]);
        assert.equal(requests.length, 2);
        assert.deepEqual(requests[1].body.contents[1].parts[0], { functionCall: { id: "argon-call-1", name: "lookup", args: { query: "value" } }, thoughtSignature: "argon-signed" });
        assert.deepEqual(requests[1].body.contents[2].parts[0].functionResponse, { id: "argon-call-1", name: "lookup", response: { value: 42 } });
    });

for (const transport of [
    "direct",
    "proxy",
])
    // Catches a request whose history ends with a model turn: Gemini 4 rejects it as a prefill.
    test(`gemini ${transport} request never ends with a model turn`, async (t) => {
        const requests = streamingFetch(t, [geminiEvent({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] })]);
        const spec = catalog.candidateModels.find((m) => m.id === "gemini-4-carbon");
        const provider = new VertexGoogleProvider();
        const base = initializeOn(provider, transport);
        await provider.provideLanguageModelChatResponse(
            spec.id,
            [
                ...userMessage(),
                { role: 2, content: [new TextPart("earlier answer")] },
            ],
            {},
            { report() {} },
            cancellation().token,
            {},
            spec,
        );
        assert.equal(requests.length, 1);
        assert.ok(requests[0].url.startsWith(base), requests[0].url);
        assert.ok(requests[0].url.includes(`/publishers/google/models/${spec.id}:streamGenerateContent`));
        const roles = requests[0].body.contents.map((content) => content.role);
        assert.deepEqual(roles, [
            "user",
            "model",
            "user",
        ]);
        assert.deepEqual(requests[0].body.contents[1].parts, [{ text: "earlier answer" }]);
    });

test("malformed local definitions are excluded at ingestion without falling through to User/bundle", async (t) => {
    const resolver = Object.create(ModelCatalogResolver.prototype);
    resolver.cached = null;
    resolver.lastErroredPath = null;
    resolver.logger = { log() {} };
    const ws = { fsPath: "/test/.vscode/models.json" },
        userUri = { fsPath: "/test/user/models.json" };
    resolver.userCatalogUri = userUri;
    resolver.getWorkspaceCatalogUri = () => ws;
    const bad = structuredClone(enhancedFixture.candidateModels[0]);
    const good = model("local-healthy"),
        fallback = model("user-fallback");
    let content = JSON.stringify({
        candidateModels: [
            bad,
            good,
        ],
        regionPriority: ["global"],
    });
    const previousFs = vscode.workspace.fs;
    vscode.workspace.fs = { readFile: async (uri) => Buffer.from(uri === ws ? content : JSON.stringify({ candidateModels: [fallback], regionPriority: ["global"] })) };
    t.after(() => (vscode.workspace.fs = previousFs));
    for (const mutate of [
        (m) => (m.effort.values = "high"),
        (m) => delete m.pricing,
        (m) => (m.capabilities.imageInput = "yes"),
    ]) {
        const malformed = structuredClone(bad);
        mutate(malformed);
        content = JSON.stringify({
            candidateModels: [
                malformed,
                good,
            ],
            regionPriority: ["global"],
        });
        resolver.invalidateCache();
        assert.deepEqual((await resolver.getEffectiveCatalog()).candidateModels, [good]);
        assert.equal(await resolver.getActiveSource(), "workspace");
    }
    bad.effort.values = [];
    content = JSON.stringify({ candidateModels: [bad], regionPriority: ["global"] });
    resolver.invalidateCache();
    assert.deepEqual((await resolver.getEffectiveCatalog()).candidateModels, []);
    assert.equal(await resolver.getActiveSource(), "workspace");
    content = "{invalid JSON";
    resolver.invalidateCache();
    assert.equal((await resolver.getEffectiveCatalog()).candidateModels[0].id, "user-fallback");
    assert.equal(await resolver.getActiveSource(), "user");
});
