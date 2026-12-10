import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { WorkflowPermissionsRule } from './workflow-permissions.rule.js';

describe('WorkflowPermissionsRule', () => {
	let rootDir: string;
	let rule: WorkflowPermissionsRule;

	function write(rel: string, content: string): string {
		const fullPath = path.join(rootDir, rel);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
		return rel;
	}

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-permissions-'));
		rule = new WorkflowPermissionsRule();
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	it('flags added workflow missing top-level permissions', async () => {
		const added = write(
			'.github/workflows/ci-new.yml',
			`name: New\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n`,
		);

		const violations = await rule.analyze({ rootDir, addedFiles: [added] });
		expect(violations).toHaveLength(1);
		expect(violations[0].message).toContain('top-level `permissions:`');
	});

	it('flags continue-on-error on required gate or upstream needed job', async () => {
		write(
			'.github/workflows/ci-pull-requests.yml',
			`name: PR\npermissions:\n  contents: read\non: pull_request\njobs:\n  unit:\n    runs-on: ubuntu-latest\n    continue-on-error: true\n    steps:\n      - run: pnpm test\n  required-checks:\n    runs-on: ubuntu-latest\n    needs: [unit]\n    steps:\n      - uses: ./.github/actions/ci-filter\n        continue-on-error: true\n        with:\n          mode: validate\n`,
		);

		const violations = await rule.analyze({ rootDir });
		expect(violations).toHaveLength(2);
	});
});
