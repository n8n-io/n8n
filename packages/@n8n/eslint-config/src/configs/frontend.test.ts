import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESLint, type Linter } from 'eslint';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { frontendConfig } from './frontend.js';

describe('frontendConfig Vue template linting', () => {
	let tempDir: string;
	let eslint: ESLint;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'eslint-frontend-config-'));
		writeFileSync(join(tempDir, 'tsconfig.json'), JSON.stringify({ include: ['*.vue'] }));
		eslint = new ESLint({
			cwd: tempDir,
			overrideConfigFile: true,
			overrideConfig: frontendConfig as Linter.Config[],
		});
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	const lintVueFile = async (fileName: string, content: string) => {
		const filePath = join(tempDir, fileName);
		writeFileSync(filePath, content);
		const [result] = await eslint.lintFiles([filePath]);
		return result.messages;
	};

	it('allows a Vue 3 SFC with a single template root element', async () => {
		const messages = await lintVueFile(
			'SingleRoot.vue',
			`<script setup lang="ts">
const label = 'hello';
</script>

<template>
	<div>{{ label }}</div>
</template>
`,
		);

		expect(messages).toEqual([]);
	});

	// COREEX-12: Vue 3 supports multiple root elements in <template>, so frontendConfig must not enforce vue/no-multiple-template-root.
	it('allows a Vue 3 SFC with multiple template root elements', async () => {
		const messages = await lintVueFile(
			'MultiRoot.vue',
			`<script setup lang="ts">
const label = 'hello';
</script>

<template>
	<header>{{ label }}</header>
	<main>content</main>
</template>
`,
		);

		expect(messages).toEqual([]);
	});

	it('still enforces Vue 3 template rules on SFCs', async () => {
		const messages = await lintVueFile(
			'MissingVForKey.vue',
			`<script setup lang="ts">
const items = ['a', 'b'];
</script>

<template>
	<ul>
		<li v-for="item in items">{{ item }}</li>
	</ul>
</template>
`,
		);

		expect(messages).toEqual([
			expect.objectContaining({
				ruleId: 'vue/require-v-for-key',
				severity: 2,
			}),
		]);
	});
});
