import { BaseRule, loadBaseline } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import fg from 'fast-glob';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import { EDITOR_FEATURES_PATH, featureFolderOf } from '../utils/editor-features.js';

export const FEATURE_FOLDERS_LIST = 'packages/frontend/editor-ui/feature-folders.txt';

const ROOT_BASELINE = '.code-health-baseline.json';

const MODULE_SUGGESTION =
	'Run `pnpm n8n-module-sdk create` and obey packages/@n8n/module-cli/frontend-module-guide.md.';

/**
 * New features start as frontend module packages. The list of feature folders in the editor
 * shell only shrinks: a folder leaves it when the feature moves to a package.
 */
export class EditorFeatureFoldersRule extends BaseRule<CodeHealthContext> {
	readonly id = 'editor-feature-folders';
	readonly name = 'Editor Feature Folders';
	readonly description =
		'The editor shell gets no new feature folder. Each folder in editor-ui/src/features is in a list that only shrinks.';
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const featuresDir = path.join(rootDir, EDITOR_FEATURES_PATH);
		if (!fs.existsSync(featuresDir)) return [];

		this.rejectBaselineEntries(rootDir);

		const listPath = path.join(rootDir, FEATURE_FOLDERS_LIST);
		const listed = this.readList(listPath);
		const violations: Violation[] = [];
		const found = new Set<string>();

		for (const file of fg.sync('**/*', { cwd: featuresDir }).sort()) {
			const folder = featureFolderOf(file);
			if (folder === undefined) {
				violations.push(
					this.createViolation(
						path.join(featuresDir, file),
						1,
						1,
						`"${EDITOR_FEATURES_PATH}/${file}" is not in a feature folder.`,
						'Move the file into the feature folder that uses it.',
					),
				);
				continue;
			}
			if (found.has(folder)) continue;
			found.add(folder);
			if (listed.has(folder)) continue;

			violations.push(
				this.createViolation(
					path.join(featuresDir, folder),
					1,
					1,
					`"${EDITOR_FEATURES_PATH}/${folder}" is a new feature folder in the editor shell. A new feature starts as a frontend module package. ${MODULE_SUGGESTION}`,
					MODULE_SUGGESTION,
				),
			);
		}

		for (const [folder, line] of listed) {
			if (found.has(folder)) continue;
			violations.push(
				this.createViolation(
					listPath,
					line,
					1,
					`The list names "${folder}", and "${EDITOR_FEATURES_PATH}/${folder}" has no files.`,
					'Delete the line. The list only shrinks.',
				),
			);
		}

		return violations;
	}

	/** @returns each folder of the list, with its line number. */
	private readList(listPath: string): Map<string, number> {
		const listed = new Map<string, number>();
		if (!fs.existsSync(listPath)) return listed;

		fs.readFileSync(listPath, 'utf-8')
			.split('\n')
			.forEach((text, index) => {
				const folder = text.trim();
				if (folder && !folder.startsWith('#')) listed.set(folder, index + 1);
			});
		return listed;
	}

	/**
	 * The `baseline` command writes each current violation to the root baseline. An entry of this
	 * rule there permits a new folder and does not show in the list.
	 */
	private rejectBaselineEntries(rootDir: string): void {
		const baseline = loadBaseline(path.join(rootDir, ROOT_BASELINE));
		const hasEntry = Object.values(baseline?.violations ?? {}).some((entries) =>
			entries.some(({ rule }) => rule === this.id),
		);
		if (hasEntry) {
			throw new Error(
				`${ROOT_BASELINE} has entries of the rule "${this.id}". Delete them. The exceptions of this rule are the lines of ${FEATURE_FOLDERS_LIST}.`,
			);
		}
	}
}
