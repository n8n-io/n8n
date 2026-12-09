# Apply translations to the canvas-only catalog

`apply-translations-to-canvas-only-catalog.mjs` reads the canvas-only catalog from
[`extract-canvas-only-keys`](../extract-canvas-only-keys/README.md) and a translated catalog.
It replaces each English value with the translated value of the same key.

Use it when you already have translations, for example the `ui.json` of an older n8n version.

## Run the script

You need Node.js 24 or later.

```bash
node scripts/i18n/apply-translations-to-canvas-only-catalog/apply-translations-to-canvas-only-catalog.mjs \
  ui.en.json locales/es/ui.json > ui.es.json
```

The first argument is the canvas-only catalog. The second argument is the translated catalog.
The script does not change the two input files. Do not redirect the output to an input file.

## Output

- **stdout**: a JSON object with the keys of the canvas-only catalog, in the same order. A key
  that the translated catalog has gets the translated value. Each other key keeps its English
  text.
- **stderr**: the number of translated keys, and the list of keys that keep the English text.
  Translate these keys by hand.

The script ignores the keys that only the translated catalog has.

The translated catalog can nest its keys. The script reads `{ "generic": { "save": "…" } }` as
the key `generic.save`.

## Tests

```bash
node --test scripts/i18n/apply-translations-to-canvas-only-catalog/*.test.mjs
```
