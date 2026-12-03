import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree';
import { readdirSync } from 'node:fs';
import * as path from 'node:path';

import { findRegistrationElement } from './class-name-matches-filename.js';
import { createRule, isContainedWithin, readPackageJsonN8n } from '../utils/index.js';

export const CodexMatchesNodeFilenameRule = createRule({
	name: 'codex-matches-node-filename',
	meta: {
		type: 'problem',
		docs: {
			description:
				'Ensure the .node.json codex file next to a node registered in "n8n.nodes" is named after the node file',
		},
		messages: {
			codexNameMismatch:
				'n8n loads the codex of "{{ registeredPath }}" from "{{ expected }}", which it takes from the node file name, but the folder only has {{ found }}. Rename the codex file so it is named after the node file, otherwise n8n ignores it.',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		if (!context.filename.endsWith('package.json')) {
			return {};
		}

		return {
			ObjectExpression(node: TSESTree.ObjectExpression) {
				// Only inspect the root object of the package.json file.
				if (node.parent?.type !== AST_NODE_TYPES.ExpressionStatement) {
					return;
				}

				const packageDir = path.dirname(context.filename);
				const registeredPaths = (readPackageJsonN8n(context.filename).nodes ?? []).filter(
					(registeredPath) => typeof registeredPath === 'string',
				);
				const expectedCodexFiles = new Set(
					registeredPaths.flatMap((registeredPath) => codexLocations(packageDir, registeredPath)),
				);

				for (const registeredPath of registeredPaths) {
					const mismatch = findCodexMismatch(packageDir, registeredPath, expectedCodexFiles);
					if (!mismatch) {
						continue;
					}

					context.report({
						node: findRegistrationElement(node, registeredPath) ?? node,
						messageId: 'codexNameMismatch',
						data: {
							registeredPath,
							expected: mismatch.expected,
							found: mismatch.found.map((name) => `"${name}"`).join(', '),
						},
					});
				}
			},
		};
	},
});

/**
 * Where the codex of a registered node can live: n8n reads it at
 * `${registeredPath}on` (`dist/nodes/Foo/Foo.node.js` → `Foo.node.json`), and a
 * source checkout keeps it next to the source, one `dist/` less. Mirrors
 * `DirectoryLoader` in `@n8n/core`, which takes the name from the node file.
 */
function codexLocations(packageDir: string, registeredPath: string): string[] {
	return [registeredPath, registeredPath.replace(/^dist\//, '')]
		.map((nodePath) => path.resolve(packageDir, `${nodePath}on`))
		.filter((codexPath) => isContainedWithin(packageDir, codexPath));
}

/**
 * Finds a node whose codex is misnamed: none of the places n8n would read it
 * from has it, but one of the folders holds a `.node.json` that no registered
 * node uses. A node without any codex is not reported, since the codex files
 * documentation does not require one
 */
function findCodexMismatch(
	packageDir: string,
	registeredPath: string,
	expectedCodexFiles: Set<string>,
): { expected: string; found: string[] } | null {
	const orphans: string[] = [];

	for (const codexPath of codexLocations(packageDir, registeredPath)) {
		let fileNames: string[];
		try {
			fileNames = readdirSync(path.dirname(codexPath));
		} catch {
			continue;
		}

		// Compare with the directory listing, since a case-insensitive file system
		// would find `foo.node.json` for `Foo.node.json`, which n8n on Linux does not.
		if (fileNames.includes(path.basename(codexPath))) {
			return null;
		}

		orphans.push(
			...fileNames.filter(
				(fileName) =>
					fileName.endsWith('.node.json') &&
					!expectedCodexFiles.has(path.resolve(path.dirname(codexPath), fileName)),
			),
		);
	}

	if (orphans.length === 0) {
		return null;
	}

	return { expected: path.basename(`${registeredPath}on`), found: [...new Set(orphans)] };
}
