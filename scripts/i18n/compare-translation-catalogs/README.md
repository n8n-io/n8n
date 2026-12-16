# Find the strings to translate again after an upgrade

`compare-translation-catalogs.mjs` compares the English catalog of the editor (`en.json`) of two
n8n versions. It prints the strings that the new version adds, changes and removes. Use it when you
update n8n, to find the translations to add or update.

## Run the script

You need Node.js 24 or later and Git.

1. Get the latest n8n source code:

   ```bash
   git clone --depth 1 https://github.com/n8n-io/n8n.git
   cd n8n
   ```

   The script downloads the catalogs of the two versions. The version of this checkout does not
   change the result. Older releases do not contain this script.

2. Run the script with the two versions to compare. Give the earlier version first:

   ```bash
   node scripts/i18n/compare-translation-catalogs/compare-translation-catalogs.mjs \
     <old version> <new version> > changes.json
   ```

   For example, `3.6.0 3.7.0`. You can also write a version as `n8n@3.7.0`.

The script downloads the catalog of each version from GitHub. It supports n8n 1.96.0 and later
as earlier versions keep the catalog in a different folder.

Each argument can also be the path to a JSON file instead of a version. Use files when your
computer cannot connect to GitHub, or to compare two outputs of another script (see
[Compare the strings of canvas-only mode](#compare-the-strings-of-canvas-only-mode)).

## Output

- **stdout**: a JSON object with three parts:

  ```json
  {
  	"added": { "<key>": "<new text>" },
  	"changed": { "<key>": { "old": "<old text>", "new": "<new text>" } },
  	"removed": { "<key>": "<old text>" }
  }
  ```

  - `added`: keys that only the new version has. Translate them and add them to your `ui.json`.
  - `changed`: keys with a different text in the new version. Update their translation. `old`
    shows the text that your translation is for.
  - `removed`: keys that only the old version has. The editor does not use them anymore. You can
    remove them from your `ui.json`.

  The output always has the three parts, also when a part is empty. `added` and `changed` follow
  the order of the new catalog. `removed` follows the order of the old catalog.

- **stderr**: the number of keys in each part.

The script compares the exact texts. A change in spaces alone is a change.

The texts keep the message syntax of the editor, for example `{count}` placeholders, `|` plural
forms and `@:key` links. The script does not replace a link with the text that it links to. When
the text of a linked key changes, only that key is in `changed`. Update its translation, and each
key that links to it shows the new translation.

`en.json` has some groups of shared texts, such as `_reusableBaseText`. The output gives each text
of a group as one key with dots, for example `_reusableBaseText.roles.admin`. You can use this key
as it is in your `ui.json`.

## Compare the strings of canvas-only mode

When n8n runs with `N8N_CANVAS_ONLY=true`, your users see only part of the strings. The
[`extract-canvas-only-keys`](../extract-canvas-only-keys/README.md) script lists them. To find only
the changes in this part, run that script on each version, then compare the two outputs.

Both versions must be n8n 3.7.0 or later. Earlier versions do not have the
`extract-canvas-only-keys` script. For an earlier version, compare the full catalogs.

1. Get the source code of the two versions in two folders. Run these commands in the folder that
   contains the `n8n` folder from [Run the script](#run-the-script):

   ```bash
   git clone --depth 1 --branch n8n@<old version> https://github.com/n8n-io/n8n.git n8n-old
   git clone --depth 1 --branch n8n@<new version> https://github.com/n8n-io/n8n.git n8n-new
   ```

2. List the strings of canvas-only mode of the old version:

   ```bash
   cd n8n-old
   node scripts/i18n/extract-canvas-only-keys/extract-canvas-only-keys.mjs \
     packages/frontend/@n8n/i18n/src/locales/en.json > ../ui.en.old.json
   ```

3. List the strings of canvas-only mode of the new version:

   ```bash
   cd ../n8n-new
   node scripts/i18n/extract-canvas-only-keys/extract-canvas-only-keys.mjs \
     packages/frontend/@n8n/i18n/src/locales/en.json > ../ui.en.new.json
   ```

4. Compare the two lists. Run this step in the `n8n` folder, because `n8n-old` and `n8n-new` can
   be releases that do not contain this script:

   ```bash
   cd ../n8n
   node scripts/i18n/compare-translation-catalogs/compare-translation-catalogs.mjs \
     ../ui.en.old.json ../ui.en.new.json > ../changes.json
   ```

In this comparison, `added` can contain a key that the old version also has, with the same text.
This occurs when a string becomes visible in canvas-only mode. You did not translate this string
before, so translate it now. In the same way, `removed` can contain a key that canvas-only mode
does not show anymore.

Older versions of the `extract-canvas-only-keys` script do not keep the texts of groups, such as
`_reusableBaseText.cancel`. When the old list comes from such a version, `added` also contains
these texts. Translate them too.

## Tests

```bash
node --test scripts/i18n/compare-translation-catalogs/*.test.mjs scripts/i18n/shared/*.test.mjs
```

The tests do not connect to the network.
