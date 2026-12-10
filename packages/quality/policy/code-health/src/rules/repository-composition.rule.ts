import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import { Node, Project, SyntaxKind } from 'ts-morph';
import type { SourceFile } from 'ts-morph';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';

const REPOSITORY_BASE_NAMES = new Set(['BaseRepository', 'Repository']);
const TEST_FILE_PATTERN = /(?:^|\/)(?:__tests__|test)\/|\.(?:test|spec)\.ts$/;

function toPosix(filePath: string): string {
	return filePath.split(path.sep).join('/');
}

/**
 * Enforces persistence-layer composition rules on added TypeScript files:
 * - Exported repositories compose a file-private BaseRepository subclass instead of extending it.
 * - New code uses TransactionRunner instead of the deprecated withTransaction helper.
 * - Business logic does not string-match TypeORM's QueryFailedError by error.name.
 */
export class RepositoryCompositionRule extends BaseRule<CodeHealthContext> {
	readonly id = 'repository-composition';
	readonly name = 'Repository Composition & Persistence Hygiene';
	readonly description =
		'Added repositories must compose a file-private BaseRepository instead of extending it. New code must not use deprecated withTransaction or string-match QueryFailedError.';
	readonly severity = 'error' as const;

	async analyze(context: CodeHealthContext): Promise<Violation[]> {
		const { rootDir, addedFiles } = context;
		if (!addedFiles || addedFiles.length === 0) return [];

		const normalized = addedFiles.map((p) => toPosix(path.normalize(p)));
		const violations: Violation[] = [];

		const project = new Project({
			skipAddingFilesFromTsConfig: true,
			skipFileDependencyResolution: true,
		});

		const prodTargets = normalized.filter(
			(rel) =>
				rel.startsWith('packages/') &&
				rel.endsWith('.ts') &&
				!rel.endsWith('.d.ts') &&
				!TEST_FILE_PATTERN.test(rel) &&
				!rel.includes('/migrations/'),
		);

		for (const rel of prodTargets) {
			const fullPath = path.join(rootDir, rel);
			if (!fs.existsSync(fullPath)) continue;
			const file = project.addSourceFileAtPath(fullPath);
			violations.push(...this.analyzeFile(file, rel));
		}

		// Catch recurring ablation failure modes in newly added files:
		// 1) `as never` casts in added CLI tests (use typed mock<T>() fixtures instead).
		// 2) Parent-relative `../` imports in added editor-ui source files (use `@/` alias).
		const cliTestTargets = normalized.filter(
			(rel) => rel.startsWith('packages/cli/') && rel.endsWith('.test.ts'),
		);
		for (const rel of cliTestTargets) {
			const fullPath = path.join(rootDir, rel);
			if (!fs.existsSync(fullPath)) continue;
			const file = project.addSourceFileAtPath(fullPath);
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
			const lines = fs.readFileSync(fullPath, 'utf-8').split('\n');
			for (let i = 0; i < lines.length; i++) {
				if (/(?:import|export)\b[^'"\n]*\bfrom\s+['"]\.\.\//.test(lines[i])) {
					violations.push(
						this.createViolation(
							fullPath,
							i + 1,
							1,
							'Parent-relative `../` import in a new `editor-ui` file.',
							'Use the `@/` alias (`editor-ui/src/`) for cross-folder imports.',
						),
					);
				}
			}
		}

		return violations;
	}

	private analyzeFile(file: SourceFile, relativePath: string): Violation[] {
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
			for (const imp of file.getImportDeclarations()) {
				if (imp.getModuleSpecifierValue() !== '@n8n/db') continue;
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
		}

		for (const literal of file.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
			if (literal.getLiteralText() !== 'QueryFailedError') continue;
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

		return violations;
	}
}
