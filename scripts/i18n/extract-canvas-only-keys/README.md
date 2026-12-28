# List the strings to translate for canvas-only mode

`extract-canvas-only-keys.mjs` reads the English catalog of the editor (`en.json`) and prints
only the strings that a user can see when n8n runs with `N8N_CANVAS_ONLY=true`.

## Run the script

You need Node.js 24 or later and Git.

1. Get the n8n source code at the version of your instance:

   ```bash
   git clone --depth 1 --branch n8n@<your n8n version> https://github.com/n8n-io/n8n.git
   cd n8n
   ```

2. Run the script with the English catalog of this version:

   ```bash
   node scripts/i18n/extract-canvas-only-keys/extract-canvas-only-keys.mjs \
     packages/frontend/@n8n/i18n/src/locales/en.json > ui.en.json
   ```

The script analyzes the source code of the checkout. Use the checkout of the version that your
instance runs. A different version gives a different list.

## Output

- **stdout**: a JSON object with each key to translate and its English text, in the order of
  `en.json`. After these keys, the object has all the texts of the design system, such as
  buttons, dialogs and form messages, with the `designSystem.` prefix. Use the object as the base
  of `ui.json` in a language folder. Translate the values. Do not change the keys.
- **stderr**: the number of keys in the output and in the input, and the number of design-system
  keys.

The English values keep the message syntax of the editor, for example `{count}` placeholders,
`|` plural forms and `@:key` links. Keep this syntax in your translations.

`en.json` has some groups of shared texts, such as `_reusableBaseText`. The output gives each text
of a group as one key with dots, for example `_reusableBaseText.cancel`. You can use this key as it
is in your `ui.json`.

The script reads the design-system texts from
`packages/frontend/@n8n/design-system/src/locale/lang/en.ts`. It does not find which of these
texts a user can see, so the output has all of them.

## Limits

- The output has more strings than necessary. Your users do not see all of them.
- A string can be missing from the output when the code builds its key while it runs. Your users
  then see this string in English. To translate it, copy its key from `en.json` into `ui.json`.
  `ui.json` can contain any key of `en.json`.
- Node text is not in the output. Node names, parameters and descriptions come from the node
  files, not from `en.json`.

## How it works

1. The script starts with a few files that a canvas-only user sees, such as the canvas, the
   executions and evaluations tabs, and the error pages.
2. It reads each file, then the files that it imports, and so on.
3. It does not read the files that canvas-only mode hides, such as the sidebar.
4. When a file opens a modal, it also reads the files of the modal.
5. It keeps each key of `en.json` that a text in quotes in these files names.
6. It keeps the keys that the kept values link to with `@:key`.

`canvas-only.config.json` controls the steps:

| Field | Purpose |
|---|---|
| `entries` | The files to start with |
| `packageRoots` | The workspace packages that the script can read. Other packages have no editor strings |
| `modals` | The files that list the modals: `Modals.vue`, its lazy loaders, and the files with `{ key, component }` modal entries. The script reads a modal only when a file opens it with `openModal(KEY)` or `openModalWithData({ name: KEY })` |
| `extraModals` | Modal keys to add by hand, for a modal that the code opens from a variable |
| `doNotFollowImports` | Files to read without the files that they import. The router imports each page of the app |
| `skip` | Files or folders to leave out, such as the parts that canvas-only mode hides. An entry can be a file, a folder or a pattern, with paths from the root of the repository, for example `packages/frontend/editor-ui/src/features/agents`. The script does not read them or the files that only they import. Each entry gives the reason |

When a change to the editor hides a component in canvas-only mode, add the component to `skip`.

## Warnings

With `--warnings`, the script also prints on stderr the places where it cannot follow the code:

```bash
node scripts/i18n/extract-canvas-only-keys/extract-canvas-only-keys.mjs --warnings \
  packages/frontend/@n8n/i18n/src/locales/en.json > ui.en.json
```

Each warning gives the file and the line of the source code. The warning
`skip path does not exist` gives the path from the config file instead.

| Warning | Meaning |
|---|---|
| `cannot resolve the key of baseText(…)` | The code builds the key at run time from a variable. The script cannot know the key. Most of these keys are in the output already, because another part of the code names them |
| `cannot resolve the modal of openModal(…)` | The code opens a modal from a variable. The script cannot know which modal |
| `key "…" is not in the input` | The code uses a key that `en.json` does not have |
| `skip path does not exist` | An entry of the skip list in `canvas-only.config.json` does not exist. The list needs an update |

## Tests

```bash
node --test scripts/i18n/extract-canvas-only-keys/*.test.mjs scripts/i18n/shared/*.test.mjs
```
