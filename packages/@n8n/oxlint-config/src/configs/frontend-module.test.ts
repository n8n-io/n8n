import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

interface OxlintDiagnostic {
	code: string;
	severity: string;
	help?: string;
	labels: Array<{ span: { line: number } }>;
}

const packageDir = fileURLToPath(new URL('../../', import.meta.url));
const configPath = fileURLToPath(new URL('./frontend-module.js', import.meta.url));

const SHELL = 'must not import the editor shell';
const MODULE = 'must not import another frontend module';
const TOURNAMENT = '@n8n/tournament/transform';

describe('frontendModuleConfig', () => {
	let tempDir: string;

	before(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'oxlint-frontend-module-config-'));
	});

	after(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	const restrictedImports = (fileName: string, content: string): OxlintDiagnostic[] => {
		const filePath = join(tempDir, fileName);
		writeFileSync(filePath, content);
		const { stdout, stderr } = spawnSync(
			'pnpm',
			['exec', 'oxlint', '--config', configPath, '--format', 'json', filePath],
			{ cwd: packageDir, encoding: 'utf8' },
		);
		assert.ok(stdout.trim().startsWith('{'), `oxlint printed no JSON: ${stdout}${stderr}`);

		const { diagnostics } = JSON.parse(stdout) as { diagnostics: OxlintDiagnostic[] };
		return diagnostics
			.filter((d) => d.code === 'eslint(no-restricted-imports)')
			.sort((a, b) => a.labels[0].span.line - b.labels[0].span.line);
	};

	const assertReports = (diagnostics: OxlintDiagnostic[], expected: Array<[number, string]>) => {
		assert.deepEqual(
			diagnostics.map((d) => [d.labels[0].span.line, d.severity]),
			expected.map(([line]) => [line, 'error']),
		);
		for (const [index, [line, text]] of expected.entries()) {
			const help = diagnostics[index].help ?? '';
			assert.ok(help.includes(text), `line ${line}: "${help}" does not include "${text}"`);
		}
	};

	it('rejects the shell, other modules and the tournament root in TypeScript files', () => {
		const diagnostics = restrictedImports(
			'invalid.ts',
			`export { a } from '@/app/a';
export type { b } from '@/app/b';
export { c } from '@n8n/frontend-module-roles';
export type { d } from '@n8n/frontend-module-roles/roles.module';
export * from '@n8n/frontend-module-mcp';
export const e = async () => await import('@n8n/frontend-module-mcp/mcp.module');
import '@/app/f';
import '@n8n/frontend-module-mcp';
export { g } from '@n8n/tournament';
`,
		);

		assertReports(diagnostics, [
			[1, SHELL],
			[2, SHELL],
			[3, MODULE],
			[4, MODULE],
			[5, MODULE],
			[6, MODULE],
			[7, SHELL],
			[8, MODULE],
			[9, TOURNAMENT],
		]);
	});

	it('rejects type imports of the same packages in Vue SFC script blocks', () => {
		const diagnostics = restrictedImports(
			'Invalid.vue',
			`<script setup lang="ts">
import type { B } from '@/app/b';
import type { R } from '@n8n/frontend-module-roles';
import type { T } from '@n8n/tournament';
defineProps<{ b: B; r: R; t: T }>();
</script>

<template>
	<div />
</template>
`,
		);

		assertReports(diagnostics, [
			[2, SHELL],
			[3, MODULE],
			[4, TOURNAMENT],
		]);
	});

	it('names the fix in both boundary messages', () => {
		const diagnostics = restrictedImports(
			'messages.ts',
			`export { a } from '@/app/a';
export { b } from '@n8n/frontend-module-roles';
`,
		);

		assert.equal(diagnostics.length, 2);
		for (const { help = '' } of diagnostics) {
			for (const text of [
				'@n8n/stores',
				'@n8n/composables',
				'@n8n/frontend-module-sdk',
				'packages/@n8n/module-cli/frontend-module-guide.md',
			]) {
				assert.ok(help.includes(text), `"${help}" does not include "${text}"`);
			}
		}
	});

	it('allows the SDK, the platform packages and relative imports', () => {
		const diagnostics = restrictedImports(
			'valid.ts',
			`export { a } from '@n8n/frontend-module-sdk';
export type { b } from '@n8n/frontend-module-sdk/capabilities';
export { c } from '@n8n/stores/settings.store';
export { d } from '@n8n/tournament/transform';
export { e } from './local';
`,
		);

		assert.deepEqual(diagnostics, []);
	});
});
