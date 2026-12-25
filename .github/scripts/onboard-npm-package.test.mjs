import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildNpmTrustArgs, resolveOnboardPackage } from './onboard-npm-package.mjs';

describe('resolveOnboardPackage', () => {
	const projects = [
		{ name: 'n8n-monorepo', private: true, version: '3.6.0', path: '/repo' },
		{ name: 'n8n', private: true, version: '3.6.0', path: '/repo/packages/cli' },
		{
			name: '@n8n/new-pkg',
			private: false,
			version: '0.1.0',
			path: '/repo/packages/@n8n/new-pkg',
		},
	];

	it('resolves a non-private workspace package by relative path', () => {
		const pkg = resolveOnboardPackage('packages/@n8n/new-pkg', projects, '/repo');
		assert.equal(pkg.name, '@n8n/new-pkg');
	});

	it('rejects private packages', () => {
		assert.throws(
			() => resolveOnboardPackage('packages/cli', projects, '/repo'),
			/is private and cannot be published/,
		);
	});

	it('rejects unknown paths', () => {
		assert.throws(
			() => resolveOnboardPackage('packages/@n8n/missing', projects, '/repo'),
			/No workspace package found/,
		);
	});
});

describe('buildNpmTrustArgs', () => {
	it('targets n8n-io/n8n release-publish.yml in the npm environment', () => {
		assert.deepEqual(buildNpmTrustArgs('@n8n/new-pkg'), [
			'trust',
			'github',
			'@n8n/new-pkg',
			'--repo',
			'n8n-io/n8n',
			'--file',
			'release-publish.yml',
			'--env',
			'npm',
			'--allow-publish',
			'--yes',
		]);
	});
});
