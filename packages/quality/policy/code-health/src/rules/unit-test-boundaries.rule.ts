import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import { Node, Project, SyntaxKind } from 'ts-morph';
import type { ImportDeclaration, SourceFile } from 'ts-morph';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { CodeHealthContext } from '../context.js';
import { sleepTimer } from './sleep-timer.js';

const CLI_UNIT = /^packages\/cli\/(?:src|test\/unit)\//;
const FIXTURE =
	/(?:^@test-integration|\btest\/integration\/shared)\/(?:db(?:\/|$)|utils\/test-(?:server|command)\b)/;

function importsFixture(declaration: ImportDeclaration): boolean {
	if (declaration.isTypeOnly()) return false;
	const named = declaration.getNamedImports();
	if (named.length && named.every((item) => item.isTypeOnly()) && !declaration.getDefaultImport())
		return false;
	return (
		FIXTURE.test(declaration.getModuleSpecifierValue()) ||
		named.some(
			(item) =>
				!item.isTypeOnly() &&
				['setupTestServer', 'setupTestCommand', 'testDb'].includes(item.getName()),
		)
	);
}

function fixedDelays(source: SourceFile) {
	const helpers = new Set<string>();
	for (const declaration of source.getImportDeclarations()) {
		const module = declaration.getModuleSpecifierValue();
		if (!['@n8n/utils/sleep', 'node:timers/promises', 'timers/promises'].includes(module)) continue;
		for (const item of declaration.getNamedImports()) {
			if (item.getName() === (module === '@n8n/utils/sleep' ? 'sleep' : 'setTimeout')) {
				helpers.add(item.getAliasNode()?.getText() ?? item.getName());
			}
		}
	}
	return source.getDescendantsOfKind(SyntaxKind.AwaitExpression).filter((wait) => {
		const expr = wait.getExpression();
		const delay =
			Node.isCallExpression(expr) && helpers.has(expr.getExpression().getText())
				? expr.getArguments()[0]
				: sleepTimer(expr)?.getArguments()[1];
		return Node.isNumericLiteral(delay) && delay.getLiteralValue() > 0;
	});
}

// Only read a diff for files with a fixed wait. A changed line can be inside a multiline call.
function changedRanges(rootDir: string, baseRef: string, file: string) {
	const diff = execFileSync('git', ['diff', '--no-ext-diff', '--unified=0', baseRef, '--', file], {
		cwd: rootDir,
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	});
	return Array.from(diff.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm), ([, line, count]) => ({
		start: Number(line),
		end: Number(line) + Number(count ?? 1) - 1,
	})).filter((range) => range.end >= range.start);
}

export class UnitTestBoundariesRule extends BaseRule<CodeHealthContext> {
	readonly id = 'unit-test-boundaries';
	readonly name = 'Unit Test Boundaries';
	readonly description =
		'Keep fixed delays out of unit tests and server and database fixtures out of CLI unit tests.';
	readonly severity = 'error' as const;

	analyze({
		rootDir,
		changedFiles = [],
		addedFiles = [],
		baseRef,
	}: CodeHealthContext): Violation[] {
		const project = new Project({ skipFileDependencyResolution: true });
		const violations: Violation[] = [];
		for (const file of changedFiles) {
			if (!file.startsWith('packages/') || !/\.(?:test|spec)\.ts$/.test(file)) continue;
			// The CLI uses the suffix, not the directory name, for tests in src.
			if (file.startsWith('packages/cli/')) {
				if (!CLI_UNIT.test(file) || file.endsWith('.integration.test.ts')) continue;
			} else if (
				/\/(?:integration|e2e|playwright)\/|\.(?:integration|e2e)\.(?:test|spec)\.ts$/.test(file)
			) {
				continue;
			}
			const path = join(rootDir, file);
			if (!existsSync(path)) continue;
			const source = project.addSourceFileAtPath(path);
			if (CLI_UNIT.test(file)) {
				for (const declaration of source.getImportDeclarations().filter(importsFixture)) {
					violations.push(
						this.createViolation(
							path,
							declaration.getStartLineNumber(),
							1,
							'Use *.integration.test.ts for CLI tests that start the test server or use the database.',
						),
					);
				}
			}
			const waits = fixedDelays(source);
			if (waits.length === 0) continue;
			const ranges =
				baseRef && !addedFiles.includes(file) ? changedRanges(rootDir, baseRef, file) : undefined;
			for (const wait of waits) {
				if (
					ranges &&
					!ranges.some(
						({ start, end }) =>
							start <= wait.getEndLineNumber() && end >= wait.getStartLineNumber(),
					)
				)
					continue;
				violations.push(
					this.createViolation(
						path,
						wait.getStartLineNumber(),
						1,
						'Do not wait for a fixed delay in a unit test.',
						'Wait for the result or advance a fake clock if the test checks a timer.',
					),
				);
			}
		}
		return violations;
	}
}
