import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';

const FEATURES_DIR = 'packages/frontend/editor-ui/src/features';
const LIST_FILE = `${FEATURES_DIR}/feature-folders.txt`;

/** Folders that only group features. Their feature folders are one level deeper. */
const GROUP_FOLDERS = new Set([
	'ai',
	'collaboration',
	'core',
	'execution',
	'integrations',
	'ndv',
	'settings',
	'shared',
	'workflows',
]);

/**
 * The feature folder of a repo-relative file, relative to the features directory,
 * for example `agents` or `settings/sso`. Undefined when the file is in no feature folder.
 */
export function featureFolderOf(file: string): string | undefined {
	if (!file.startsWith(`${FEATURES_DIR}/`)) return undefined;
	const folders = file
		.slice(FEATURES_DIR.length + 1)
		.split('/')
		.slice(0, -1);
	const depth = GROUP_FOLDERS.has(folders[0]) ? 2 : 1;
	return folders.length < depth ? undefined : folders.slice(0, depth).join('/');
}

/** Stops the editor shell from growing: a new feature starts as a frontend module. */
export class EditorFeatureFoldersRule extends BaseRule<CodeHealthContext> {
	readonly id = 'editor-feature-folders';
	readonly name = 'Editor Feature Folders';
	readonly description =
		`A PR must not add a feature folder that ${LIST_FILE} does not list, and each entry must name an existing folder.`;
	readonly severity = 'error' as const;

	analyze({ rootDir, addedFiles = [], changedFiles = [] }: CodeHealthContext): Violation[] {
		const entries = fs
			.readFileSync(path.join(rootDir, LIST_FILE), 'utf-8')
			.split('\n')
			.map((text, index) => ({ folder: text.trim(), line: index + 1 }))
			.filter(({ folder }) => folder !== '' && !folder.startsWith('#'));

		return [
			// A moved file is in the changed files only.
			...this.checkNewFolders(rootDir, entries, [...addedFiles, ...changedFiles]),
			...this.checkStaleEntries(rootDir, entries),
		];
	}

	private checkNewFolders(
		rootDir: string,
		entries: Array<{ folder: string }>,
		files: string[],
	): Violation[] {
		const known = new Set(entries.map(({ folder }) => folder));
		const violations: Violation[] = [];
		for (const file of files) {
			const folder = featureFolderOf(file);
			// The changed files also contain deleted files.
			if (!folder || known.has(folder) || !fs.existsSync(path.join(rootDir, file))) continue;

			known.add(folder);
			violations.push(
				this.createViolation(
					path.join(rootDir, file),
					1,
					1,
					`${FEATURES_DIR}/${folder} is a new feature folder in the editor shell. Create a frontend module instead: run \`pnpm n8n-module-sdk create\` and follow packages/@n8n/module-cli/frontend-module-guide.md.`,
					`If the feature must stay in the shell, add "${folder}" to ${LIST_FILE} in this PR. @n8n-io/frontend owns that list.`,
				),
			);
		}
		return violations;
	}

	private checkStaleEntries(
		rootDir: string,
		entries: Array<{ folder: string; line: number }>,
	): Violation[] {
		return entries
			.filter(({ folder }) => !fs.existsSync(path.join(rootDir, FEATURES_DIR, folder)))
			.map(({ folder, line }) =>
				this.createViolation(
					path.join(rootDir, LIST_FILE),
					line,
					1,
					`"${folder}" names a folder that does not exist in ${FEATURES_DIR}.`,
					'Remove the entry. The list only shrinks.',
				),
			);
	}
}
