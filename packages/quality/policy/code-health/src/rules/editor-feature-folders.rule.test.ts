import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CodeHealthContext } from '../context.js';
import { EditorFeatureFoldersRule, featureFolderOf } from './editor-feature-folders.rule.js';

const FEATURES_DIR = 'packages/frontend/editor-ui/src/features';
const LIST_FILE = `${FEATURES_DIR}/feature-folders.txt`;

describe('EditorFeatureFoldersRule', () => {
	let rootDir: string;
	let rule: EditorFeatureFoldersRule;

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-health-feature-folders-test-'));
		rule = new EditorFeatureFoldersRule();
		writeFile(LIST_FILE, '# Comment\n\nagents\nsettings/sso\n');
		writeFile(`${FEATURES_DIR}/agents/agents.store.ts`);
		writeFile(`${FEATURES_DIR}/settings/sso/sso.store.ts`);
	});

	afterEach(() => {
		fs.rmSync(rootDir, { recursive: true, force: true });
	});

	function writeFile(file: string, content = 'export {};\n'): string {
		const fullPath = path.join(rootDir, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
		return file;
	}

	function analyze(files: Pick<CodeHealthContext, 'addedFiles' | 'changedFiles'> = {}) {
		return rule.analyze({ rootDir, ...files });
	}

	it('passes when each entry exists and the PR adds no file', () => {
		expect(analyze()).toEqual([]);
	});

	it.each([
		['a listed folder', `${FEATURES_DIR}/settings/sso/new.ts`],
		['a new folder inside a listed folder', `${FEATURES_DIR}/agents/new/new.ts`],
		[
			'a folder outside the features directory',
			'packages/frontend/editor-ui/src/experiments/x/x.ts',
		],
	])('passes when the PR adds a file in %s', (_, file) => {
		expect(analyze({ addedFiles: [writeFile(file)] })).toEqual([]);
	});

	it.each([
		['settings/billing', `${FEATURES_DIR}/settings/billing/billing.ts`],
		['billing', `${FEATURES_DIR}/billing/components/Billing.vue`],
	])('fails when the PR adds a file in the unlisted folder %s', (folder, file) => {
		const violations = analyze({ addedFiles: [writeFile(file)] });

		expect(violations).toHaveLength(1);
		expect(violations[0].file).toBe(path.join(rootDir, file));
		expect(violations[0].message).toContain(`${FEATURES_DIR}/${folder}`);
		expect(violations[0].message).toContain('pnpm n8n-module-sdk create');
		expect(violations[0].message).toContain('packages/@n8n/module-cli/frontend-module-guide.md');
	});

	it('reports an unlisted folder once', () => {
		const addedFiles = [
			writeFile(`${FEATURES_DIR}/settings/billing/a.ts`),
			writeFile(`${FEATURES_DIR}/settings/billing/b.ts`),
		];

		expect(analyze({ addedFiles, changedFiles: addedFiles })).toHaveLength(1);
	});

	it('fails when the PR only moves files into an unlisted folder', () => {
		// `ci-filter` leaves moved files out of the added files.
		const changedFiles = [writeFile(`${FEATURES_DIR}/settings/billing/moved.ts`)];

		expect(analyze({ changedFiles })).toHaveLength(1);
	});

	it('passes when the PR deletes a folder and its entry', () => {
		expect(analyze({ changedFiles: [`${FEATURES_DIR}/roles/roles.store.ts`] })).toEqual([]);
	});

	it('fails when an entry names a folder that does not exist', () => {
		fs.rmSync(path.join(rootDir, FEATURES_DIR, 'settings/sso'), { recursive: true });

		const violations = analyze();

		expect(violations).toHaveLength(1);
		expect(violations[0]).toMatchObject({ file: path.join(rootDir, LIST_FILE), line: 4 });
		expect(violations[0].message).toContain('settings/sso');
	});
});

describe('featureFolderOf', () => {
	it.each([
		[`${FEATURES_DIR}/agents/components/deep/A.vue`, 'agents'],
		[`${FEATURES_DIR}/settings/sso/sso.store.ts`, 'settings/sso'],
		[`${FEATURES_DIR}/feature-folders.txt`, undefined],
		[`${FEATURES_DIR}/settings/index.ts`, undefined],
		['packages/frontend/editor-ui/src/app/router.ts', undefined],
	])('maps %s to %s', (file, folder) => {
		expect(featureFolderOf(file)).toBe(folder);
	});
});
