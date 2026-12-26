import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as helpers from './github-helpers.mjs';

const versions = { stable: '3.4.1', beta: '3.5.0' };
const releaseTag = (version) => (version ? { version, tag: `n8n@${version}` } : null);
const resolveReleaseTagForTrack = mock.fn((track) => releaseTag(versions[track]));

mock.module('./github-helpers.mjs', {
	namedExports: {
		...helpers,
		resolveReleaseTagForTrack,
		writeGithubOutput: () => {},
	},
});

const { determineTrack } = await import('./determine-version-info.mjs');

describe('determineTrack', () => {
	it('allows patch releases on stable', () => {
		assert.deepEqual(determineTrack('3.4.2'), {
			track: 'stable',
			version: '3.4.2',
			previous_version: '3.4.1',
			bump: 'patch',
			new_stable_version: null,
			release_type: 'stable',
			rc_branch: 'release-candidate/3.4.x',
		});
	});

	it('allows patch releases on beta', () => {
		assert.deepEqual(determineTrack('3.5.1'), {
			track: 'beta',
			version: '3.5.1',
			previous_version: '3.5.0',
			bump: 'patch',
			new_stable_version: null,
			release_type: 'stable',
			rc_branch: 'release-candidate/3.5.x',
		});
	});

	it('allows skipping patch versions', () => {
		const output = determineTrack('3.4.3');
		assert.equal(output.track, 'stable');
		assert.equal(output.previous_version, '3.4.1');
		assert.equal(output.bump, 'patch');
		assert.equal(output.rc_branch, 'release-candidate/3.4.x');
	});

	it('rejects skipping minor versions', () => {
		assert.throws(() => determineTrack('3.7.0'), /more than one increment/);
	});

	it('rejects a major version change', () => {
		assert.throws(() => determineTrack('4.0.0'), /Major version bumps are not allowed/);
	});

	it('rejects an invalid version', () => {
		assert.throws(() => determineTrack(''), /Package semver not valid/);
	});

	it('releases a new minor to beta and promotes the previous beta', () => {
		assert.deepEqual(determineTrack('3.6.0'), {
			track: 'beta',
			version: '3.6.0',
			previous_version: '3.5.0',
			bump: 'minor',
			new_stable_version: '3.5.0',
			release_type: 'stable',
			rc_branch: 'release-candidate/3.6.x',
		});
	});

	it('sets the release type for a release candidate', () => {
		const output = determineTrack('3.5.1-rc.1');
		assert.equal(output.track, 'beta');
		assert.equal(output.previous_version, '3.5.0');
		assert.equal(output.bump, 'patch');
		assert.equal(output.new_stable_version, null);
		assert.equal(output.release_type, 'rc');
		assert.equal(output.rc_branch, 'release-candidate/3.5.x');
	});

	it('sets the release type for an experimental release', () => {
		const output = determineTrack('3.4.1-exp.0');
		assert.equal(output.track, 'stable');
		assert.equal(output.previous_version, '3.4.1');
		assert.equal(output.bump, 'patch');
		assert.equal(output.new_stable_version, null);
		assert.equal(output.release_type, 'rc');
		assert.equal(output.rc_branch, 'release-candidate/3.4.x');
	});
});
