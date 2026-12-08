# UI translation scripts

Scripts for operators who translate the n8n editor. n8n ships English text only.

## List the strings to translate for canvas-only mode

`extract-canvas-only-keys.mjs` reads the English catalog of the editor (`en.json`) and prints
only the strings that a user can see when n8n runs with `N8N_CANVAS_ONLY=true`. The full catalog
has more than 13,000 strings. The output has about a third of them.

### Run the script

You need Node.js 24 or later and Git. The script has no dependencies, so `pnpm install` is not
necessary.

1. Get the n8n source code at the version of your instance:

   ```bash
   git clone --depth 1 --branch n8n@<your n8n version> https://github.com/n8n-io/n8n.git
   cd n8n
   ```

2. Run the script with the English catalog of this version:

   ```bash
   node scripts/i18n/extract-canvas-only-keys.mjs \
     packages/frontend/@n8n/i18n/src/locales/en.json > ui.en.json
   ```

The script analyzes the source code of the checkout. Use the checkout of the version that your
instance runs. A different version gives a different list.

### Output

- **stdout**: a JSON object with each key to translate and its English text, in the order of
  `en.json`. Use it as the base of `ui.json` in a language folder. Translate the values. Do not
  change the keys.
- **stderr**: the number of keys in the output and in the input, and a list of warnings.

The English values keep the message syntax of the editor, for example `{count}` placeholders,
`|` plural forms and `@:key` links. Keep this syntax in your translations.

### Warnings

Each warning gives the file and the line of the source code. The warning
`skip path does not exist` gives the path from the config file instead.

| Warning | Meaning |
|---|---|
| `cannot resolve the key of baseText(…)` | The code builds the key at run time from a variable. The script cannot know the key. Most of these keys are in the output already, because another part of the code names them |
| `cannot resolve the modal of openModal(…)` | The code opens a modal from a variable. The script cannot know which modal |
| `key "…" is not in the input` | The code uses a key that `en.json` does not have |
| `skip path does not exist` | An entry of the skip list in `canvas-only.config.json` does not exist. The list needs an update |

### Limits

- **The output has more strings than necessary.** The script keeps each string of each file that
  the canvas can load, also when a condition in the file hides the string in canvas-only mode. So
  you translate some strings that your users never see.
- **The script can miss a string** that the code builds from a variable, or a modal that the code
  opens from a variable. The warnings show these places. A missed string shows in English.
- **Node text is not in the output.** Node names, parameters and descriptions come from the node
  files, not from `en.json`.
- **Text of the design system is not in the output.** Buttons, dialogs and form messages of the
  shared UI components have their own catalog.
- **Error messages of the backend are not in the output.**

### How it works

The script starts at the entry points of the canvas and the error pages, and follows each import.
It reads each string in each file that it reaches. Each string that is a key of `en.json` goes in
the output. Then it adds the keys that the included keys link to with `@:key`.

`canvas-only.config.json` controls the walk:

| Field | Purpose |
|---|---|
| `entries` | The files where the walk starts |
| `packageRoots` | The workspace packages that the walk can enter. Other packages have no editor strings |
| `modals` | Where the script finds each modal: `Modals.vue`, its lazy loaders, and the files that register modals with a `key` and a `component`. A modal enters the walk only when a reached file opens it with `openModal(KEY)` or `openModalWithData({ name: KEY })` |
| `extraModals` | Modal keys to add by hand, for a modal that the code opens from a variable |
| `deadEnds` | Files whose strings count, but whose imports the walk does not follow. The router imports each page of the app |
| `skip` | Files that canvas-only mode hides. The walk does not read them or follow their imports. Each entry gives the reason |

When a change to the editor hides a component in canvas-only mode, add the component to `skip`.

### Tests

```bash
node --test scripts/i18n/*.test.mjs
```
