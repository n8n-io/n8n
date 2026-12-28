import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ownersFile, ownerTeams, registerOwner } from './owners.mjs';
import { repoRoot, ScaffoldError } from './scaffold.mjs';

const NAME = 'my-feature';

const OWNERS = [
	'# Example: packages/foo/ @n8n-io/team-a',
	'*                                                       @n8n-io/qa-dx',
	'',
	'# Core',
	'packages/core/                                          @n8n-io/core-execution',
	'packages/modules/engine-v2/frontend/                    @n8n-io/core-execution',
	'packages/cli/src/workflow-runner.ts                     @n8n-io/core-execution',
	'',
	'# IAM',
	'packages/cli/src/auth/                                  @n8n-io/iam required',
	'',
].join('\n');

describe('OWNERS registration', () => {
	let root;

	const read = () => readFileSync(ownersFile(root), 'utf8');
	const register = (owner) => registerOwner({ name: NAME, owner, root });

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'module-cli-owners-'));
		writeFileSync(ownersFile(root), OWNERS);
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it('lists each team once, without the teams in comments', () => {
		expect(ownerTeams(root)).toEqual(['@n8n-io/core-execution', '@n8n-io/iam', '@n8n-io/qa-dx']);
	});

	it.each([
		['the last module of the team', '@n8n-io/core-execution', 'packages/modules/engine-v2/'],
		['the last line of a team that owns no module', '@n8n-io/iam', 'packages/cli/src/auth/'],
	])('puts the line after %s', (_place, owner, previous) => {
		const edits = register(owner);

		const lines = read().split('\n');
		const at = lines.findIndex((line) => line.startsWith('packages/modules/my-feature/'));
		expect(lines[at]).toBe(`packages/modules/my-feature/                            ${owner}`);
		expect(lines[at - 1].startsWith(previous)).toBe(true);
		expect(edits.map((edit) => edit.note)).toEqual([
			`OWNERS (packages/modules/my-feature/ ${owner})`,
		]);
	});

	it.each(['@n8n-io/team-a', '@n8n-io/typo', 'iam', ''])('refuses "%s"', (owner) => {
		expect(() => register(owner)).toThrow(ScaffoldError);
		expect(read()).toBe(OWNERS);
	});

	it('keeps the line that a module has on a second run', () => {
		register('@n8n-io/iam');
		const once = read();

		expect(register('@n8n-io/iam')).toEqual([]);
		expect(register('@n8n-io/core-execution')).toEqual([]);
		expect(read()).toBe(once);
	});

	// The real file, so a change of its format fails here and not in a new module.
	it('adds one line to the real OWNERS and changes no other line', () => {
		cpSync(ownersFile(repoRoot), ownersFile(root));
		const before = read().split('\n');
		// No fixed team: CI skips this test on a PR that only renames a team in OWNERS.
		const [team] = ownerTeams(root);

		register(team);

		const after = read().split('\n');
		const added = after.filter((line) => line.startsWith('packages/modules/my-feature/'));
		expect(added).toEqual([expect.stringMatching(/ @n8n-io\/[\w.-]+$/)]);
		expect(after.filter((line) => line !== added[0])).toEqual(before);
	});
});
