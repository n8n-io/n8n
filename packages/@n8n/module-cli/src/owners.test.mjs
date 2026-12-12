import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isTeamHandle, ownersFile, registerOwner } from './owners.mjs';
import { repoRoot } from './scaffold.mjs';

const NAME = 'my-feature';
const PATTERN = 'packages/modules/my-feature/';

const SMALL = [
	'# n8n OWNERS',
	'*                                                       @n8n-io/qa-dx',
	'',
	'# Core',
	'packages/core/                                          @n8n-io/core-execution',
	'packages/modules/engine-v2/frontend/                    @n8n-io/core-execution',
	'packages/cli/src/workflow-runner.ts                     @n8n-io/core-execution',
	'',
	'# IAM',
	'packages/modules/roles/                                 @n8n-io/iam # the roles module',
	'packages/cli/src/auth/                                  @n8n-io/iam required',
	'',
].join('\n');

describe('isTeamHandle', () => {
	it.each(['@n8n-io/frontend', '@n8n-io/core-application', '@org/team.name_1'])(
		'accepts %s',
		(owner) => {
			expect(isTeamHandle(owner)).toBe(true);
		},
	);

	it.each(['frontend', 'n8n-io/frontend', '@n8n-io', '@n8n-io/', '@n8n-io/front end', ''])(
		'rejects "%s"',
		(owner) => {
			expect(isTeamHandle(owner)).toBe(false);
		},
	);
});

describe('registerOwner', () => {
	let root;

	const write = (content) => writeFileSync(ownersFile(root), content);
	const lines = () => readFileSync(ownersFile(root), 'utf8').split('\n');

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'module-cli-owners-'));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it('puts the line after the last module of the team', () => {
		write(SMALL);

		const result = registerOwner({ name: NAME, owner: '@n8n-io/core-execution', root });

		expect(result).toMatchObject({ edited: true, knownTeam: true });
		const written = lines();
		const at = written.indexOf(result.line);
		expect(written[at - 1]).toMatch(/^packages\/modules\/engine-v2\/frontend\//);
		expect(written[at]).toBe(
			'packages/modules/my-feature/                            @n8n-io/core-execution',
		);
	});

	it('reads a line that ends in a comment', () => {
		write(SMALL);

		const result = registerOwner({ name: NAME, owner: '@n8n-io/iam', root });

		const written = lines();
		expect(written[written.indexOf(result.line) - 1]).toMatch(/^packages\/modules\/roles\//);
	});

	it('puts the line after the last line of a team that owns no module', () => {
		write(SMALL);

		const result = registerOwner({ name: NAME, owner: '@n8n-io/qa-dx', root });

		expect(result).toMatchObject({ edited: true, knownTeam: true });
		expect(lines()[2]).toBe(result.line);
	});

	it('puts the line of an unknown team at the end, and says so', () => {
		write(SMALL);

		const result = registerOwner({ name: NAME, owner: '@n8n-io/new-team', root });

		expect(result).toMatchObject({ edited: true, knownTeam: false });
		expect(lines().slice(-3)).toEqual(['', result.line, '']);
	});

	it('adds no second line on a second run', () => {
		write(SMALL);

		registerOwner({ name: NAME, owner: '@n8n-io/iam', root });
		const once = readFileSync(ownersFile(root), 'utf8');
		const again = registerOwner({ name: NAME, owner: '@n8n-io/iam', root });

		expect(again.edited).toBe(false);
		expect(readFileSync(ownersFile(root), 'utf8')).toBe(once);
	});

	it('keeps the owner that a module already has', () => {
		write(SMALL);

		registerOwner({ name: NAME, owner: '@n8n-io/iam', root });
		const again = registerOwner({ name: NAME, owner: '@n8n-io/core-execution', root });

		expect(again.edited).toBe(false);
		expect(lines().filter((line) => line.startsWith(PATTERN))).toHaveLength(1);
	});

	// The real file, not an imitation of it: the anchors come from its lines, so a change of its
	// shape must fail here and not write a line that `ci-owners-validation.yml` rejects.
	it('adds one line to the real OWNERS file and changes no other line', () => {
		cpSync(ownersFile(repoRoot), ownersFile(root));
		const before = lines();

		const result = registerOwner({ name: NAME, owner: '@n8n-io/frontend', root });

		expect(result).toMatchObject({ edited: true, knownTeam: true });
		const after = lines();
		expect(after).toHaveLength(before.length + 1);
		expect(after.filter((line) => line !== result.line)).toEqual(before);
		expect(result.line.split(/\s+/)).toEqual([PATTERN, '@n8n-io/frontend']);
	});
});
