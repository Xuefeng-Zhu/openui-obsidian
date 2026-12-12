# OpenUI Lang conformance

Run the unit tests with `npm test`. The desktop test has separate [setup instructions](README.md#development). Unverified rows link to related tests that cover part of the check.

| Check | Status | Tests |
| --- | --- | --- |
| C1 · OpenUI 1.0 fixtures | Pass | [Programs](tests/conformance/program.test.ts) and [mounted interactions](tests/conformance/interactions.test.ts) |
| C2 · Scoped signup submission | Unverified | [Native form validation](tests/validation.test.ts) |
| C6 · Rejected and omitted actions | Unverified | [Action interactions](tests/conformance/interactions.test.ts) |
| C15 · Final parsing across chunk boundaries | Unverified | [Stream and batch parsing](tests/program.test.ts) |
| C17 · Visible progress before completion | Unverified | [Native streaming reconciliation](tests/streaming.test.ts) |
| C24 · Decoded deltas and interrupted streams | Pass | [Chat pane tests for clean completion, error, Stop and content replacement](tests/plugin.test.ts) |
| C26 · Scalar children and explicit nulls | Unverified | [Gallery and slider rendering](tests/components.test.ts) |
| H1 · Native widgets | Unverified | [Nullable tags, thumbnails and slider edits](tests/streaming.test.ts) and [Obsidian desktop interactions](tests/desktop.mjs) |
| H2 · Library, extensions and setup failure | Unverified | [Component name validation, registration and render recovery](tests/plugin.test.ts) |
| H3 · CI error detection | Pass | [Exit status and output probes](tests/ci.test.ts) and [nullable content](tests/streaming.test.ts) |
| H4 · Install to demo | Unverified | [Blank vault installation, Hello and offline Project tracker](tests/desktop.mjs) |
