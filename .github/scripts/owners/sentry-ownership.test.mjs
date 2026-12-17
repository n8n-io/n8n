import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseOwnersContent } from './owners.mjs';
import {
	buildBackendOwnership,
	renderOwnershipRules,
	toFramePaths,
	toSentryTeam,
} from './sentry-ownership.mjs';

/**
 * Run these tests by running
 *
 * node --test ./.github/scripts/owners/sentry-ownership.test.mjs
 * */

const PACKAGES = [
	{ name: 'n8n', dir: 'packages/cli' },
	{ name: 'n8n-core', dir: 'packages/core' },
	{ name: '@n8n/errors', dir: 'packages/@n8n/errors' },
	{ name: '@n8n/insights', dir: 'packages/modules/insights/backend' },
];

describe('toSentryTeam', () => {
	it('removes the org prefix from the OWNERS team handle', () => {
		assert.equal(toSentryTeam('@n8n-io/core-execution'), 'core-execution');
	});

	it('uses the alias when the Sentry slug is different', () => {
		assert.equal(toSentryTeam('@n8n-io/ai-assistant'), 'instance-ai');
		assert.equal(toSentryTeam('@n8n-io/ai-agents'), 'agent');
		assert.equal(toSentryTeam('@n8n-io/design-engineering'), 'frontend');
	});
});

describe('toFramePaths', () => {
	it('uses the package name for a package directory', () => {
		assert.deepEqual(toFramePaths('packages/core/src/execution-engine/', PACKAGES), [
			'app:///n8n-core/src/execution-engine/*',
		]);
	});

	it('uses the scoped package name for a scoped package', () => {
		assert.deepEqual(toFramePaths('packages/@n8n/errors/', PACKAGES), ['app:///@n8n/errors/*']);
	});

	it('keeps a file pattern without a wildcard', () => {
		assert.deepEqual(toFramePaths('packages/core/src/a.ts', PACKAGES), [
			'app:///n8n-core/src/a.ts',
		]);
	});

	it('maps the cli package root to all cli frame roots', () => {
		assert.deepEqual(toFramePaths('packages/cli/', PACKAGES), [
			'app:///src/*',
			'app:///dist/*',
			'app:///bin/*',
		]);
	});

	it('maps a cli source directory without the package name', () => {
		assert.deepEqual(toFramePaths('packages/cli/src/sso/', PACKAGES), ['app:///src/sso/*']);
	});

	it('returns no paths for cli files that do not show in stack frames', () => {
		assert.deepEqual(toFramePaths('packages/cli/package.json', PACKAGES), []);
	});

	it('expands a directory above packages into the packages below it', () => {
		assert.deepEqual(toFramePaths('packages/modules/', PACKAGES), ['app:///@n8n/insights/*']);
	});
});

describe('buildBackendOwnership', () => {
	const entries = parseOwnersContent(
		[
			'*                       @n8n-io/qa-dx',
			'packages/core/          @n8n-io/core-execution',
			'packages/frontend/      @n8n-io/frontend',
			'packages/@n8n/errors/   @n8n-io/ai-assistant',
		].join('\n'),
	);

	it('drops the catch-all and patterns outside backend packages', () => {
		const { rules } = buildBackendOwnership(entries, PACKAGES);

		assert.deepEqual(rules, [
			{ pattern: 'packages/core/', team: 'core-execution' },
			{ pattern: 'packages/@n8n/errors/', team: 'instance-ai' },
		]);
	});

	it('keeps only the packages that a rule covers', () => {
		const { packages } = buildBackendOwnership(entries, PACKAGES);

		assert.deepEqual(
			packages.map((pkg) => pkg.name),
			['@n8n/errors', 'n8n-core'],
		);
	});
});

describe('renderOwnershipRules', () => {
	const output = renderOwnershipRules({
		packages: PACKAGES,
		rules: [
			{ pattern: 'packages/core/', team: 'core-execution' },
			{ pattern: 'packages/@n8n/errors/', team: 'knowledge' },
		],
	});
	const lines = output.split('\n');

	it('writes a path rule for each frame path', () => {
		assert.ok(lines.includes('path:app:///n8n-core/* #core-execution'));
	});

	it('comments out rules for teams that do not exist in Sentry', () => {
		assert.ok(lines.includes('# path:app:///@n8n/errors/* #knowledge'));
		assert.ok(lines.includes('# tags.team:knowledge #knowledge'));
	});

	it('puts the team tag rules after all path rules', () => {
		const lastPath = lines.findLastIndex((line) => line.includes('path:'));
		const firstTag = lines.findIndex((line) => line.includes('tags.team:'));

		assert.equal(lines[firstTag], 'tags.team:core-execution #core-execution');
		assert.ok(lastPath < firstTag);
	});
});
