# Write the English translation files of nodes

`extract-node-translations.mjs` reads the node types and the credential types of an n8n instance.
It writes one JSON file for each node type and each credential type. Each file has the translation
keys. The values are the English text. Translate the values in a language folder.

A second script, `fetch-type-files.mjs`, gets the node types and the credential types from the
instance.

## Run the scripts

You need Node.js 24 or later and Git. Two scripts work in a chain:

1. `fetch-type-files.mjs` signs in to your instance and saves the node types and the credential
   types as `nodes.json` and `credentials.json`.
2. `extract-node-translations.mjs` reads these two files and writes the translation files.

Get the n8n source code at the version of your instance:

```bash
git clone --depth 1 --branch n8n@<your n8n version> https://github.com/n8n-io/n8n.git
cd n8n
```

Run the two scripts one after the other. Write the output to a new folder, not to a language folder
that has your translations:

```bash
N8N_PASSWORD='<your password>' node scripts/i18n/extract-node-translations/fetch-type-files.mjs \
  --host https://<your n8n host> \
  --email <your email> \
  --output input

node scripts/i18n/extract-node-translations/extract-node-translations.mjs \
  --nodes input/nodes.json \
  --credentials input/credentials.json \
  --node n8n-nodes-base.gmail \
  --output translations-output
```

### Options of `fetch-type-files.mjs`

| Option | Purpose |
|---|---|
| `--host` | The URL of your instance. If your instance uses `N8N_PATH`, add that path. Required |
| `--email` | The email of the user that signs in. Required |
| `--output` | The folder for `nodes.json` and `credentials.json`. Required |

| Environment variable | Purpose |
|---|---|
| `N8N_PASSWORD` | The password of the user. Required. Do not put the password in a command option |
| `N8N_MFA_CODE` | The current MFA code, if the user has MFA |

### Options of `extract-node-translations.mjs`

| Option | Purpose |
|---|---|
| `--nodes` | The `nodes.json` file. Required |
| `--credentials` | The `credentials.json` file. Required |
| `--node` | A node type to write. Repeat the option for more node types. Without the option, the script writes every node type that is not a tool variant |
| `--output` | The folder to write. Required |

The script uses the key rules of the checkout. Use the checkout of your instance version.

### Get the files in a browser, if you cannot sign in with a password

If your instance uses SSO, `fetch-type-files.mjs` cannot sign in. Get the files in a browser instead:

1. Sign in to your n8n instance in a browser.
2. Open `https://<your n8n host>/types/nodes.json`.
3. Copy all the text of the page into a new file named `nodes.json`.
4. Open `https://<your n8n host>/types/credentials.json`.
5. Copy all the text of the page into a new file named `credentials.json`.

Do not save the page as a web page. The file must contain only the JSON text. If your instance
uses `N8N_PATH`, add that path before `/types/`. Then run `extract-node-translations.mjs` with
these files.

The files contain every installed node type and credential type. This includes community nodes and
custom nodes.

## Output

The output folder has two subfolders:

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
- `credentials/<credential type>.json` has the keys of one credential type.
- The script also writes the parent types of each credential type. The credential form shows the
  fields of the parent types.

The script writes these lines to stderr:

- A hint for each trigger node that the selection leaves out.
- A line for each credential type that the input does not have.
- A summary with the number of files and keys.

## Translate the files

1. Copy the `nodes` folder and the `credentials` folder into your language folder. The language
   folder is in `N8N_LOCALES_DIR`, for example `<N8N_LOCALES_DIR>/es/`.
2. Translate the values. Do not change the keys.
3. For a value that is an object, translate each value. Keep each key. Each key is the English text.
4. Keep `{{ ... }}` as it is.
5. An empty value shows the English text.
6. A key that you delete shows the English text.

The `header.defaultName` value is the name of a new node on the canvas. The key exists only when the
default name is not the same as the node name.

## Limits

- A trigger node is a separate node type. Add its node type with `--node` to write its file.
- A tool variant is a copy of a node for AI agents, for example `n8n-nodes-base.gmailTool`. A tool
  variant stays in English.
- The script overwrites the files that have the same name in the output folder.
- Text that is not in a node description stays in English. Examples are the options that load from
  the server, subtitles and error messages.

## Tests

```bash
node --test scripts/i18n/extract-node-translations/*.test.mjs
```
