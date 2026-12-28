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

	const lintFile = (
		fileName: string,
		content: string,
		ruleCode = 'eslint(no-restricted-properties)',
	): OxlintDiagnostic[] => {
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
		return parsed.diagnostics.filter((d) => d.code === ruleCode);
	};

	it('rejects a poll that can finish after the test', () => {
		const diagnostics = lintFile(
			'poll.test.ts',
			`import { expect, it } from 'vitest';
it('waits for the result', async () => {
	expect.poll(readResult).toBe('ready');
	await expect.poll(readResult).toBe('ready');
});`,
			'vitest(require-awaited-expect-poll)',
		);
		assert.deepEqual([...new Set(diagnostics.map((d) => d.labels[0].span.line))], [3]);
	});

	for (const [rule, body] of [
		['no-wait-for-side-effects', 'fireEvent.click(button);'],
		['no-wait-for-multiple-assertions', 'expect(a).toHaveFocus();'],
	]) {
		it(`checks waitFor callbacks with ${rule}`, () => {
			const diagnostics = lintFile(
				'wait.test.ts',
				`import { waitFor, fireEvent } from '@testing-library/vue';
it('waits for the result', async () => {
	await waitFor(() => {
		expect(a).toBeVisible();
		${body}
	});
	await fireEvent.click(button);
	await waitFor(() => { expect(a).toBe(1); });
});`,
				`testing-library(${rule})`,
			);
			assert.deepEqual(
				diagnostics.map((d) => [d.labels[0].span.line, d.severity]),
				[[5, 'error']],
			);
		});
	}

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

	it('rejects imports of the @n8n/tournament root entry point in TypeScript files', () => {
		const diagnostics = lintFile(
			'invalid-tournament.ts',
			`import { Tournament } from '@n8n/tournament';
import DefaultTournament from '@n8n/tournament';
import * as NsTournament from '@n8n/tournament';
import '@n8n/tournament';
import type { Tournament as TournamentType } from '@n8n/tournament';
export { Tournament as ReExportedTournament } from '@n8n/tournament';
export * from '@n8n/tournament';
export type { Tournament as ReExportedTournamentType } from '@n8n/tournament';
export const loadTournament = async () => await import('@n8n/tournament');

void Tournament;
void DefaultTournament;
void NsTournament;
export type UsedTournament = TournamentType;
`,
			'eslint(no-restricted-imports)',
		);

		assert.deepEqual(
			diagnostics
				.map((d) => ({
					line: d.labels[0]?.span.line,
					severity: d.severity,
					hasTransformHint: d.help?.includes('@n8n/tournament/transform') ?? false,
				}))
				.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
			[1, 2, 3, 4, 5, 6, 7, 8, 9].map((line) => ({
				line,
				severity: 'error',
				hasTransformHint: true,
			})),
		);
	});

	it('rejects imports of the @n8n/tournament root entry point in Vue SFC script blocks', () => {
		const diagnostics = lintFile(
			'InvalidTournamentComponent.vue',
			`<script setup lang="ts">
import { Tournament } from '@n8n/tournament';

export const loadTournament = async () => await import('@n8n/tournament');
void Tournament;
</script>

<template>
	<div />
</template>
`,
			'eslint(no-restricted-imports)',
		);

		assert.deepEqual(
			diagnostics
				.map((d) => ({
					line: d.labels[0]?.span.line,
					severity: d.severity,
					hasTransformHint: d.help?.includes('@n8n/tournament/transform') ?? false,
				}))
				.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
			[
				{ line: 2, severity: 'error', hasTransformHint: true },
				{ line: 4, severity: 'error', hasTransformHint: true },
			],
		);
	});

	it('allows imports from @n8n/tournament/transform', () => {
		const diagnostics = lintFile(
			'valid-tournament-transform.ts',
			`import { astVisit } from '@n8n/tournament/transform';
import type { TournamentHooks } from '@n8n/tournament/transform';
export { getExpressionCode } from '@n8n/tournament/transform';
export const loadTransform = async () => await import('@n8n/tournament/transform');

void astVisit;
export type UsedHooks = TournamentHooks;
`,
			'eslint(no-restricted-imports)',
		);

		assert.deepEqual(diagnostics, []);
	});
});
