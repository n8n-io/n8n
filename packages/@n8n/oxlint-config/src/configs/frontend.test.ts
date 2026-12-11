import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

interface OxlintDiagnostic {
	code: string;
	severity: string;
	message: string;
	help?: string;
	labels: Array<{ span: { line: number; column: number } }>;
}

interface OxlintJsonOutput {
	diagnostics: OxlintDiagnostic[];
}

const packageDir = fileURLToPath(new URL('../../', import.meta.url));
const frontendConfigPath = fileURLToPath(new URL('./frontend.js', import.meta.url));

describe('frontendConfig', () => {
	let tempDir: string;

	before(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'oxlint-frontend-config-'));
		writeFileSync(
			join(tempDir, 'expression.ts'),
			`export const Expression = {
	resolveWithoutWorkflow(expression: string) {
		return expression;
	},
	async withStandaloneResolver<T>(fn: (resolve: (expression: string) => Promise<string>) => Promise<T>) {
		return await fn(async (expression) => expression);
	},
};
`,
		);
	});

	after(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	const lintFile = (fileName: string, content: string): OxlintDiagnostic[] => {
		const filePath = join(tempDir, fileName);
		writeFileSync(filePath, content);
		let stdout = '';
		try {
			stdout = execFileSync(
				'pnpm',
				['exec', 'oxlint', '--config', frontendConfigPath, '--format', 'json', filePath],
				{ cwd: packageDir, encoding: 'utf8' },
			);
		} catch (error) {
			if (
				typeof error === 'object' &&
				error !== null &&
				'status' in error &&
				error.status === 1 &&
				'stdout' in error &&
				typeof error.stdout === 'string'
			) {
				stdout = error.stdout;
			} else {
				throw error;
			}
		}

		const parsed = JSON.parse(stdout) as OxlintJsonOutput;
		return parsed.diagnostics.filter((d) => d.code === 'eslint(no-restricted-properties)');
	};

	it('rejects Expression.resolveWithoutWorkflow in TypeScript files', () => {
		const diagnostics = lintFile(
			'invalid.ts',
			`import { Expression, Expression as Expr } from './expression';
import * as Workflow from './expression';

Expression.resolveWithoutWorkflow('{{ 1 }}');
Expression['resolveWithoutWorkflow']('{{ 1 }}');
Expression?.resolveWithoutWorkflow('{{ 1 }}');
const { resolveWithoutWorkflow } = Expression;
resolveWithoutWorkflow('{{ 1 }}');
Expr.resolveWithoutWorkflow('{{ 1 }}');
Workflow.Expression.resolveWithoutWorkflow('{{ 1 }}');
`,
		);

		assert.deepEqual(
			diagnostics.map((d) => ({
				line: d.labels[0]?.span.line,
				severity: d.severity,
				hasReplacementHint: d.help?.includes('Expression.withStandaloneResolver') ?? false,
			})),
			[
				{ line: 4, severity: 'error', hasReplacementHint: true },
				{ line: 5, severity: 'error', hasReplacementHint: true },
				{ line: 6, severity: 'error', hasReplacementHint: true },
				{ line: 7, severity: 'error', hasReplacementHint: true },
				{ line: 9, severity: 'error', hasReplacementHint: true },
				{ line: 10, severity: 'error', hasReplacementHint: true },
			],
		);
	});

	it('rejects Expression.resolveWithoutWorkflow in Vue SFC script blocks', () => {
		const diagnostics = lintFile(
			'InvalidComponent.vue',
			`<script setup lang="ts">
import { Expression } from './expression';

const value = Expression.resolveWithoutWorkflow('{{ 1 }}');
</script>

<template>
	<div>{{ value }}</div>
</template>
`,
		);

		assert.deepEqual(
			diagnostics.map((d) => ({
				line: d.labels[0]?.span.line,
				severity: d.severity,
				hasReplacementHint: d.help?.includes('Expression.withStandaloneResolver') ?? false,
			})),
			[{ line: 4, severity: 'error', hasReplacementHint: true }],
		);
	});

	it('allows Expression.withStandaloneResolver and spying on resolveWithoutWorkflow by name', () => {
		const diagnostics = lintFile(
			'valid.test.ts',
			`import { Expression } from './expression';

declare const vi: { spyOn: (target: object, method: string) => unknown };

vi.spyOn(Expression, 'resolveWithoutWorkflow');
void Expression.withStandaloneResolver(async (resolve) => await resolve('{{ 1 }}'));
`,
		);

		assert.deepEqual(diagnostics, []);
	});
});
