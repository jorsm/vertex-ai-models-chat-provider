const assert = require("node:assert/strict");
const test = require("node:test");

const catalog = require("../src/models.json");
const { EffortCatalog } = require("../out/effort/Effort.js");

// Global rates with the 5-minute cache write; none of these models has a long-context tier.
for (const [
    id,
    displayName,
    pricing,
    effortDefault,
] of [
    [
        "claude-opus-5-6",
        "Claude Opus 5.6",
        { input: 4, output: 20, cache_read: 0.2, cache_create: 5 },
        "medium",
    ],
    [
        "claude-sonnet-5-6",
        "Claude Sonnet 5.6",
        { input: 2, output: 10, cache_read: 0.1, cache_create: 2.5 },
        "medium",
    ],
    [
        "claude-fable-5-2",
        "Claude Fable 5.2",
        { input: 8, output: 40, cache_read: 0.2, cache_create: 10 },
        "high",
    ],
]) {
    // Catches an entry with the wrong backend ID, limits, effort levels or Vertex rate card.
    test(`${id} matches its Vertex model card and partner-model pricing`, () => {
        const model = new EffortCatalog(catalog.candidateModels).get(id);
        assert.equal(model.vendor, "anthropic");
        assert.equal(model.version, id);
        assert.equal(model.displayName, displayName);
        assert.equal(model.maxInputTokens, 1000000);
        assert.equal(model.maxOutputTokens, 128000);
        assert.deepEqual(model.capabilities, { imageInput: true, toolCalling: true });
        assert.deepEqual(model.effort, {
            values: [
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
            ],
            default: effortDefault,
        });
        assert.deepEqual(model.pricing, pricing);
    });
}
