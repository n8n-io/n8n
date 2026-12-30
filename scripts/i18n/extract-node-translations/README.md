# Write the English translation files of nodes

`extract-node-translations.mjs` reads the node types of an n8n instance. It writes one JSON file for
each node type. With the option `--includeCredentials`, it also writes one JSON file for each
credential type that the nodes use. Each file has the translation keys. The values are the English
text.

## Get the input files

1. Sign in to your n8n instance in a browser.
2. Open `https://<your n8n host>/types/nodes.json`.
3. Copy all the text of the page into a new file named `nodes.json`.
4. To write the credential types too, open `https://<your n8n host>/types/credentials.json`.
5. Copy all the text of the page into a new file named `credentials.json`.

Do not save the page as a web page. The file must contain only the JSON text.

If your instance uses `N8N_PATH`, add that path before `/types/`.

The files contain every installed node type and credential type. This includes community nodes and
custom nodes. Without the option `--includeCredentials`, the script does not use `credentials.json`.

## Run the script

You need Node.js 24 or later and Git.

1. Go to the folder containing `nodes.json`. Get the n8n source code at the version of your
   instance. Git creates the folder `n8n` in the current folder:

   ```bash
   git clone --depth 1 --branch n8n@<your n8n version> https://github.com/n8n-io/n8n.git
   ```

2. Run the script from the same folder. Write the output to a new folder `translations-output`:

   ```bash
   node n8n/scripts/i18n/extract-node-translations/extract-node-translations.mjs \
     --nodes nodes.json \
     --node n8n-nodes-base.gmail \
     --output translations-output
   ```

   To write the credential types of the node too, add `--includeCredentials` and
   `--credentials credentials.json`.

| Option | Purpose |
|---|---|
| `--nodes` | The path to the `nodes.json` file. Required |
| `--includeCredentials` | Also write a file for each credential type that the selected nodes use. Without the option, the script writes no credential file |
| `--credentials` | The path to the `credentials.json` file. Required with `--includeCredentials`. Not allowed without it |
| `--node` | A node type to write. Repeat the option for more node types. Without the option, the script writes every node type that is not a tool variant |
| `--output` | The path to the folder to write. The script creates the folder if it does not exist. Required |

## Output

The output folder has the subfolder `nodes`. With `--includeCredentials`, it also has the subfolder
`credentials`:

```text
translations-output/
├── credentials/
│   ├── gmailOAuth2.json
│   ├── googleApi.json
│   ├── googleOAuth2Api.json
│   └── oAuth2Api.json
└── nodes/
    └── n8n-nodes-base.gmail.json
```

- `nodes/<node type>.json` has a `header` section and a `nodeView` section. A scoped node type, such
  as `@n8n/n8n-nodes-langchain.agent`, is in a subfolder, for example `nodes/@n8n/`.
- A key can have `resource` and `operation` after the parameter name, for example
  `messageId.resource.draft.displayName`. This key is a more specific text for a parameter that
  shows only for that resource or operation. The key without them, `messageId.displayName`, is the
  text for the other cases.
- `credentials/<credential type>.json` has the keys of one credential type. The script writes these
  files only with `--includeCredentials`.
- With `--includeCredentials`, the script also writes the parent types of each credential type. The
  credential form shows the fields of the parent types.
- Some nodes let the user choose a credential type from a list. The HTTP Request node does this.
  With `--includeCredentials`, the script also writes a file for each credential type in that list.
  The list of the HTTP Request node has about 300 credential types, so one run for this node writes
  about 300 credential files.

The script writes these lines to stderr:

- A hint for each trigger node that the selection leaves out.
- With `--includeCredentials`, a line for each credential type that the input does not have.
- The keys with texts that the files cannot keep apart, each with its English texts. See Limits.
- A summary with the number of files and keys.

## Translate the files

1. Copy the `nodes` folder and the `credentials` folder into your language folder. The language
   folder is in `N8N_LOCALES_DIR`, for example `<N8N_LOCALES_DIR>/es/`.
2. Translate the values. Do not change the keys.
3. Keep these parts as they are:
   - Each expression in `{{ ... }}`, for example `{{ $json.id }}`.
   - Each HTML tag with its attributes, for example `<a href="..." target="_blank">` and `</a>`.

   Translate all other text. This includes the text between an opening tag and its closing tag.
4. An empty value shows the English text. This is also true for a key with a resource or an
   operation, for example `messageId.resource.draft.displayName`. The text then stays in English,
   also when the key `messageId.displayName` has a translation.
5. A key that you delete shows the English text. There is one exception. A key with a resource or
   an operation then uses the translation of the key without them. To keep the English text of
   such a key, set its value to an empty string. Do not delete the key.

The `header.defaultName` value is the name of a new node on the canvas. The key exists only when the
default name is not the same as the node name.

## Limits

- A tool variant is a copy of a node for AI agents, for example `n8n-nodes-base.gmailTool`. A tool
  variant stays in English.
- A file has one text for each key. The text of a key can differ between the versions of a node. A
  resource or an operation can keep the texts apart. When it cannot, the file has no entry for the
  key, so each text stays in English. The script writes the key and its English texts to stderr.
  To translate such a key, add it to the file by hand. The one translation then applies to all of
  its texts.
- The script overwrites the files that have the same name in the output folder.
- Text that is not in a node description stays in English. Examples are the options that load from
  the server, subtitles and error messages.

## Tests

```bash
node --test scripts/i18n/extract-node-translations/*.test.mjs
```
