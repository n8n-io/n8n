import { RuleTester } from '@typescript-eslint/rule-tester';

import { NodeCliVersionRule } from './node-cli-version.js';

const ruleTester = new RuleTester();

const packageJson = (nodeCliVersion: string) =>
	`{ "name": "n8n-nodes-example", "devDependencies": { "@n8n/node-cli": "${nodeCliVersion}" } }`;

ruleTester.run('node-cli-version', NodeCliVersionRule, {
	valid: [
		{
			name: 'exactly 0.23.0',
			filename: 'package.json',
			code: packageJson('0.23.0'),
		},
		{
			name: 'a caret range from 0.23.0',
			filename: 'package.json',
			code: packageJson('^0.23.0'),
		},
		{
			name: 'a later 0.x version',
			filename: 'package.json',
			code: packageJson('~0.30.1'),
		},
		{
			name: 'a 1.x version',
			filename: 'package.json',
			code: packageJson('^1.0.0'),
		},
		{
			name: 'a range that starts at 0.23.0',
			filename: 'package.json',
			code: packageJson('>=0.23.0'),
		},
		{
			name: 'a bounded range that starts at 0.23.0',
			filename: 'package.json',
			code: packageJson('>=0.23.0 <1.0.0'),
		},
		{
			name: 'alternatives that all start at 0.23.0 or later',
			filename: 'package.json',
			code: packageJson('^0.23.0 || ^1.0.0'),
		},
		{
			name: 'a prerelease of a later version',
			filename: 'package.json',
			code: packageJson('0.24.0-beta.1'),
		},
		{
			name: 'a wildcard',
			filename: 'package.json',
			code: packageJson('*'),
		},
		{
			name: 'an x-range that names no version',
			filename: 'package.json',
			code: packageJson('x'),
		},
		{
			name: 'a dist-tag',
			filename: 'package.json',
			code: packageJson('latest'),
		},
		{
			name: 'a workspace protocol',
			filename: 'package.json',
			code: packageJson('workspace:*'),
		},
		{
			name: 'no devDependencies',
			filename: 'package.json',
			code: '{ "name": "n8n-nodes-example" }',
		},
		{
			name: '@n8n/node-cli is not a devDependency',
			filename: 'package.json',
			code: '{ "devDependencies": { "typescript": "^5.0.0" } }',
		},
		{
			name: 'an old version in dependencies is not checked',
			filename: 'package.json',
			code: '{ "dependencies": { "@n8n/node-cli": "^0.22.0" } }',
		},
		{
			name: 'nested objects are not checked',
			filename: 'package.json',
			code: '{ "config": { "devDependencies": { "@n8n/node-cli": "^0.22.0" } } }',
		},
		{
			name: 'non-package.json file is ignored',
			filename: 'some-config.json',
			code: packageJson('^0.22.0'),
		},
	],
	invalid: [
		{
			name: 'a caret range below 0.23.0',
			filename: 'package.json',
			code: packageJson('^0.22.0'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '^0.22.0' } }],
		},
		{
			name: 'an exact version below 0.23.0',
			filename: 'package.json',
			code: packageJson('0.22.5'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '0.22.5' } }],
		},
		{
			name: 'a tilde range from an early version',
			filename: 'package.json',
			code: packageJson('~0.9.1'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '~0.9.1' } }],
		},
		{
			name: 'a range that starts below 0.23.0',
			filename: 'package.json',
			code: packageJson('>=0.1.0'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '>=0.1.0' } }],
		},
		{
			name: 'a range with no lower bound',
			filename: 'package.json',
			code: packageJson('<0.23.0'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '<0.23.0' } }],
		},
		{
			name: 'alternatives where one starts below 0.23.0',
			filename: 'package.json',
			code: packageJson('^0.22.0 || ^1.0.0'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '^0.22.0 || ^1.0.0' } }],
		},
		{
			name: 'alternatives where the second one is below 0.23.0',
			filename: 'package.json',
			code: packageJson('0.23.0 || 0.22.0'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '0.23.0 || 0.22.0' } }],
		},
		{
			name: 'a prerelease of 0.23.0, which is below 0.23.0',
			filename: 'package.json',
			code: packageJson('0.23.0-beta.1'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '0.23.0-beta.1' } }],
		},
		{
			name: 'a minor wildcard below 0.23.0',
			filename: 'package.json',
			code: packageJson('0.22.x'),
			errors: [{ messageId: 'nodeCliVersionTooOld', data: { version: '0.22.x' } }],
		},
	],
});
