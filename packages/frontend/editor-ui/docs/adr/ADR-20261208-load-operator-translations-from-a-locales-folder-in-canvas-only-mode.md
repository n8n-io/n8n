# Load operator translations from a locales folder in canvas-only mode

Date: 2026-12-08

Status: Active

Decision Owner: API & OEM

Source: https://linear.app/n8n/project/enable-ui-translations-for-oem-customers-46d9f6d0bc30

## Context

OEM operators embed the n8n canvas in their own product with `N8N_CANVAS_ONLY=true`. Their users
need the editor in their own language. n8n ships English text only, and the repository contains no
translation files.

The text of the editor has three sources:

- `en.json` of `@n8n/i18n`, with more than 11,000 keys. It is part of the editor bundle.
- The catalog of `@n8n/design-system`, with about 300 strings. No translation reaches it.
- The node and credential descriptions. The backend writes them to `types/nodes.json` and
  `types/credentials.json`, about 18 MB, and the editor reads its text from them.

An older mechanism for node translations exists. It needs a build of n8n for each language and
supports only `n8n-nodes-base`, so no official build can use it.

A canvas-only user has no settings page. The operator creates each user and knows the language of
each user.

## Decision

This design adds no new route for text into the editor. It uses the routes that English text
already takes: the i18n catalog for UI strings, and the type files `types/nodes.json` and
`types/credentials.json` for node and credential text. A translation is one more catalog, or one
more copy of a type file.

An operator supplies translations as files in one folder. At startup, n8n finds the languages of
the folder and reads each `ui.json`. It reads the node and credential files each time it needs
them. The backend prepares all translated text, and the editor loads the files of one language.
The main reason is that the operator can add a language with a mounted folder, and that almost no
translation logic is necessary in the editor.

**Scope.** The feature works only when `N8N_CANVAS_ONLY` is `true`. In each other mode, n8n ignores
the locales folder and logs one warning.

**Configuration.** Two environment variables control the feature:

- `N8N_LOCALES_DIR` is new. It holds the path of the locales folder.
- `N8N_DEFAULT_LOCALE` exists. It selects the language of each user who has no language of their
  own. It accepts `en` or the name of a language folder.

No other variable exists. A language has no display name in the configuration.

**Folder layout.** Each folder directly in the locales folder is one available language. The layout
in a language folder is fixed, and each part is optional:

```text
<N8N_LOCALES_DIR>/es/ui.json
<N8N_LOCALES_DIR>/es/nodes/n8n-nodes-base.gmail.json
<N8N_LOCALES_DIR>/es/nodes/@n8n/n8n-nodes-langchain.agent.json
<N8N_LOCALES_DIR>/es/credentials/gmailOAuth2.json
```

**Folder names are language tags.** The name of a language folder is the locale code. It must be a
well-formed BCP 47 language tag, for example `de`, `es` or `pt-BR`.

- n8n skips a folder with a name that is not well-formed, for example `pt_BR` or `german`.
- n8n accepts a name that is not in canonical form, for example `pt-br`, with the canonical code.
- n8n accepts a well-formed name that `Intl.DisplayNames` cannot name.
- n8n ignores a folder with the name `en`, because English is built in.

Each of these cases logs a warning. With a valid tag, the name of the language and the date and
number formats can come from the `Intl` APIs with no more configuration.

**UI strings.** `ui.json` is a flat JSON object with keys of `en.json`. It can contain a part of
the keys. One key prefix has a special meaning:

- `designSystem.` translates a string of `@n8n/design-system`. The rest of the key is the key in
  the catalog of the design system. Example: `designSystem.generic.cancel`.

`ui.json` has no keys for node or credential text.

**English fallback.** English is the fallback locale of the i18n instance of the editor, and
`en.json` is always in the bundle. So a key that `ui.json` does not have shows the English text. A
design-system key without a translation shows the English text of the design system. No new
fallback code is necessary for a missing key.

**Node and credential text.** A node type has one file, and a credential type has one file. The
name of a node file is the full node type, so the same rule covers built-in nodes, community
nodes and custom nodes. A trigger node is a separate node type and has its own file.

- A node file has two sections. `header` holds the node name and the node description. `nodeView`
  holds the parameter text, with the parameter path as the key.
- The key `defaultName` of `header` is optional. It holds the name that a new node gets on the
  canvas when the node has no action text. Without the key, a node whose English default name is
  the same text as its English node name uses the translated node name. A node whose two English
  texts are different, for example "Edit Fields" and "Edit Fields (Set)", keeps its English
  default name.
- One file applies to all versions of a node. A key that a version does not have is ignored for
  that version.
- A value is a string. A translation never depends on the English text, so a change of the
  English text does not remove a translation.
- A node can have more than one parameter with the same name, each for a different resource or
  operation. A key can name the resource, the operation, or the two, directly after the name of
  the parameter:

  ```
  messageId.displayName
  messageId.resource.draft.displayName
  messageId.operation.get.displayName
  messageId.resource.draft.operation.get.displayName
  ```

  The most specific key applies: first a key with the resource and the operation, then a key
  with the resource, then a key with the operation, then the key with only the name. A parameter
  that shows for more than one resource or operation uses the first of them that has a key. The
  resource and the operation of a parameter also apply to its options and to its fields.
- The words `resource` and `operation` have this meaning only in the second position of a key.
  The first position is always the name of a parameter, so a parameter with the name of a
  resource, or with the name `resource`, gives no conflict.
- Parameters with the same name that the resource and the operation do not separate share one
  key. They show one translation, or English if the file does not have the key. In the built-in
  nodes, 5,894 of 111,092 keys have more than one English text. The resource and the operation
  separate 4,770 of them. Some of the other 1,124 keys have text that is different only between
  versions of a node.
- A credential type has no resource and no operation, so a credential file has only keys that
  start with the name and the path of a parameter.
- The text is plain text. No character needs an escape.

**Startup.** The backend writes the English type files as before. Then, for each available
language, it copies each description, replaces each string that has a translation, and writes
`types/nodes.<code>.json` and `types/credentials.<code>.json`. A string without a translation stays
English in the copy. The backend does this work again after each change of the installed nodes.
The backend never changes a parameter name or an option value, because workflows store them.
If the write of a copy fails, the backend removes the copies of that language and logs a warning.
The server then serves the English files for the language, so the editor stays usable.

**Read of the node and credential files.** The backend does not keep these files in memory. The
parsed files of a full translation use more than 10 MB of heap for each language, and in regular
mode workflow executions use the same heap. The backend reads the files from the locales folder
in two cases:

- For the write of the copies, it reads all files of one language, writes the copies of that
  language, and releases the files before the subsequent language. A file that the backend cannot
  use gives a warning at each write.
- For a request for the descriptions of specified node types (`POST /rest/node-types`), it reads
  only the file of each requested node type. Such a file gives no warning here.

The backend does not watch the folder. An operator must restart n8n after a change of a file.
Without a restart, a request for specified node types shows the new text, while the copies have
the old text until the subsequent change of the installed nodes.

```mermaid
flowchart LR
    D["English descriptions"] --> E["types/nodes.json"]
    D --> S["Translation step"]
    F["Operator files"] --> S
    P["Package files"] --> S
    S --> T["types/nodes.es.json"]
    E --> B["Editor loads one file"]
    T --> B
```

The editor requests the type files of the language of the user, or of the default language. For
English it requests the files without a code. The editor reads node text from the descriptions,
as it does for English, and has no lookup of node translations.

The data worker of the editor (the experiment `163_frontend_data_worker`) is not supported. With
the data worker, the editor loads the English type files, so the nodes panel shows English text.

**Text is not input for a decision.** A translation must never make a function of the editor
unavailable. The copy of a description holds the translated text in the same fields as the English
text. So code in the editor that makes a decision on a text of a description would get a
translation. The rule is: code makes decisions on parameter names, option values and node types,
and not on text that a user sees. Search and sort order use the translated text, because the user
sees it.

The node creator finds a trigger node by its group, and not by the word "trigger" in its name.

One decision in the editor still uses an English label: the node creator finds the events
parameter of a trigger node by the labels "Event", "Events" and "Trigger On". For this code, the
copy keeps the English label of a parameter in `englishDisplayName`, next to each translated
label. The function `getEnglishDisplayName` in the editor returns this text. A label without a
translation has no such field. The field is internal and temporary. It is not part of the types of
`n8n-workflow`. When the node creator finds the events parameter by its name, the field and the
function can be removed. That change is not part of this work, because it changes the nodes panel
in each mode of n8n.

**Serving.** n8n never serves the locales folder itself. The folder stays private to the n8n
process. At startup, the backend reads the files, checks them, and writes its own copies into the
static cache folder (`<cache folder>/n8n/public`). This is the folder that already holds the
English type files. The HTTP server of n8n serves the copies from there.

The two kinds of files have different rules, because the editor needs them at different times:

| | `ui.json` | Node and credential text |
|---|---|---|
| Copy in the static cache folder | `locales/<code>.<hash>.json` | `types/nodes.<code>.json`, `types/credentials.<code>.json` |
| URL | `/locales/<code>.<hash>.json` | `/types/nodes.<code>.json`, `/types/credentials.<code>.json` |
| Authentication | None | A signed-in user, as for the English type files |
| Cache header | `immutable`, one year | `no-cache, must-revalidate` |
| Served by | `express.static` on the `locales` folder | One route for each kind of file, with the code as a parameter |

For `ui.json`, the steps are:

1. The backend parses `<N8N_LOCALES_DIR>/<code>/ui.json`.
2. It computes a hash of the content. The hash is part of the file name of the copy.
3. It deletes the `locales` folder in the static cache folder and writes the copies of this start.
   So a file of an earlier start, or of a removed language, is not served.
4. The server mounts `express.static` on this `locales` folder at the path `/locales`. A request
   for a file that does not exist gets a 404 response and not the editor page. The folder has no
   index and no redirect.
5. The settings that the editor loads before sign-in list each available language with its code
   and the URL of its copy. The editor requests the URL of the active language and adds the
   messages to its i18n instance.

The UI strings need no authentication because the sign-in page shows them. The file name changes
when the content changes, so a browser can keep a copy for a long time and still gets a new file
after an edit and a restart. The editor does not build the file name. It gets the current URL from
the settings, which it loads on each page load and which the browser does not keep.

The node and credential copies stay behind authentication, because the English type files are
behind it. Their file names have no hash, so the browser checks them again on each load. The
server accepts only the codes of the available languages. One route covers all languages, because
the exemption from the browser-id check matches a route path. One path with the language code as
a parameter needs one exemption, and not one exemption for each language.

**Translations in a node package.** A node package can ship a `translations` folder in its
`dist` folder. The folder has the layout of a language folder of the operator, with node names
that have no package name:

```
dist/translations/es/nodes/example.json
dist/translations/es/credentials/myCustomCredentialApi.json
```

A file has the same format as a file of the operator. `package.json` has no field for
translations. n8n reads a package file only for a language that has a folder in the locales
folder, and the name of the language folder in the package must be the code of that language.

n8n finds a package file from the node or credential type, and not from the package. It takes the
path of the source file of the type and uses the closest `dist` folder above it. So the rule is
the same for a community package, a package in the custom folder and a folder of
`N8N_CUSTOM_EXTENSIONS`, and a package cannot change the text of a type of a different package.
The rule relies on the `dist` folder, because the lint rule for node packages
(`@n8n/community-nodes/n8n-object-validation`) makes each path in `n8n.nodes` and
`n8n.credentials` start with `dist/`. A node file that is not below a `dist` folder gets no
package file. The `dist` folder must be in a folder that n8n loads nodes from, so a `dist` folder
in the path of the custom folder itself does not count. The operator can translate such a node
with a file in the locales folder.

The file of the operator has priority. n8n applies the file of the package first, and then the
file of the operator to the result. So the text of the package shows only where the file of the
operator gives no translation. A key of the operator without a resource also applies before a
key of the package with a resource, as it does when the package has no file.

n8n does not keep the package files in memory. It reads them at the same two times as the files
of the operator: all files of one language for the write of the copies, and the file of one node
type for a request for its description. So the copies are correct after the install, update or
removal of a community package, because n8n writes them again.

**Language of a user.** The public API is the only way to set the language of a user:
`PATCH /api/v1/users/{userId}/locale`, guarded by the scope `user:changeLocale`. The endpoint
accepts only an available language, or `null` to remove the language. The editor has no language
picker, and the settings of a user in the internal API do not accept a language.

**Errors.** A missing folder or a bad file never stops the instance. The affected text shows in
English, and the log names the folder or the file.

## Alternatives Considered

**Keys for node text in the UI catalog, with a lookup in the editor.** We rejected it for three
reasons. The editor would need a lookup at each place that shows node text, and a build of the
default node name in two languages. Parameters with the same name share a key, so one translation
would show for different labels. Each translation would go through the message compiler, so
translators would have to escape `{`, `}`, `@` and `|`.

**One JSON value in an environment variable that lists each language and its file.** We rejected
it because the value would grow with each language and each file. A folder with a fixed layout
needs one path, and the files that exist are the configuration.

**A file for each version of a node.** We rejected it because the old mechanism has no version
support either, and most text is the same in all versions.
A file for one version could be added later with no breaking change.

**A fallback request for the English descriptions in the browser.** We rejected it because the
backend already has the English text when it writes the copy. One file for each language keeps one
request.

**A language picker in the personal settings, with a variable that turns it on.** We rejected it
because a canvas-only user cannot open the settings, and the operator already knows the language
of each user.

**One file for each language in a node package, with a map of all its nodes and credential
types.** We rejected it for three reasons. A request for one node would parse the text of the
whole package, or the backend would keep the file in memory. A package would have a different
format than the locales folder, so an operator could not copy a file to change its text. A file
that names its nodes also needs a check that each node is a part of the package.

**A field in `package.json` that lists the translation files of a package.** We rejected it because
a fixed path needs no field and no lint rule, and it matches the fixed layout of the locales
folder.

**A value that maps each English text to its translation, for a key that more than one parameter
uses.** It separates all parameters with the same name. We rejected it because it ties each
translation to the English text: a change of the English text removes the translation, and a
file in one language must contain the text of a different language.

**The condition of a parameter in brackets in the key, or a number for each parameter with the
same name.** We rejected the brackets because a key would not be only names with dots between
them, and a condition can have many fields. We rejected the number because a new parameter in an
update of a node moves each translation after it to a different parameter.

**English text in the descriptions, with a translation on request.** The editor would keep the
English descriptions, and each place that shows a text would ask for its translation. A place that
does not ask shows English, so a translation can never change a decision. We rejected it because
each label needs this request, and also the search, the sort order and the default name of a new
node. It is the lookup in the editor that the first alternative describes.

**The feature in each mode of n8n.** We rejected it for now, because n8n ships no translations and
the full editor has many more strings than the canvas. The limit keeps the surface that operators
must translate, and that n8n must support, small.

## Consequences

- An operator adds a language with a mounted folder and a restart. No build of n8n is necessary.
- A change of a node or credential file needs a restart. Without it, the editor can show old and
  new text together.
- Each language adds one copy of the type files, about 18 MB, to write at startup and after each
  change of the installed nodes. The copy and the replacement take less than one second for each
  language.
- With more than one main instance, each main writes its own files. The result must depend only on
  the installed nodes and on the content of the folder.
- The main instances do not coordinate. An operator must mount the same files on each main and
  must restart all mains after a change of a file. Mains with different folder content are a
  configuration error, and n8n does not support them. While the mains restart one after the
  other, they can have different content, and the editor can show English text.
- Each place in the backend that writes, serves or protects the type files must use one list of
  the available languages.
- Each user of the network can read the UI strings of the operator without sign-in. An operator
  must not put confidential text in `ui.json`.
- The mounted folder needs only read access for n8n. n8n writes only to its static cache folder.
- Backend code that reads descriptions always gets English. The English type files do not change.
- A new node gets its default name from the translated description. The name is workflow data, so
  the node keeps this name for users of each other language.
- Code that uses English node text as more than a label can behave differently in a translated
  editor. Examples are the search by an English node name and the removal of the word "Trigger"
  from a display name.
- Text that is not in a description stays English: options that a node loads at run time, node
  subtitles, error messages, and the text of tool variants of nodes for AI agents.
- Some text of a description also stays English:
  - The name of a credential type, for example "Gmail OAuth2 API". It is mostly a product name,
    and the editor removes words such as "OAuth2" and "API" from it to get the name of the app.
  - The label and the placeholder of a mode of a resource locator parameter, for example "By
    Name". The modes "From list", "By URL" and "By ID" are different: their labels are UI strings,
    and `ui.json` translates them.
- An old version of a node can show a mix of translated and English text, because its file comes
  from the keys of all versions.
- A change of an English text does not remove its translation. The translation can then be
  stale, and nothing shows this. The script that writes the English files shows the new text.
- The format of the node files, the folder layout and the key prefixes are a contract with
  operators and node authors. A change to them needs a migration path.
- The old mechanism for node translations has no use and can be removed.
- A change of the language of a user applies when the editor loads the type files again.
- Code in the editor that makes a decision on `displayName` gets a translation. Nothing in the
  design stops such code, so a test or a lint rule must find it. Such code must make its decision
  on a parameter name, an option value, a node type or a node group. New code must not use
  `getEnglishDisplayName`. A lint rule for the editor, and a test of the core functions of the
  canvas with a language that translates each text, are follow-up work.

## Links

RFC: -

Documentation: -

Related ADRs: -
