# Translations

A node package can ship translations of the text of its nodes and credential types. n8n shows
them only in canvas-only mode (`N8N_CANVAS_ONLY=true`), and only for a language that has a folder
in `N8N_LOCALES_DIR` of the instance.

## Folder layout

```
translations/
├── en/                      written by the command, never edit
│   ├── nodes/example.json
│   └── credentials/exampleApi.json
└── es/                      one folder for each language
    ├── nodes/example.json
    └── credentials/exampleApi.json
```

- The name of a node file is the `name` of the node, without the package name. A trigger node has
  its own file. One file applies to all versions of a node.
- The name of a credential file is the `name` of the credential type.
- The name of a language folder is the language tag in canonical form, for example `es` or
  `pt-BR`. n8n does not load `pt-br` or `pt_BR`, so the build stops for these names.

## Write the English files

```bash
npx n8n-node translations extract
```

The command builds the package and writes `translations/en`. Each value is the English text. Run
the command again after each change to the text of a node. It deletes the English files of
removed types, and it never changes the files of other languages. It prints:

- The keys that the file of another language does not have.
- The files of other languages that match no node and no credential type.
- The keys with English texts that one key cannot keep apart. These keys are not in the file.

## Translate

1. Copy `translations/en` to a new language folder, for example `translations/es`.
2. Translate the values. Do not change the keys.
3. Keep each expression in `{{ ... }}` and each HTML tag with its attributes as it is. Translate
   all other text, also the text between an opening tag and its closing tag.
4. An empty value shows the English text.
5. A deleted key shows the English text, apart from one case: a key with a resource or an
   operation, for example `messageId.resource.draft.displayName`, then uses the translation of the
   key without them. To keep the English text of such a key, set its value to an empty string.

## Build

`n8n-node build` and `n8n-node dev` copy each language folder, apart from `en`, to
`dist/translations`. The build stops for a folder name that is not a language tag, and for a file
that is not a JSON object. The operator of an instance can change a translation of the package
with a file in `N8N_LOCALES_DIR`. The file of the operator has priority.
