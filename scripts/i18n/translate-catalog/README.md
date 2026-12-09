# Translate a catalog with Claude

`translate-catalog.mjs` sends each string of a JSON catalog to the Claude API and writes
the translated catalog to a file. It keeps the keys and the structure of the catalog.

Use it for the strings that
[`apply-translations-to-canvas-only-catalog`](../apply-translations-to-canvas-only-catalog/README.md)
could not translate. Have a person who knows the language review the result.

## Run the script

You need Node.js 24 or later, the `@anthropic-ai/sdk` package and an Anthropic API key. The API
calls cost money.

1. Install the SDK at the workspace root. Do not commit this change.

   ```bash
   pnpm add -D -w @anthropic-ai/sdk
   ```

2. Set the API key in the environment. Do not put the key on the command line.

   ```bash
   export ANTHROPIC_API_KEY=<your key>
   ```

3. Run the script with the catalog and the ISO 639-1 code of the language:

   ```bash
   node scripts/i18n/translate-catalog/translate-catalog.mjs ui.untranslated.json es
   ```

The arguments are `<source.json> [targetLang] [output.json]`. The default language is `es`. The
default output file is `<targetLang>.json` in the folder of the source file.

## Output

- **The output file**: the catalog with the translated values. The script does not change the
  source file.
- **stderr**: the progress, and the errors.

The script writes the output file after each group of requests. If the script stops, run the same
command again. The script keeps each value of the output file that differs from the source value
and translates only the other strings. A string that is the same in the two languages, for
example a product name, goes to the API again on each run.

## Tests

The tests use a fake client. They do not call the API.

```bash
node --test scripts/i18n/translate-catalog/*.test.mjs
```
