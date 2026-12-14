import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EditorFeatureFoldersRule, FEATURE_FOLDERS_LIST } from './editor-feature-folders.rule.js';

const FEATURES = 'packages/frontend/editor-ui/src/features';

describe('EditorFeatureFoldersRule', () => {
	let rootDir: string;

	function write(file: string, content = '') {
		const fullPath = path.join(rootDir, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	function analyze() {
		return new EditorFeatureFoldersRule()
			.analyze({ rootDir })
			.map(({ file, line, message }) => ({ file: path.relative(rootDir, file), line, message }));
	}

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-feature-folders-'));
		write(FEATURE_FOLDERS_LIST, '# The list only shrinks.\nagents\nsettings/users\n');
		write(`${FEATURES}/agents/agents.store.ts`);
		write(`${FEATURES}/settings/users/views/UsersView.vue`);
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	it('passes when each feature folder is in the list', () => {
		expect(analyze()).toEqual([]);
	});

	it('passes when the editor has no features directory', () => {
		fs.rmSync(path.join(rootDir, FEATURES), { recursive: true });
		expect(analyze()).toEqual([]);
	});

	it('allows a new folder in a feature folder', () => {
		write(`${FEATURES}/agents/components/new/Thing.vue`);
		write(`${FEATURES}/settings/users/composables/useThing.ts`);
		expect(analyze()).toEqual([]);
	});

	it('rejects a new feature folder in a group folder, one time for the folder', () => {
		write(`${FEATURES}/settings/billing/billing.store.ts`);
		write(`${FEATURES}/settings/billing/views/BillingView.vue`);

		const violations = analyze();

		expect(violations).toHaveLength(1);
		expect(violations[0].file).toBe(`${FEATURES}/settings/billing`);
		expect(violations[0].message).toContain(
			`"${FEATURES}/settings/billing" is a new feature folder`,
		);
		expect(violations[0].message).toContain('pnpm n8n-module-sdk create');
		expect(violations[0].message).toContain('packages/@n8n/module-cli/frontend-module-guide.md');
	});

	it('rejects a new feature folder outside the group folders', () => {
		write(`${FEATURES}/billing/components/Plan.vue`);
		expect(analyze()).toMatchObject([{ file: `${FEATURES}/billing` }]);
	});

	it('rejects a file that is not in a feature folder', () => {
		write(`${FEATURES}/constants.ts`);
		write(`${FEATURES}/settings/settings.utils.ts`);

		expect(analyze()).toEqual([
			{
				file: `${FEATURES}/constants.ts`,
				line: 1,
				message: `"${FEATURES}/constants.ts" is not in a feature folder.`,
			},
			{
				file: `${FEATURES}/settings/settings.utils.ts`,
				line: 1,
				message: `"${FEATURES}/settings/settings.utils.ts" is not in a feature folder.`,
			},
		]);
	});

	it('rejects a list entry whose folder has no files', () => {
		fs.rmSync(path.join(rootDir, FEATURES, 'settings/users'), { recursive: true });

		expect(analyze()).toEqual([
			{
				file: FEATURE_FOLDERS_LIST,
				line: 3,
				message: `The list names "settings/users", and "${FEATURES}/settings/users" has no files.`,
			},
		]);
	});

	it('rejects each feature folder when the list does not exist', () => {
		fs.rmSync(path.join(rootDir, FEATURE_FOLDERS_LIST));
		expect(analyze().map(({ file }) => file)).toEqual([
			`${FEATURES}/agents`,
			`${FEATURES}/settings/users`,
		]);
	});

	it('throws when the root baseline holds an entry of this rule', () => {
		write(
			'.code-health-baseline.json',
			JSON.stringify({
				version: 1,
				violations: {
					[`${FEATURES}/billing`]: [
						{ rule: 'editor-feature-folders', line: 1, message: 'm', hash: 'h' },
					],
				},
			}),
		);

		expect(() => analyze()).toThrow('.code-health-baseline.json has entries of the rule');
	});

	it('ignores root baseline entries of other rules', () => {
		write(
			'.code-health-baseline.json',
			JSON.stringify({
				version: 1,
				violations: { 'a.ts': [{ rule: 'catalog-violations', line: 1, message: 'm', hash: 'h' }] },
			}),
		);

		expect(analyze()).toEqual([]);
	});
});
