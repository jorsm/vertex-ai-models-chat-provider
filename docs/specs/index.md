# Specs

Plans, designs and decisions for this repo. Read this list before changing code, and open every spec whose `code` paths include files you will touch. Rules for writing and approving specs are in [0001](0001-repo-harness.md#d1-specs-system); new specs start from [`_template.md`](_template.md).

Newest first.

| ID                                    | Title                 | Status      | Governs                                                                                                                       | Description                                                                                                      |
| ------------------------------------- | --------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [0005](0005-remote-model-catalog.md)  | Remote model catalog  | implemented | `package.json`, `src/ModelCatalogResolver.ts`, `src/VertexChatModelDispatcher.ts`, `src/CostStatusBar.ts`, `src/extension.ts` | Fetch the default model catalog from GitHub raw on a configurable branch (default main) and fall back to bundled |
| [0002](0002-known-defects-backlog.md) | Known defects backlog | accepted    | `src/VertexChatModelDispatcher.ts`, `src/providers/`, `src/ProxyGateway.ts`, `src/utils/retry.ts`, `src/models.json`          | Unintended direct/proxy divergences and code defects, to be fixed one per PR after the 0001 harness exists       |
| [0001](0001-repo-harness.md)          | Repo harness          | accepted    | `AGENTS.md`, `docs/specs/`, `.github/`, `.claude/`, `.husky/`, `package.json`, `test/`                                        | Specs, PR workflow, agent instructions, behavior gate, docs reset and the transport parity suite                 |
