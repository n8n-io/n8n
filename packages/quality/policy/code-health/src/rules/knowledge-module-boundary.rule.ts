import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import { Node, SyntaxKind } from 'ts-morph';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import {
	CLI_PATH,
	MODULES_PATH,
	importReferences,
	isWithin,
	loadCliFiles,
	resolveLocalImport,
} from '../utils/cli-imports.js';

function isTestFile(rootDir: string, filePath: string): boolean {
	return (
		isWithin(path.join(rootDir, CLI_PATH, 'test'), filePath) ||
		filePath.split(path.sep).includes('__tests__') ||
		/\.(?:test|spec)\.ts$/.test(filePath)
	);
}

/**
 * Enforces the knowledge module boundary:
 * - Production files in `modules/knowledge` must not import from `modules/agents`.
 * - Files outside `modules/knowledge` must not re-export symbols from `modules/knowledge`
 *   (directly via `export ... from` or indirectly via `import ...; export { ... }`).
 */
export class KnowledgeModuleBoundaryRule extends BaseRule<CodeHealthContext> {
	readonly id = 'knowledge-module-boundary';
	readonly name = 'Knowledge Module Boundary';
	readonly description =
		'The knowledge module must not import from modules/agents, and consumers must not re-export symbols from modules/knowledge.';
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const cliPath = path.join(rootDir, CLI_PATH);
		const { files, options } = loadCliFiles(rootDir, [`${cliPath}/src/**/*.ts`]);
		const knowledgePath = path.join(rootDir, MODULES_PATH, 'knowledge');
		const agentsPath = path.join(rootDir, MODULES_PATH, 'agents');

		const violations: Violation[] = [];

		for (const file of files) {
			const filePath = file.getFilePath();
			if (isTestFile(rootDir, filePath)) continue;

			const fromKnowledge = isWithin(knowledgePath, filePath);

			if (fromKnowledge) {
				for (const reference of importReferences(file)) {
					const target = resolveLocalImport(rootDir, filePath, reference.specifier, options);
					if (!target || !isWithin(agentsPath, target)) continue;

					violations.push(
						this.createViolation(
							filePath,
							reference.line,
							1,
							`The knowledge module must not import from modules/agents: "${reference.specifier}".`,
							'Define a consumer-agnostic contract in modules/knowledge and register the adapter from the consumer.',
						),
					);
				}

				continue;
			}

			// Track local bindings imported from modules/knowledge to catch indirect re-exports.
			const knowledgeBindings = new Map<string, string>();
			for (const imp of file.getImportDeclarations()) {
				const specifier = imp.getModuleSpecifierValue();
				const target = resolveLocalImport(rootDir, filePath, specifier, options);
				if (!target || !isWithin(knowledgePath, target)) continue;

				const defaultImport = imp.getDefaultImport();
				if (defaultImport) knowledgeBindings.set(defaultImport.getText(), specifier);

				const nsImport = imp.getNamespaceImport();
				if (nsImport) knowledgeBindings.set(nsImport.getText(), specifier);

				for (const named of imp.getNamedImports()) {
					const localName = named.getAliasNode()?.getText() ?? named.getName();
					knowledgeBindings.set(localName, specifier);
				}
			}

			for (const exportDecl of file.getDescendantsOfKind(SyntaxKind.ExportDeclaration)) {
				const specifierNode = exportDecl.getModuleSpecifier();
				if (specifierNode && Node.isStringLiteral(specifierNode)) {
					const specifier = specifierNode.getLiteralText();
					const target = resolveLocalImport(rootDir, filePath, specifier, options);
					if (!target || !isWithin(knowledgePath, target)) continue;

					violations.push(
						this.createViolation(
							filePath,
							exportDecl.getStartLineNumber(),
							1,
							`Re-exporting from modules/knowledge is not allowed outside the knowledge module: "${specifier}".`,
							'Import directly from @/modules/knowledge at the consumer site instead of re-exporting it.',
						),
					);
					continue;
				}

				for (const named of exportDecl.getNamedExports()) {
					const localName = named.getName();
					const sourceSpec = knowledgeBindings.get(localName);
					if (!sourceSpec) continue;

					violations.push(
						this.createViolation(
							filePath,
							named.getStartLineNumber(),
							1,
							`Indirect re-export of \`${localName}\` from modules/knowledge ("${sourceSpec}") is not allowed outside the knowledge module.`,
							'Import directly from @/modules/knowledge at the consumer site instead of re-exporting it.',
						),
					);
				}
			}
		}

		return violations;
	}
}
