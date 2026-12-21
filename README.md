# OpenUI for Obsidian

Render interactive [OpenUI Lang](https://github.com/thesysdev/openui) blocks inside Obsidian notes. The plugin uses native controls, Obsidian theme variables, and the official Lang Core parser and runtime.

![Obsidian Reading view with an interactive OpenUI task dashboard](docs/screenshots/reading-view.png)

See the [reading list in Live Preview](docs/screenshots/live-preview.png), [chat mid-stream](docs/screenshots/live-chat.png), [form validation](docs/screenshots/form-validation.png), [query error and Retry](docs/screenshots/query-retry.png), and [dark theme](docs/screenshots/dark-theme.png). The captures use Obsidian 1.15.1 on ARM64.

## Install from source

Use Node.js 22 and npm to build the plugin for Obsidian 1.5.0 or later. The build bundles Lang Core, Zod and the replay programs. Obsidian supplies its API and CodeMirror.

```sh
npm ci
npm run build
```

Create `<vault>/.obsidian/plugins/openui/` and copy `main.js`, `manifest.json`, and `styles.css` into it. Reload Obsidian.

Open **Settings → Community plugins**, choose **Turn on community plugins**, and accept the trust prompt if Obsidian displays it. Enable **OpenUI** in the installed plugins list.

## Hello in a blank vault

After building, run `node scripts/create-demo-vault.mjs`. It prints the path to a new temporary folder containing only the three release files under `.obsidian/plugins/openui/`. In Obsidian, choose **Open folder as vault**, select that folder and enable OpenUI as above. Create a note called **Hello**, paste this block and switch to Reading view. You should see **Hello** as rendered text.

````markdown
```openui
root = Stack([TextContent("Hello")])
```
````

## Examples

The [`examples/`](examples) folder holds four complete blocks: a task dashboard, a reading list, a project tracker with a validated form, and a tag explorer. Paste one inside an `openui` code fence in any note.

## Quickstart

Paste this fenced block into a note and open Reading view or Live Preview.

````markdown
```openui
root = Stack([total, controls])
$count = 0
total = TextContent("Count: " + $count)
controls = Buttons([Button("Add one", @Set($count, $count + 1)), Button("Reset", @Reset($count), "secondary")])
```
````

Changes to `$state` are saved per block. Run **OpenUI: Reset OpenUI state in current note** from the command palette to restore the note's block defaults. If a block has diagnostics, expand its **OpenUI diagnostic** summary beneath the rendered content.

### Edit a rendered block

Place your cursor inside an existing `openui` fence in the note editor.

- **OpenUI: Apply patch to OpenUI block** accepts OpenUI §7 statements. Use `total = TextContent("Updated total")` to replace the named statement in the example above.
- **OpenUI: Edit OpenUI block with a prompt** sends the current program and your requested change to the configured provider. OpenUI buffers the patch and applies the completed edit in one undo step. Live Preview may show the fence source while your cursor is inside it. Move the cursor outside the fence to see the controls again.

Use **OpenUI: Cancel stream into note** to discard a pending generated patch. Changing its target fence in the editor also cancels it.

## Generate OpenUI

1. Open **Settings → OpenUI**. Set the provider's base URL, API key and model. The defaults target Nebius Token Factory at `https://api.tokenfactory.nebius.com/v1` with `Qwen/Qwen3-30B-A3B-Instruct-2507`. The password field saves the key in this vault's OpenUI plugin data.
2. Use the ribbon button or **OpenUI: Open chat**. Enter a prompt and choose **Send** or press Ctrl+Enter or Cmd+Enter. Use **Stop** to keep the partial response, **Copy source** for the OpenUI program or **Insert into note** to add it at the cursor. Keep the target note in Live Preview or Source mode when inserting.
3. To generate into a note directly, place the cursor in an editing view and run **OpenUI: Ask into current note**. The plugin inserts a closed fence, updates it in batches and renders it in Live Preview or Reading view. **OpenUI: Cancel stream into note** keeps the partial block. An intact generated block is one CodeMirror undo step.

The transport uses `fetch()` and its response stream on desktop and mobile. Obsidian's `requestUrl()` exposes a buffered response, so it cannot render incoming tokens. The configured endpoint must allow CORS requests from Obsidian. [Obsidian requestUrl API](https://docs.obsidian.md/Reference/TypeScript%20API/requestUrl)

You can adjust temperature, max tokens and render throttle in the settings tab. The default throttle is 80 ms. Set it to 0 for immediate updates. **Persist state** is on by default. Turning it off skips loading and saving a block's state while it is off.

Editing a block's code in Obsidian keeps its saved `$state`. To give a block a permanent identity across external edits and reordering, put `%% openui-id: my-block %%` on the line immediately after the closing fence. Use a different ID for each block in the note, with letters, digits, hyphens or underscores. If the block already has saved state, add the marker and reopen the note so the plugin can migrate the saved values. Blocks without a unique marker use their code and occurrence in the note to restore saved state when opened.

Each request includes a Lang Core system prompt generated from the active library. Run **OpenUI: Show system prompt** to inspect or copy it. The view updates when a plugin registers or removes a component, action or tool.

Click an `@ToAssistant` action in a note or chat answer to send a follow-up. The action sends its message, the block source, source note path, current state and form values to the configured provider. Chat follow-ups include only completed exchanges. **Stop** keeps the partial answer visible in the pane. A note action opens the chat pane if needed.

## Vault tools

| Query tool | Result |
| --- | --- |
| `search_notes(query, limit?)` | Matching paths, titles, excerpts and frontmatter. A `#tag` query includes subtags. |
| `read_note(path)` | The note path and Markdown source. |
| `get_frontmatter(path)` | The note's frontmatter properties. |
| `list_tasks(path?, query?, status?)` | Matching tasks with path, one-based line, text and completion state. Status can be `open`, `done` or `all`. |
| `recent_notes(limit?)` | Recently modified Markdown notes. |
| `list_tags()` | Inline and frontmatter tags with per-note counts. |

The mutation tools are `create_note(path, content)`, `append_to_note(path, text)`, `set_frontmatter(path, key, value)` and `toggle_task(path, line)`. Paths are vault-relative Markdown paths with a `.md` extension. The parent folder must already exist when creating a note.

**Confirm before vault writes** is on by default. The dialog shows the operation and target path. Choose **Confirm write** to proceed or **Cancel** to skip the write. If the note at that path is replaced while the dialog is open, OpenUI reports an error. Vault tools run locally. Queries refresh when their inputs or vault data change and keep the previous result visible during a refresh. If a query or mutation fails, use its inline **Retry** button.

In a program, use `Query("list_tasks", {status: "open"}, [])` to read data. Declare a write with `Mutation("create_note", {path: $path, content: $body})` and use `@Run` in a button to run it.

## Replay without an API key

Run **OpenUI: Open replay gallery** and play an example. The gallery contains a task dashboard, a reading list for notes tagged `#reading`, a project tracker and a tag explorer. Each recording uses the current vault as its data source and displays **Replay — recorded stream, no model call**.

To add a replay directly to a note, use a recording ID in an `openui-stream` fence.

````markdown
```openui-stream
task-dashboard
```
````

The IDs, source programs and chunk timing are in [examples](examples).

### Try the project tracker offline

In the blank vault, paste this block into a second note and switch to Reading view. Leave the provider settings empty.

````markdown
```openui-stream
project-tracker
```
````

Watch **Project tracker** appear while the replay is streaming. When it finishes, enter `Launch plan.md` in **Note path** and `Plan the release` in **Summary**. Click **Create project**, check the path and choose **Confirm write**. The table should refresh automatically with **Launch plan** and its path. Open `Launch plan.md` to verify that it contains `#project` and your summary.

## Plugin API

Once OpenUI is loaded, its instance exposes `app.plugins.plugins.openui.api`. Components and actions join the active parser library and system prompt. Tool definitions join the registry used by `Query` and `Mutation` and appear in the prompt with their input schema. Each registration returns an idempotent disposer that removes the entry from the active library and prompt. The source exports the `OpenUIApi` TypeScript type.

This example uses Zod v4 and registers each disposer with the consuming plugin's lifecycle.

```js
import { Notice, Plugin } from "obsidian";
import { z } from "zod/v4";

export default class GreetingPlugin extends Plugin {
  onload() {
    const api = this.app.plugins.plugins.openui?.api;
    if (!api) return;

    this.register(api.registerComponent("GreetingCard", {
      props: z.object({ heading: z.string(), children: z.array(z.unknown()) }),
      description: "A heading followed by child components. Use inside Stack.",
      render(ctx, props, children) {
        const heading = ctx.el.querySelector("h3") ?? ctx.el.createEl("h3");
        heading.setText(props.heading ?? "");
        const body = ctx.el.querySelector("section") ?? ctx.el.createEl("section");
        children(body);
      },
    }));

    this.register(api.registerAction("ShowGreeting", ({ params }) => {
      new Notice(String(params.message));
    }, {
      schema: z.object({ message: z.string() }),
      description: "Display the message in an Obsidian notice.",
    }));

    this.register(api.registerTool("example_greeting", {
      schema: z.object({ name: z.string() }),
      output: z.object({ message: z.string() }),
      description: "Build a greeting for a name.",
      kind: "query",
      run({ name }) {
        return { message: "Hello, " + name };
      },
    }));
  }
}
```

The component render callback receives a retained DOM element. Reuse its child elements across updates and call `children(container, value?)` to reconcile an OpenUI slot. The default slot value is `props.children`. During streaming, props can still be arriving.

Use `ctx.bindField(props.name, props.value)` on each render to read a field's `value` and call its `setValue(next)` from a change handler. To accept a reactive binding, wrap the prop schema with `api.reactive(z.string())`. If your plugin bundles its own Lang Core and uses its own `reactive()`, supply the prop names as `bindingProps: ["value"]` in the component registration. Lang Core keeps those marks private to each bundle, so the names let the host apply the same marks to its schema and prompt. An unbound field reads and writes in its nearest form. A custom button can call `ctx.dispatchAction(label, props.action)` to dispatch with that form's values. Like a primary button, it validates the form before an action that sends to the assistant or runs a mutation. Pass `{ submit: false }` to skip validation for sends; mutations always validate.

Action handlers receive the Lang Core event and a context with the Obsidian app, source path and state. The optional third argument describes the action and defines its positional parameters in Zod schema order.

Register a pure function with a Zod v4 parameter object and an optional return schema. Parameter order in the schema determines argument order in OpenUI Lang.

```ts
this.register(api.registerFunction("Percent", {
  params: z.object({ part: z.number(), total: z.number().positive().default(100) }),
  returns: z.string(),
  description: "Format part divided by total as a percentage.",
  fn: ({ part, total }) => Math.round(100 * part / total) + "%",
}));
```

Use `TextContent(@Percent(3, 4))` to display `75%`. The evaluator applies defaults and returns `null` for invalid arguments, invalid results, or a thrown error. Disposing the registration updates open blocks and the system prompt.

A tool's Zod v4 `schema` validates its arguments before `run` executes. The optional `output` schema describes the result in the prompt. Use `kind: "query"` for reads and `kind: "mutation"` for side effects. Extension mutations handle their own confirmation prompts.

With both plugins enabled, add this block to a note to try the registrations.

````markdown
```openui
root = Stack([GreetingCard(greeting.message, [hello])])
greeting = Query("example_greeting", {name: "Obsidian"}, {message: ""})
hello = Button("Show greeting", @ShowGreeting(greeting.message))
```
````

## Development

See [OpenUI Lang conformance](CONFORMANCE.md) for check results and tests.

```sh
npm run typecheck
npm test
npm run build
node scripts/verify-release.mjs
```

To check the release in Obsidian after building, use a Linux desktop session with Obsidian installed. Close Obsidian first and set `OBSIDIAN_BIN` to the full path of the Electron executable for Obsidian. The test uses Playwright with a temporary profile, enables OpenUI only in its test vault and removes the profile and vault afterward. It needs no provider credentials.

```sh
OBSIDIAN_BIN=/opt/Obsidian/obsidian node --test tests/desktop.mjs
```

On Linux, install Chromium and its system dependencies before running the browser checks.

```sh
npx playwright install --with-deps chromium
npm run test:browser
```

On macOS and Windows, run `npx playwright install chromium` before `npm run test:browser`.

Run `npm run smoke:live` to check streaming and batch parser parity against Nebius. It reads `NEBIUS_API_KEY` from the environment and skips when it is absent. Set `NEBIUS_MODEL` to override the default model. If the environment routes HTTPS through a proxy, run `NODE_USE_ENV_PROXY=1 npm run smoke:live`.

For desktop testing on a VM with an authenticated HTTPS proxy, run `NODE_USE_ENV_PROXY=1 node scripts/dev-relay.mjs` with `NEBIUS_API_KEY` in the relay process environment. Set OpenUI's base URL to `http://127.0.0.1:8787/v1` and leave the vault's API key field blank. `scripts/seed-demo-vault.mjs` creates the sample vault and `scripts/capture-demo.mjs` drives the desktop captures over the Chrome DevTools Protocol.

CI runs the DOM and Chromium suites and uploads `main.js`. The release workflow checks version tags and creates a draft with `main.js`, `manifest.json`, and `styles.css`.

## License

MIT, see [LICENSE](LICENSE). Third-party material keeps its upstream license; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
