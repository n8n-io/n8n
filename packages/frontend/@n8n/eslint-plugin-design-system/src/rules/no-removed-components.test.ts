import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuleTester } from '@typescript-eslint/rule-tester';
import tseslint from 'typescript-eslint';
import { afterAll, describe, expect, it } from 'vitest';
import * as vueParser from 'vue-eslint-parser';

import {
	findRemovedTemplateTagsInSource,
	NoRemovedComponentsRule,
} from './no-removed-components.js';
import { removedComponentBans, type RemovedComponentBan } from './removed-component-bans.js';

const ruleTester = new RuleTester();

const vueRuleTester = new RuleTester({
	languageOptions: {
		parser: vueParser,
		parserOptions: {
			ecmaVersion: 'latest',
			sourceType: 'module',
			parser: tseslint.parser,
			extraFileExtensions: ['.vue'],
		},
	},
});

const requireBan = (name: string): RemovedComponentBan => {
	const ban = removedComponentBans.find((entry) => entry.name === name);
	if (ban === undefined) throw new Error(`Missing removed component ban for ${name}`);
	return ban;
};

const switch2Ban = requireBan('N8nSwitch2');

const error = (name: string, ban: RemovedComponentBan) => ({
	messageId: 'noRemovedComponent' as const,
	data: { name, replacement: ban.replacement },
});

ruleTester.run('no-removed-components', NoRemovedComponentsRule, {
	valid: [
		{
			name: 'replacement import from @n8n/design-system',
			code: "import { N8nSwitch } from '@n8n/design-system';",
		},
		{
			name: 'replacement default import',
			code: "import N8nSwitch from '../N8nSwitch/Switch.vue';",
		},
		{
			name: 'replacement namespace import',
			code: "import * as N8nSwitch from './components/N8nSwitch/Switch.vue';",
		},
		{
			name: 'replacement export',
			code: "export { default as N8nSwitch } from './components/N8nSwitch/Switch.vue';",
		},
		{
			name: 'replacement namespace export and bare export all',
			code: "export * as N8nSwitch from './components/N8nSwitch/Switch.vue'; export * from './components/N8nSwitch';",
		},
		{
			name: 'replacement test stub and component lookup',
			code: "const stubs = { N8nSwitch: { name: 'N8nSwitch', template: '<button />' } }; wrapper.findComponent({ name: 'N8nSwitch' });",
		},
		{
			name: 'replacement array stubs',
			code: "const options = { global: { stubs: ['N8nSwitch', 'N8nButton'] } }; const stubs = ['N8nSwitch'];",
		},
		{
			name: 'unrelated component name',
			code: "import { N8nSelect2 } from '@n8n/design-system';",
		},
	],
	invalid: [
		{
			name: 'named import from @n8n/design-system',
			code: "import { N8nSwitch2 } from '@n8n/design-system';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'aliased import of removed name',
			code: "import { N8nSwitch2 as SwitchToggle } from '@n8n/design-system';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'local alias using removed name',
			code: "import { N8nSwitch as N8nSwitch2 } from '@n8n/design-system';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'default import using removed name',
			code: "import N8nSwitch2 from '../N8nSwitch/Switch.vue';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'namespace import using removed name',
			code: "import * as N8nSwitch2 from '../N8nSwitch/Switch.vue';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 're-exporting under removed alias',
			code: "export { default as N8nSwitch2 } from './components/N8nSwitch/Switch.vue';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'namespace re-export under removed alias',
			code: "export * as N8nSwitch2 from './components/N8nSwitch/Switch.vue';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'string-literal namespace re-export under removed alias',
			code: "export * as 'N8nSwitch2' from './components/N8nSwitch/Switch.vue';",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'local export under removed alias',
			code: 'const N8nSwitch = {}; export { N8nSwitch as N8nSwitch2 };',
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'local variable using removed name',
			code: 'const N8nSwitch2 = {};',
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'test stub key using removed name',
			code: "const stubs = { N8nSwitch2: { template: '<button />' } };",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'string-literal stub key using removed name',
			code: "const stubs = { 'N8nSwitch2': { template: '<button />' } };",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'array stubs property using removed name',
			code: "const options = { global: { stubs: ['N8nButton', 'N8nSwitch2'] } };",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'array stubs property with kebab-case removed tag and const assertion',
			code: "const options = { global: { stubs: ['n8n-switch2'] as const } };",
			errors: [error('n8n-switch2', switch2Ban)],
		},
		{
			name: 'array stubs variable using removed name',
			code: "const stubs = ['N8nSwitch2'];",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
		{
			name: 'component lookup by removed name',
			code: "wrapper.findComponent({ name: 'N8nSwitch2' });",
			errors: [error('N8nSwitch2', switch2Ban)],
		},
	],
});

vueRuleTester.run('no-removed-components in vue files', NoRemovedComponentsRule, {
	valid: [
		{
			filename: 'Component.vue',
			code: '<script setup lang="ts">\nimport { N8nSwitch } from \'@n8n/design-system\';\n</script>\n<template><N8nSwitch /></template>',
		},
		{
			filename: 'Component.vue',
			code: '<template><n8n-switch /></template>',
		},
	],
	invalid: [
		{
			filename: 'Component.vue',
			code: '<script setup lang="ts">\nimport { N8nSwitch2 } from \'@n8n/design-system\';\n</script>\n<template><N8nSwitch2 /></template>',
			errors: [error('N8nSwitch2', switch2Ban), error('N8nSwitch2', switch2Ban)],
		},
		{
			filename: 'Component.vue',
			code: '<template><n8n-switch2 /></template>',
			errors: [error('n8n-switch2', switch2Ban)],
		},
		{
			filename: 'Component.vue',
			code: '<template><n8n-switch-2 /></template>',
			errors: [error('n8n-switch-2', switch2Ban)],
		},
	],
});

// Oxlint gives the rule the text of one script block, and the rule reads the
// SFC from disk. The default parser stands in for Oxlint's script parser.
const oxlintTester = new RuleTester();
const dir = mkdtempSync(join(tmpdir(), 'no-removed-components-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
const sfcFile = (sfc: string) => {
	const filename = join(dir, `Component${count++}.vue`);
	writeFileSync(filename, sfc);
	return filename;
};

const badTemplate = '<template>\n\t<N8nSwitch2 />\n</template>\n';
const twoScripts = `<script lang="ts">\nexport default {};\n</script>\n<script setup lang="ts">\nconst b = 2;\n</script>\n${badTemplate}`;

oxlintTester.run('no-removed-components, as Oxlint runs it', NoRemovedComponentsRule, {
	valid: [
		{
			name: 'replacement component in template',
			code: 'const a = 1;',
			filename: sfcFile(
				'<script setup lang="ts">\nconst a = 1;\n</script>\n<template><N8nSwitch /></template>\n',
			),
		},
		{
			name: 'second script block does not report template twice',
			code: 'const b = 2;',
			filename: sfcFile(twoScripts),
		},
	],
	invalid: [
		{
			name: 'removed template tag in single-script SFC',
			code: 'const a = 1;',
			filename: sfcFile(`<script setup lang="ts">\nconst a = 1;\n</script>\n${badTemplate}`),
			errors: [
				{
					messageId: 'noRemovedComponentAt',
					data: { name: 'N8nSwitch2', replacement: 'N8nSwitch', line: 5, column: 2 },
				},
			],
		},
		{
			name: 'first of two script blocks reports template tag once',
			code: 'export default {};',
			filename: sfcFile(twoScripts),
			errors: [
				{
					messageId: 'noRemovedComponentAt',
					data: { name: 'N8nSwitch2', replacement: 'N8nSwitch', line: 8, column: 2 },
				},
			],
		},
	],
});

describe('findRemovedTemplateTagsInSource', () => {
	it('reports nested removed tags', () => {
		const [found] = findRemovedTemplateTagsInSource(
			'<template>\n\t<div>\n\t\t<template #slot>\n\t\t\t<N8nSwitch2 />\n\t\t</template>\n\t</div>\n</template>\n',
		);
		expect(found?.tag).toBe('N8nSwitch2');
		expect([found?.loc.start.line, found?.loc.start.column]).toEqual([4, 4]);
	});

	it('does not throw on a template that does not parse', () => {
		expect(() =>
			findRemovedTemplateTagsInSource('<template><N8nSwitch2></template>'),
		).not.toThrow();
	});
});
