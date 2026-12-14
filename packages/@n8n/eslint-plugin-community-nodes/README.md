# @n8n/eslint-plugin-community-nodes

ESLint plugin for linting n8n community node packages to ensure consistency and best practices.

## Install

```sh
npm install --save-dev eslint @n8n/eslint-plugin-community-nodes
```

**Requires ESLint `>=9` and [flat config](https://eslint.org/docs/latest/use/configure/configuration-files)

## Usage

See the [ESLint docs](https://eslint.org/docs/latest/use/configure/configuration-files) for more information about extending config files.

### Recommended config

This plugin exports a `recommended` config that enforces good practices.

```js
import { n8nCommunityNodesPlugin } from '@n8n/eslint-plugin-community-nodes';

export default [
		// …
		n8nCommunityNodesPlugin.configs.recommended,
		{
			rules: {
				'@n8n/community-nodes/node-usable-as-tool': 'warn',
			},
		},
];
```

## UX guidelines

Keep required fields and standard controls at the top level of a node. Put
optional settings in an **Additional Fields** or **Additional Options**
collection. Keep standard selectors (`resource`, `operation`, `authentication`,
`mode`, and trigger event selectors), pagination controls (`returnAll`,
`limit`), and the **Simplify** toggle (`simplify` or `simple`) at the top level.

See the [field placement guide and example](docs/rules/non-required-fields-in-collection.md#ux-guidelines).
The `non-required-fields-in-collection` rule warns about this convention.

## Rules

<!-- begin auto-generated rules list -->

💼 Configurations enabled in.\
⚠️ Configurations set to warn in.\
✅ Set in the `recommended` configuration.\
☑️ Set in the `recommendedWithoutN8nCloudSupport` configuration.\
🔧 Automatically fixable by the [`--fix` CLI option](https://eslint.org/docs/user-guide/command-line-interface#--fix).\
💡 Manually fixable by [editor suggestions](https://eslint.org/docs/latest/use/core-concepts#rule-suggestions).\
❌ Deprecated.

| Name                                                                                     | Description                                                                                                                                                                            | 💼   | ⚠️   | 🔧 | 💡 | ❌  |
| :--------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--- | :--- | :- | :- | :- |
| [ai-node-package-json](docs/rules/ai-node-package-json.md)                               | Enforce consistency between n8n.aiNodeSdkVersion and ai-node-sdk peer dependency in community node packages                                                                            | ✅ ☑️ |      |    |    |    |
| [class-name-matches-filename](docs/rules/class-name-matches-filename.md)                 | Ensure every file registered in "n8n.nodes" and "n8n.credentials" exports a class named after the file                                                                                 | ✅ ☑️ |      |    |    |    |
| [codex-node-name](docs/rules/codex-node-name.md)                                         | Require the "node" field in .node.json codex files to be "<package-name>.<node-name>"                                                                                                  |      | ✅ ☑️ | 🔧 |    |    |
| [cred-class-field-icon-missing](docs/rules/cred-class-field-icon-missing.md)             | Credential class must have an `icon` property defined                                                                                                                                  | ✅ ☑️ |      |    | 💡 |    |
| [cred-class-oauth2-naming](docs/rules/cred-class-oauth2-naming.md)                       | OAuth2 credentials must include `OAuth2` in the class name, `name`, and `displayName`                                                                                                  | ✅ ☑️ |      | 🔧 |    |    |
| [credential-documentation-url](docs/rules/credential-documentation-url.md)               | Enforce valid credential documentationUrl format (URL or lowercase alphanumeric slug)                                                                                                  | ✅ ☑️ |      | 🔧 |    |    |
| [credential-password-field](docs/rules/credential-password-field.md)                     | Ensure fields with sensitive names have typeOptions.password = true                                                                                                                    | ✅ ☑️ |      | 🔧 |    |    |
| [credential-test-required](docs/rules/credential-test-required.md)                       | Ensure credentials have a credential test                                                                                                                                              | ✅ ☑️ |      |    | 💡 |    |
| [credential-unnecessary-password](docs/rules/credential-unnecessary-password.md)         | Warn when a credential field with no sensitive name uses typeOptions.password = true                                                                                                   |      | ✅ ☑️ |    |    |    |
| [hint-max-length](docs/rules/hint-max-length.md)                                         | Limit the length of a node property "hint"                                                                                                                                             |      | ✅ ☑️ |    |    |    |
| [icon-contrast](docs/rules/icon-contrast.md)                                             | Warn when an icon is hard to see on the light or dark node background                                                                                                                  |      | ✅ ☑️ |    |    |    |
| [icon-prefer-themed-variants](docs/rules/icon-prefer-themed-variants.md)                 | Encourage node and credential icons to provide light/dark variants instead of a single icon file                                                                                       |      | ✅ ☑️ |    |    |    |
| [icon-validation](docs/rules/icon-validation.md)                                         | Validate node and credential icon files exist and use the file: protocol                                                                                                               | ✅ ☑️ |      |    | 💡 |    |
| [missing-paired-item](docs/rules/missing-paired-item.md)                                 | Require pairedItem on INodeExecutionData objects in execute() methods to preserve item linking.                                                                                        | ✅ ☑️ |      |    |    |    |
| [n8n-object-validation](docs/rules/n8n-object-validation.md)                             | Validate the structure of the "n8n" object in community node package.json (required keys, types, and dist/ paths)                                                                      | ✅ ☑️ |      |    |    |    |
| [no-builder-hint-leakage](docs/rules/no-builder-hint-leakage.md)                         | Disallow wire-format expression syntax (={{...}}) and NodeConnectionType string literals in builderHint texts and AI-builder prompts. Use expr() and SDK-canonical references instead. | ✅ ☑️ |      |    |    |    |
| [no-credential-reuse](docs/rules/no-credential-reuse.md)                                 | Prevent credential re-use security issues by ensuring nodes only reference credentials from the same package                                                                           | ✅ ☑️ |      |    | 💡 |    |
| [no-dangerous-functions](docs/rules/no-dangerous-functions.md)                           | Disallow `eval`, the `Function` constructor, and `child_process` process-spawning functions (`exec`, `spawn`, etc.) in community nodes.                                                | ✅ ☑️ |      |    |    |    |
| [no-dead-files](docs/rules/no-dead-files.md)                                             | Disallow leftover backup, editor, and test-artifact files in the `nodes/` and `credentials/` directories of a community node package                                                   |      | ✅ ☑️ |    |    |    |
| [no-deprecated-workflow-functions](docs/rules/no-deprecated-workflow-functions.md)       | Disallow usage of deprecated functions and types from n8n-workflow package                                                                                                             | ✅ ☑️ |      |    | 💡 |    |
| [no-emoji-in-options](docs/rules/no-emoji-in-options.md)                                 | Disallow emoji characters in node option name and displayName values                                                                                                                   | ✅ ☑️ |      |    |    |    |
| [no-forbidden-lifecycle-scripts](docs/rules/no-forbidden-lifecycle-scripts.md)           | Ban lifecycle scripts (prepare, preinstall, postinstall, etc.) in community node packages                                                                                              | ✅ ☑️ |      |    |    |    |
| [no-hardcoded-secrets](docs/rules/no-hardcoded-secrets.md)                               | Disallow hardcoded secrets (API keys, tokens, passwords) embedded as string literals in source.                                                                                        | ✅ ☑️ |      |    |    |    |
| [no-http-request-with-manual-auth](docs/rules/no-http-request-with-manual-auth.md)       | Disallow this.helpers.httpRequest() in functions that call this.getCredentials(). Use this.helpers.httpRequestWithAuthentication() instead.                                            | ✅ ☑️ |      |    |    |    |
| [no-internal-instance-data](docs/rules/no-internal-instance-data.md)                     | Disallow accessing internal n8n instance identity or environment secrets in community nodes                                                                                            | ✅ ☑️ |      |    |    |    |
| [no-internal-workflow-data](docs/rules/no-internal-workflow-data.md)                     | Warn when accessing internal n8n workflow, execution, or graph metadata in community nodes                                                                                             |      | ✅ ☑️ |    |    |    |
| [no-mcp-protocol-client](docs/rules/no-mcp-protocol-client.md)                           | Disallow MCP JSON-RPC clients in community node packages                                                                                                                               | ✅ ☑️ |      |    |    |    |
| [no-overrides-field](docs/rules/no-overrides-field.md)                                   | Ban the "overrides" field in community node package.json                                                                                                                               | ✅ ☑️ |      |    |    |    |
| [no-restricted-globals](docs/rules/no-restricted-globals.md)                             | Disallow usage of restricted global variables in community nodes.                                                                                                                      | ✅    |      |    |    |    |
| [no-restricted-imports](docs/rules/no-restricted-imports.md)                             | Disallow usage of restricted imports in community nodes.                                                                                                                               | ✅    |      |    |    |    |
| [no-runtime-dependencies](docs/rules/no-runtime-dependencies.md)                         | Disallow non-empty "dependencies" in community node package.json                                                                                                                       | ✅ ☑️ |      |    |    |    |
| [no-silent-error-swallowing](docs/rules/no-silent-error-swallowing.md)                   | Disallow webhook lifecycle methods (checkExists, create, delete) from silently swallowing errors in catch blocks                                                                       | ✅ ☑️ |      |    |    |    |
| [no-template-placeholders](docs/rules/no-template-placeholders.md)                       | Disallow unresolved template placeholders in package.json                                                                                                                              | ✅ ☑️ |      |    |    |    |
| [no-unsafe-connection-type-cast](docs/rules/no-unsafe-connection-type-cast.md)           | Disallow type-erasing casts (`as never`, `as any`, `as unknown`) on node description `inputs`/`outputs`                                                                                | ✅ ☑️ |      |    | 💡 |    |
| [node-class-description-icon-missing](docs/rules/node-class-description-icon-missing.md) | Node class description must have an `icon` property defined. Deprecated: use `require-node-description-fields` instead.                                                                |      |      |    | 💡 | ❌  |
| [node-connection-type-literal](docs/rules/node-connection-type-literal.md)               | Disallow string literals in node description `inputs`/`outputs` — use `NodeConnectionTypes` enum instead                                                                               | ✅ ☑️ |      | 🔧 |    |    |
| [node-registration-complete](docs/rules/node-registration-complete.md)                   | Ensure every `.node.ts` file in the `nodes/` directory is registered in the "n8n.nodes" array of package.json                                                                          |      | ✅ ☑️ |    |    |    |
| [node-usable-as-tool](docs/rules/node-usable-as-tool.md)                                 | Ensure node classes have usableAsTool property                                                                                                                                         | ✅ ☑️ |      | 🔧 |    |    |
| [non-required-fields-in-collection](docs/rules/non-required-fields-in-collection.md)     | Enforce that non-required node fields live in an "Additional Options" or "Additional Fields" collection                                                                                |      | ✅ ☑️ |    |    |    |
| [open-ended-node-fields](docs/rules/open-ended-node-fields.md)                           | Discourage optional open-ended JSON fields in node properties                                                                                                                          |      | ✅ ☑️ |    |    |    |
| [operation-name-repeats-resource](docs/rules/operation-name-repeats-resource.md)         | Disallow operation names that only repeat the resource selected above them, like "Get Contact" for the Contact resource                                                                |      | ✅ ☑️ |    |    |    |
| [operation-standard-action](docs/rules/operation-standard-action.md)                     | Require the actions of the "getAll" and "upsert" operations to start with their standard names, like "Get many" and "Create or update"                                                 |      | ✅ ☑️ |    |    |    |
| [package-name-convention](docs/rules/package-name-convention.md)                         | Enforce correct package naming convention for n8n community nodes                                                                                                                      | ✅ ☑️ |      |    | 💡 |    |
| [require-files-array](docs/rules/require-files-array.md)                                 | Require a non-empty "files" array in package.json                                                                                                                                      |      | ✅ ☑️ |    |    |    |
| [require-homepage](docs/rules/require-homepage.md)                                       | Require a "homepage" field with a valid URL in package.json                                                                                                                            |      | ✅ ☑️ |    |    |    |
| [require-node-api-error](docs/rules/require-node-api-error.md)                           | Require NodeApiError or NodeOperationError for error wrapping in catch blocks. Raw errors lose HTTP context in the n8n UI.                                                             | ✅ ☑️ |      |    |    |    |
| [require-node-description-fields](docs/rules/require-node-description-fields.md)         | Node class description must define all required fields: icon, subtitle                                                                                                                 | ✅ ☑️ |      |    |    |    |
| [require-version](docs/rules/require-version.md)                                         | Require a valid "version" field in community node package.json                                                                                                                         | ✅ ☑️ |      |    |    |    |
| [resource-operation-pattern](docs/rules/resource-operation-pattern.md)                   | Enforce proper resource/operation pattern for better UX in n8n nodes                                                                                                                   | ✅ ☑️ |      |    |    |    |
| [single-credential-per-node](docs/rules/single-credential-per-node.md)                   | Ensure a node uses only one credential at a time                                                                                                                                       | ✅ ☑️ |      |    |    |    |
| [trigger-node-conventions](docs/rules/trigger-node-conventions.md)                       | Trigger nodes (class name ends with `Trigger`) must label themselves consistently as triggers                                                                                          | ✅ ☑️ |      |    |    |    |
| [valid-author](docs/rules/valid-author.md)                                               | Require a non-empty author name and email in package.json                                                                                                                              | ✅ ☑️ |      |    |    |    |
| [valid-credential-references](docs/rules/valid-credential-references.md)                 | Ensure credentials referenced in node descriptions exist as credential classes in the package                                                                                          | ✅ ☑️ |      |    | 💡 |    |
| [valid-description](docs/rules/valid-description.md)                                     | Require a non-empty "description" field in community node package.json                                                                                                                 | ✅ ☑️ |      |    |    |    |
| [valid-node-categories](docs/rules/valid-node-categories.md)                             | Require supported community node codex categories and AI subcategories                                                                                                                 | ✅ ☑️ |      |    |    |    |
| [valid-peer-dependencies](docs/rules/valid-peer-dependencies.md)                         | Require community node package.json peerDependencies to contain only "n8n-workflow": "*" (and optionally "@n8n/ai-node-sdk")                                                           | ✅ ☑️ |      | 🔧 |    |    |
| [webhook-lifecycle-complete](docs/rules/webhook-lifecycle-complete.md)                   | Require webhook trigger nodes to implement the complete webhookMethods lifecycle (checkExists, create, delete)                                                                         | ✅ ☑️ |      |    |    |    |

<!-- end auto-generated rules list -->
