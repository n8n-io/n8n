import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import { Node, Project, SyntaxKind } from 'ts-morph';
import type { CallExpression, SourceFile } from 'ts-morph';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';

const REPOSITORY_BASE_NAMES = new Set(['BaseRepository', 'Repository']);
const QUERY_FAILED_ERROR_NAME = 'QueryFailedError';
const TEST_FILE_PATTERN = /(?:^|\/)(?:__tests__|test)\/|\.(?:test|spec)\.ts$/;
const NON_UNIT_TEST =
	/\/(?:integration|integration-tests|e2e|playwright)\/|[/.](?:integration|e2e)\.(?:test|spec)\.ts$/;
const SLEEP_EXEMPT_PACKAGES = [
	'packages/@n8n/utils/src/sleep.ts',
	'packages/@n8n/typeorm/',
	'packages/@n8n/node-cli/',
];

function toPosix(filePath: string): string {
	return filePath.split(path.sep).join('/');
}

function sleepTimer(newExpr: Node): CallExpression | undefined {
	if (!Node.isNewExpression(newExpr)) return undefined;
	if (newExpr.getExpression().getText() !== 'Promise') return undefined;
	const args = newExpr.getArguments();
	if (args.length !== 1) return undefined;

	const executor = args[0];
	if (!Node.isArrowFunction(executor) && !Node.isFunctionExpression(executor)) return undefined;

	const params = executor.getParameters();
	if (params.length !== 1) return undefined;
	const resolveName = params[0].getName();
	const body = executor.getBody();

	let callExpr: Node | undefined;
	if (Node.isCallExpression(body)) {
		callExpr = body;
	} else if (Node.isBlock(body) && body.getStatements().length === 1) {
		const stmt = body.getStatements()[0];
		if (Node.isExpressionStatement(stmt) && Node.isCallExpression(stmt.getExpression())) {
			callExpr = stmt.getExpression();
		} else if (
			Node.isReturnStatement(stmt) &&
			stmt.getExpression() &&
			Node.isCallExpression(stmt.getExpression())
		) {
			callExpr = stmt.getExpression();
		}
	}

	if (!callExpr || !Node.isCallExpression(callExpr)) return undefined;
	if (callExpr.getExpression().getText() !== 'setTimeout') return undefined;
	const firstArg = callExpr.getArguments()[0];
	if (!firstArg) return undefined;

	if (Node.isIdentifier(firstArg) && firstArg.getText() === resolveName) return callExpr;
	if (Node.isArrowFunction(firstArg) || Node.isFunctionExpression(firstArg)) {
		const thunkBody = firstArg.getBody();
		if (Node.isCallExpression(thunkBody) && thunkBody.getExpression().getText() === resolveName) {
			return callExpr;
		}
	}
	return undefined;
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

// A path-limited diff sees only the new file. Give Git both paths for a rename.
function renamedTests(rootDir: string, baseRef: string) {
	const entries = execFileSync(
		'git',
		['diff', '--find-renames', '--diff-filter=R', '--name-status', '-z', baseRef, '--'],
		{ cwd: rootDir, encoding: 'utf8' },
	).split('\0');
	const paths = new Map<string, string>();
	for (let i = 0; i + 2 < entries.length; i += 3) {
		const [, from, to] = entries.slice(i, i + 3);
		paths.set(to, from);
	}
	return paths;
}

function changedRanges(rootDir: string, baseRef: string, file: string, from?: string) {
	const diff = execFileSync(
		'git',
		[
			'--literal-pathspecs',
			'diff',
			'--find-renames',
			'--no-ext-diff',
			'--no-color',
			'-U0',
			baseRef,
			'--',
			file,
			...(from ? [from] : []),
		],
		{ cwd: rootDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
	);
	return Array.from(diff.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm), ([, line, count]) => ({
		start: Number(line),
		end: Number(line) + Number(count ?? 1) - 1,
	})).filter((range) => range.end >= range.start);
}

/**
 * Enforces persistence and hygiene rules for new code:
 * - Exported repositories compose a file-private BaseRepository instead of extending it.
 * - New code uses TransactionRunner instead of deprecated withTransaction (named or namespace).
 * - Business logic does not string-match TypeORM's QueryFailedError by error.name.
 * - New production files use `sleep` from `@n8n/utils/sleep` instead of inline setTimeout Promises.
 * - Unit tests do not add fixed delays.
 * - New CLI test files avoid `as never` casts.
 * - New editor-ui source files use `@/` instead of parent-relative `../` imports (static & dynamic).
 */
export class RepositoryCompositionRule extends BaseRule<CodeHealthContext> {
	readonly id = 'repository-composition';
	readonly name = 'Repository Composition & Added-File Hygiene';
	readonly description =
		'Added repositories must compose a file-private BaseRepository; new code must avoid deprecated withTransaction, QueryFailedError string-matching, inline setTimeout Promises, fixed delays in unit tests, `as never` in CLI tests, and `../` imports in editor-ui.';
	readonly severity = 'error' as const;

	async analyze(context: CodeHealthContext): Promise<Violation[]> {
		const { rootDir, addedFiles = [], changedFiles = [], baseRef } = context;
		const normalized = addedFiles.map((p) => toPosix(path.normalize(p)));
		const added = new Set(normalized);
		const testTargets = new Set(added);
		if (baseRef) {
			for (const file of changedFiles) testTargets.add(toPosix(path.normalize(file)));
		}
		if (testTargets.size === 0) return [];

		const violations: Violation[] = [];

		const project = new Project({
			skipAddingFilesFromTsConfig: true,
			skipFileDependencyResolution: true,
		});

		const prodTargets = normalized.filter(
			(rel) =>
				rel.startsWith('packages/') &&
				!rel.startsWith('packages/quality/policy/code-health/') &&
				rel.endsWith('.ts') &&
				!rel.endsWith('.d.ts') &&
				!TEST_FILE_PATTERN.test(rel) &&
				!rel.includes('/migrations/'),
		);

		for (const rel of prodTargets) {
			const fullPath = path.join(rootDir, rel);
			if (!fs.existsSync(fullPath)) continue;
			const file = project.addSourceFileAtPath(fullPath);
			violations.push(...this.analyzeProdFile(file, rel));
		}

		let renames: Map<string, string> | undefined;
		for (const rel of testTargets) {
			if (!rel.startsWith('packages/') || !/\.(test|spec)\.ts$/.test(rel)) continue;
			const cliTest = added.has(rel) && rel.startsWith('packages/cli/') && rel.endsWith('.test.ts');
			const unitTest = rel.startsWith('packages/cli/')
				? /^packages\/cli\/(src|test\/unit)\//.test(rel) && !rel.endsWith('.integration.test.ts')
				: !NON_UNIT_TEST.test(rel);
			if (!cliTest && !unitTest) continue;
			const fullPath = path.join(rootDir, rel);
			if (!fs.existsSync(fullPath)) continue;
			const file = project.addSourceFileAtPath(fullPath);
			if (unitTest) {
				const waits = fixedDelays(file);
				if (baseRef && waits.length) renames ??= renamedTests(rootDir, baseRef);
				const from = renames?.get(rel);
				const ranges =
					baseRef && waits.length && (from || !added.has(rel))
						? changedRanges(rootDir, baseRef, rel, from)
						: undefined;
				for (const wait of waits) {
					const first = wait.getStartLineNumber();
					const last = wait.getEndLineNumber();
					if (ranges && !ranges.some(({ start, end }) => start <= last && end >= first)) continue;
					violations.push(
						this.createViolation(
							fullPath,
							first,
							1,
							'Wait for the result or advance a fake clock instead of using a fixed delay.',
						),
					);
				}
			}
			if (!cliTest) {
				project.removeSourceFile(file);
				continue;
			}
			for (const asExpr of file.getDescendantsOfKind(SyntaxKind.AsExpression)) {
				if (asExpr.getTypeNode()?.getKind() !== SyntaxKind.NeverKeyword) continue;
				violations.push(
					this.createViolation(
						file.getFilePath(),
						asExpr.getStartLineNumber(),
						1,
						'Avoid `as never` casts in CLI tests.',
						'Use typed `mock<T>(...)` fixtures from `vitest-mock-extended` instead of `as never`.',
					),
				);
			}
		}

		const editorUiTargets = normalized.filter(
			(rel) =>
				rel.startsWith('packages/frontend/editor-ui/src/') &&
				(rel.endsWith('.ts') || rel.endsWith('.vue')),
		);
		for (const rel of editorUiTargets) {
			const fullPath = path.join(rootDir, rel);
			if (!fs.existsSync(fullPath)) continue;
			violations.push(...this.analyzeEditorUiImports(project, fullPath));
		}

		return violations;
	}

	private analyzeProdFile(file: SourceFile, relativePath: string): Violation[] {
		const violations: Violation[] = [];
		const filePath = file.getFilePath();

		for (const cls of file.getClasses()) {
			if (!cls.isExported()) continue;

			const baseName = cls.getExtends()?.getExpression().getText();
			if (!baseName) continue;

			const simpleBase = baseName.includes('.') ? baseName.split('.').at(-1) : baseName;
			if (simpleBase && REPOSITORY_BASE_NAMES.has(simpleBase)) {
				violations.push(
					this.createViolation(
						filePath,
						cls.getStartLineNumber(),
						1,
						`Exported class \`${cls.getName() ?? '<anonymous>'}\` extends \`${baseName}\`. Compose a file-private BaseRepository subclass instead so TypeORM methods do not leak across the boundary.`,
						'Hold a non-exported BaseRepository subclass as a private field and expose named use-case methods.',
					),
				);
			}
		}

		const isDbInternal = relativePath.startsWith('packages/@n8n/db/src/');
		if (!isDbInternal) {
			const dbNamespaces = new Set<string>();
			for (const imp of file.getImportDeclarations()) {
				if (imp.getModuleSpecifierValue() !== '@n8n/db') continue;
				const ns = imp.getNamespaceImport();
				if (ns) dbNamespaces.add(ns.getText());

				for (const named of imp.getNamedImports()) {
					if (named.getName() !== 'withTransaction') continue;
					violations.push(
						this.createViolation(
							filePath,
							named.getStartLineNumber(),
							1,
							'Deprecated `withTransaction` imported from `@n8n/db`.',
							'Inject `TransactionRunner` from `@n8n/db` and call `txRunner.run(ctx, async (ctx) => ...)` instead.',
						),
					);
				}
			}

			if (dbNamespaces.size > 0) {
				for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
					if (
						access.getName() === 'withTransaction' &&
						dbNamespaces.has(access.getExpression().getText())
					) {
						violations.push(
							this.createViolation(
								filePath,
								access.getStartLineNumber(),
								1,
								'Deprecated `withTransaction` accessed through `@n8n/db` namespace.',
								'Inject `TransactionRunner` from `@n8n/db` and call `txRunner.run(ctx, async (ctx) => ...)` instead.',
							),
						);
					}
				}
			}
		}

		for (const literal of file.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
			if (literal.getLiteralText() !== QUERY_FAILED_ERROR_NAME) continue;
			const parent = literal.getParent();
			if (!Node.isBinaryExpression(parent)) continue;
			const op = parent.getOperatorToken().getText();
			if (op !== '===' && op !== '==' && op !== '!==' && op !== '!=') continue;

			violations.push(
				this.createViolation(
					filePath,
					literal.getStartLineNumber(),
					1,
					"String-matching `'QueryFailedError'` leaks TypeORM internals into business logic.",
					'Translate database errors inside the repository layer into domain errors.',
				),
			);
		}

		const sleepExempt = SLEEP_EXEMPT_PACKAGES.some((prefix) => relativePath.startsWith(prefix));
		if (!sleepExempt) {
			for (const newExpr of file.getDescendantsOfKind(SyntaxKind.NewExpression)) {
				if (!sleepTimer(newExpr)) continue;
				violations.push(
					this.createViolation(
						filePath,
						newExpr.getStartLineNumber(),
						1,
						'Hand-rolled `new Promise((resolve) => setTimeout(resolve, ...))` delay.',
						'Import `sleep` from `@n8n/utils/sleep` instead.',
					),
				);
			}
		}

		return violations;
	}

	private analyzeEditorUiImports(project: Project, fullPath: string): Violation[] {
		const violations: Violation[] = [];
		const raw = fs.readFileSync(fullPath, 'utf-8');
		let scriptText = raw;
		let lineOffset = 0;

		if (fullPath.endsWith('.vue')) {
			const scriptMatch = /<script\b[^>]*>([\s\S]*?)<\/script>/i.exec(raw);
			if (!scriptMatch) return [];
			const scriptStartIdx = (scriptMatch.index ?? 0) + scriptMatch[0].indexOf('>') + 1;
			lineOffset = raw.slice(0, scriptStartIdx).split('\n').length - 1;
			scriptText = scriptMatch[1];
		}

		const virtualFile = project.createSourceFile(`${fullPath}.__virtual__.ts`, scriptText, {
			overwrite: true,
		});

		const report = (line: number, specifier: string) => {
			violations.push(
				this.createViolation(
					fullPath,
					line + lineOffset,
					1,
					`Parent-relative \`${specifier}\` import in a new \`editor-ui\` file.`,
					'Use the `@/` alias (`editor-ui/src/`) for cross-folder imports.',
				),
			);
		};

		for (const imp of virtualFile.getImportDeclarations()) {
			const spec = imp.getModuleSpecifierValue();
			if (spec.startsWith('../')) report(imp.getStartLineNumber(), spec);
		}

		for (const exp of virtualFile.getExportDeclarations()) {
			const spec = exp.getModuleSpecifierValue();
			if (spec?.startsWith('../')) report(exp.getStartLineNumber(), spec);
		}

		for (const call of virtualFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
			if (call.getExpression().getKind() !== SyntaxKind.ImportKeyword) continue;
			const arg = call.getArguments()[0];
			if (arg && (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))) {
				const spec = arg.getLiteralText();
				if (spec.startsWith('../')) report(call.getStartLineNumber(), spec);
			}
		}

		project.removeSourceFile(virtualFile);
		return violations;
	}
}
