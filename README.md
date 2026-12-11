# OpenUI for Obsidian

Render interactive [OpenUI Lang](https://github.com/thesysdev/openui) blocks inside Obsidian notes. The plugin uses native controls, Obsidian theme variables, and the official Lang Core parser and runtime.

## Install from source

Use Node.js 22 and npm to build the plugin.

```sh
npm ci
npm run build
```

Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/openui/`. Reload Obsidian and enable **OpenUI** in **Settings → Community plugins**.

## Use in a note

Paste this fenced block into a note and open Reading view.

````markdown
```openui
root = Stack([total, controls])
$count = 0
total = TextContent("Count: " + $count)
controls = Buttons([Button("Add one", @Set($count, $count + 1)), Button("Reset", @Reset($count), "secondary")])
```
````

Changes to `$state` are saved per block. Run **OpenUI: Reset OpenUI state in current note** from the command palette to restore the note's block defaults. If a block has diagnostics, expand its **OpenUI diagnostic** summary beneath the rendered content.

## Development

```sh
npm run typecheck
npm test
```

See [NOTES.md](NOTES.md) for the Phase 1 status and [PLAN.md](PLAN.md) for the planned chat and vault integrations.
