import type { ErrorEvent } from '@sentry/core';

import { TeamOwnership, UNOWNED_TEAM } from '../ownership/team-ownership';

const ownership = new TeamOwnership({
	packageDirs: {
		n8n: 'packages/cli',
		'n8n-core': 'packages/core',
		'n8n-nodes-base': 'packages/nodes-base',
		'@n8n/db': 'packages/@n8n/db',
	},
	cliFrameRoots: ['src', 'dist', 'bin'],
	rules: [
		['packages/core/', 'core-execution'],
		['packages/cli/', 'core-application'],
		['packages/cli/src/modules/instance-ai/', 'instance-ai'],
		['packages/nodes-base/', 'nodes'],
		['packages/@n8n/db/', 'core-execution'],
		['packages/@n8n/db/src/migrations/', 'migrations-review'],
		['packages/cli/src/server.ts', 'iam'],
		// Last match wins, also when a general rule follows a specific rule.
		['packages/cli/src/modules/instance-ai/legacy/', 'core-application'],
	],
});

const eventWithFrames = (...filenames: string[]): ErrorEvent =>
	({
		exception: {
			values: [{ stacktrace: { frames: filenames.map((filename) => ({ filename })) } }],
		},
	}) as ErrorEvent;

describe('TeamOwnership', () => {
	describe('toRepoPath', () => {
		it.each([
			[
				'n8n-core/src/execution-engine/workflow-execute.ts',
				'packages/core/src/execution-engine/workflow-execute.ts',
			],
			['@n8n/db/src/migrations/common/1.ts', 'packages/@n8n/db/src/migrations/common/1.ts'],
			['src/modules/instance-ai/foo.ts', 'packages/cli/src/modules/instance-ai/foo.ts'],
			['dist/server.js', 'packages/cli/dist/server.js'],
		])('maps the docker image frame app:///%s to %s', (framePath, expected) => {
			expect(ownership.toRepoPath(`app:///${framePath}`)).toBe(expected);
		});

		it('maps a frame of a repository checkout to its path in the repository', () => {
			expect(ownership.toRepoPath('/home/dev/packages/n8n/packages/@n8n/db/src/index.ts')).toBe(
				'packages/@n8n/db/src/index.ts',
			);
		});

		it.each([
			['a third-party package in the docker image', 'app:///express/lib/router/index.js'],
			['a scoped third-party package in the docker image', 'app:///@sentry/node/build/index.js'],
			['an unknown cli directory', 'app:///node_modules/express/index.js'],
			['the cli package name instead of a cli directory', 'app:///n8n/src/server.ts'],
			['a third-party package in a checkout', '/home/dev/n8n/node_modules/express/index.js'],
			['a Node.js internal module', 'node:internal/process/task_queues'],
		])('ignores %s', (_, filename) => {
			expect(ownership.toRepoPath(filename)).toBeUndefined();
		});
	});

	describe('teamForRepoPath', () => {
		it.each([
			['packages/core/src/foo.ts', 'core-execution'],
			['packages/cli/src/modules/instance-ai/foo.ts', 'instance-ai'],
			['packages/cli/src/modules/instance-ai/legacy/foo.ts', 'core-application'],
			['packages/@n8n/db/src/migrations/common/1.ts', 'migrations-review'],
			['packages/cli/src/server.ts', 'iam'],
			['packages/cli/src/server.ts.map', 'core-application'],
		])('applies the last matching rule to %s', (repoPath, team) => {
			expect(ownership.teamForRepoPath(repoPath)).toBe(team);
		});

		it('returns unowned, not the OWNERS catch-all, when no rule matches', () => {
			expect(ownership.teamForRepoPath('packages/workflow/src/foo.ts')).toBe(UNOWNED_TEAM);
		});
	});

	describe('teamForEvent', () => {
		it('uses the innermost n8n frame and skips third-party frames', () => {
			const event = eventWithFrames(
				'app:///n8n-core/src/execution-engine/workflow-execute.ts',
				'app:///n8n-nodes-base/nodes/Code/Code.node.ts',
				'app:///express/lib/router/index.js',
				'node:internal/process/task_queues',
			);

			expect(ownership.teamForEvent(event)).toBe('nodes');
		});

		it('skips the frames of the error reporter, which creates errors from strings', () => {
			const event = eventWithFrames(
				'app:///src/modules/instance-ai/service.ts',
				'app:///n8n-core/src/errors/error-reporter.ts',
			);

			expect(ownership.teamForEvent(event)).toBe('instance-ai');
		});

		it('uses the main exception, which Sentry puts after its causes', () => {
			const event = {
				exception: {
					values: [
						{ stacktrace: { frames: [{ filename: 'app:///n8n-nodes-base/nodes/A/A.node.ts' }] } },
						{ stacktrace: { frames: [{ filename: 'app:///src/modules/instance-ai/a.ts' }] } },
					],
				},
			} as ErrorEvent;

			expect(ownership.teamForEvent(event)).toBe('instance-ai');
		});

		it('falls back to a cause when the main exception has no n8n frame', () => {
			const event = {
				exception: {
					values: [
						{ stacktrace: { frames: [{ filename: 'app:///n8n-nodes-base/nodes/A/A.node.ts' }] } },
						{ stacktrace: { frames: [{ filename: 'app:///express/lib/router/index.js' }] } },
					],
				},
			} as ErrorEvent;

			expect(ownership.teamForEvent(event)).toBe('nodes');
		});

		it.each([
			['an event without an exception', {} as ErrorEvent],
			['an event with only third-party frames', eventWithFrames('app:///express/index.js')],
			['an event whose n8n frame matches no rule', eventWithFrames('app:///@n8n/other/x.ts')],
		])('returns unowned for %s', (_, event) => {
			expect(ownership.teamForEvent(event)).toBe(UNOWNED_TEAM);
		});
	});
});
