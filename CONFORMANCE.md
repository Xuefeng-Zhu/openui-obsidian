# OpenUI Lang conformance

Run the unit tests with `npm test`. The desktop test has separate [setup instructions](README.md#development). A pass reflects the cases covered by the linked tests.

| Check | Status | Tests |
| --- | --- | --- |
| C1 · OpenUI 1.0 fixtures | Pass | [Programs](tests/conformance/program.test.ts) and [mounted interactions](tests/conformance/interactions.test.ts) |
| C2 · Scoped signup submission | Pass | [Native form validation](tests/validation.test.ts) |
| C3 · Submission intent | Pass | [Button variants and mutation retries](tests/validation.test.ts) |
| C4 · Bound page fields | Pass | [Page and named form payloads](tests/validation.test.ts) |
| C6 · Rejected and omitted actions | Pass | [Action interactions](tests/conformance/interactions.test.ts) |
| C15 · Final parsing across chunk boundaries | Pass | [Stream and batch parsing](tests/program.test.ts) |
| C16 · Pending redefinitions | Pass | [Mounted completion and dependent defaults](tests/program.test.ts) |
| C17 · Visible progress before completion | Pass | [Native streaming reconciliation](tests/streaming.test.ts) |
| C24 · Decoded deltas and interrupted streams | Pass | [Chat pane tests for clean completion, error, Stop and content replacement](tests/plugin.test.ts) |
| C26 · Scalar children and explicit nulls | Pass | [Gallery and slider rendering](tests/components.test.ts) and [null entries in native controls](tests/streaming.test.ts) |
| Incremental edits and tool dependencies | Pass | [Manual and generated patches](tests/patch.test.ts) |
| Query defaults, refreshes and deferred reads | Pass | [Query lifecycle and retry](tests/queries.test.ts) |
| Expression arrays, member access and nested iterators | Pass | [Built-in functions](tests/builtins.test.ts) and [state and tool arguments](tests/queries.test.ts) |
| State restoration and diagnostic resets | Pass | [Renderer updates](tests/streaming.test.ts) and [Live Preview replacement, patch, undo and runtime errors](tests/plugin.test.ts) |
| H1 · Native widgets | Pass | [Nullable tags, thumbnails and slider edits](tests/streaming.test.ts) and [Obsidian desktop interactions](tests/desktop.mjs) |
| H2 · Library, extensions and setup failure | Pass | [Component name validation, registration and render recovery](tests/plugin.test.ts) |
| H3 · CI error detection | Pass | [Exit status and output probes](tests/ci.test.ts) and [nullable content](tests/streaming.test.ts) |
| H4 · Install to demo | Pass | [Blank vault installation, Hello and offline Project tracker](tests/desktop.mjs) |
| H5 · Host delivery | Pass | [SSE decoding](tests/llm.test.ts) and [chat completion and retry](tests/plugin.test.ts) |
