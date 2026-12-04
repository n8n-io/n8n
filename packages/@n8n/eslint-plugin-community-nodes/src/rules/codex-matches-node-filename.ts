import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree';
import { readdirSync } from 'node:fs';
import * as path from 'node:path';

import { findRegistrationElement } from './class-name-matches-filename.js';
import { createRule, isContainedWithin, readPackageJsonN8n, codexPathOf } from '../utils/index.js';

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
				// n8n appends "on" to the node file path, so only a `.js` node gets a
				// `.json` codex. A `.cjs` node gets `.cjson`
				const registeredPaths = (readPackageJsonN8n(context.filename).nodes ?? []).filter(
					(registeredPath) => path.extname(registeredPath) === '.js',
				);
				const expectedCodexFiles = new Set(
					registeredPaths.flatMap((registeredPath) => codexLocations(packageDir, registeredPath)),
				);

				const orphansByNode = new Map(
					registeredPaths.map((registeredPath) => [
						registeredPath,
						findOrphanCodexFiles(packageDir, registeredPath, expectedCodexFiles),
					]),
				);
				const claimCounts = new Map<string, number>();
				for (const orphan of [...orphansByNode.values()].flat()) {
					claimCounts.set(orphan, (claimCounts.get(orphan) ?? 0) + 1);
				}

				for (const [registeredPath, orphans] of orphansByNode) {
					const expected = path.basename(codexPathOf(registeredPath));
					// A file that several nodes could own is only blamed on the node it is
					// named after, so a node without a codex is not reported for another's
					const found = new Set(
						orphans
							.filter(
								(orphan) =>
									claimCounts.get(orphan) === 1 ||
									path.basename(orphan).toLowerCase() === expected.toLowerCase(),
							)
							.map((orphan) => path.basename(orphan)),
					);
					if (found.size === 0) {
						continue;
					}

					context.report({
						node: findRegistrationElement(node, registeredPath) ?? node,
						messageId: 'codexNameMismatch',
						data: {
							registeredPath,
							expected,
							found: [...found].map((name) => `"${name}"`).join(', '),
						},
					});
				}
			},
		};
	},
});

/**
 * Where the codex of a registered node can live: n8n reads it next to the node
 * file, with a `.json` extension (`dist/nodes/Slack/Slack.node.js` →
 * `Slack.node.json`), and a source checkout keeps it next to the source, one
 * `dist/` less. n8n takes the name from the node file.
 */
function codexLocations(packageDir: string, registeredPath: string): string[] {
	return [registeredPath, registeredPath.replace(/^dist\//, '')]
		.map((nodePath) => path.resolve(packageDir, codexPathOf(nodePath)))
		.filter((codexPath) => isContainedWithin(packageDir, codexPath));
}

/**
 * The `.node.json` files that no registered node uses, in the folders of a node
 * whose codex is missing from all the places n8n would read it from. Empty when
 * the node has its codex
 */
function findOrphanCodexFiles(
	packageDir: string,
	registeredPath: string,
	expectedCodexFiles: ReadonlySet<string>,
): string[] {
	const orphans: string[] = [];

	for (const codexPath of codexLocations(packageDir, registeredPath)) {
		const folder = path.dirname(codexPath);
		const fileNames = listFolder(folder);

		// Compare with the directory listing, since a case-insensitive file system
		// would find `slack.node.json` for `Slack.node.json`, which n8n on Linux does not.
		if (fileNames.includes(path.basename(codexPath))) {
			return [];
		}

		orphans.push(
			...fileNames
				.filter((fileName) => fileName.endsWith('.node.json'))
				.map((fileName) => path.resolve(folder, fileName))
				.filter((filePath) => !expectedCodexFiles.has(filePath)),
		);
	}
	// Both places are the same folder when the registered path is not under `dist/`
	return [...new Set(orphans)];
}

/** Empty when the folder does not exist */
function listFolder(folder: string): string[] {
	try {
		return readdirSync(folder);
	} catch {
		return [];
	}
}
