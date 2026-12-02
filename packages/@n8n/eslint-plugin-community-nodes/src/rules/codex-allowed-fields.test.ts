import { RuleTester } from '@typescript-eslint/rule-tester';

import { CodexAllowedFieldsRule } from './codex-allowed-fields.js';

const ruleTester = new RuleTester();

ruleTester.run('codex-allowed-fields', CodexAllowedFieldsRule, {
	valid: [
		{
			name: 'a codex with every supported field',
			filename: 'Example.node.json',
			code: `{
				"node": "n8n-nodes-example.example",
				"nodeVersion": "1.0",
				"codexVersion": "1.0",
				"categories": ["Development"],
				"resources": {
					"credentialDocumentation": [{ "url": "https://example.com/credentials" }],
					"primaryDocumentation": [{ "url": "https://example.com/docs" }]
				},
				"alias": ["example"]
			}`,
		},
		{
			name: 'a codex with some of the supported fields',
			filename: 'Example.node.json',
			code: '{ "node": "n8n-nodes-example.example", "categories": ["Development"] }',
		},
		{
			name: 'an empty codex',
			filename: 'Example.node.json',
			code: '{}',
		},
		{
			name: 'fields nested in a supported field are not checked',
			filename: 'Example.node.json',
			code: '{ "resources": { "somethingElse": [] } }',
		},
		{
			name: 'a path in a nested directory',
			filename: 'nodes/Example/Example.node.json',
			code: '{ "node": "n8n-nodes-example.example" }',
		},
		{
			name: 'a JSON file that is not a codex file is ignored',
			filename: 'package.json',
			code: '{ "name": "n8n-nodes-example", "version": "1.0.0" }',
		},
	],
	invalid: [
		{
			name: 'an unsupported field',
			filename: 'Example.node.json',
			code: '{ "node": "n8n-nodes-example.example", "subcategories": {} }',
			errors: [{ messageId: 'unsupportedCodexField', data: { field: 'subcategories' } }],
		},
		{
			name: 'each unsupported field is reported',
			filename: 'Example.node.json',
			code: '{ "node": "n8n-nodes-example.example", "icon": "icon.svg", "tags": ["a"] }',
			errors: [
				{ messageId: 'unsupportedCodexField', data: { field: 'icon' } },
				{ messageId: 'unsupportedCodexField', data: { field: 'tags' } },
			],
		},
		{
			name: 'a field that differs only in casing',
			filename: 'Example.node.json',
			code: '{ "Categories": ["Development"] }',
			errors: [{ messageId: 'unsupportedCodexField', data: { field: 'Categories' } }],
		},
		{
			name: 'an unsupported field in a codex in a nested directory',
			filename: 'nodes/Example/Example.node.json',
			code: '{ "node": "n8n-nodes-example.example", "version": 1 }',
			errors: [{ messageId: 'unsupportedCodexField', data: { field: 'version' } }],
		},
	],
});
