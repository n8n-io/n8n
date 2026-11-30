import assert from 'node:assert/strict';
import { it } from 'node:test';
import { determinePatchRelease } from './determine-version-info.mjs';

it('accepts the next patch without a v2 pointer', () => {
	assert.deepEqual(determinePatchRelease('2.50.3', '2.50.4'), {
		previous_version: '2.50.3',
		version: '2.50.4',
	});
});

it('allows a retry of the patch at the v2 pointer', () => {
	assert.equal(determinePatchRelease('2.50.3', '2.50.4', '2.50.4').version, '2.50.4');
});

it('rejects a patch older than the v2 pointer', () => {
	assert.throws(() => determinePatchRelease('2.50.3', '2.50.4', '2.50.5'), /before the v2 pointer/);
});

for (const version of [
	'2.50.3',
	'2.50.5',
	'2.51.0',
	'2.51.1',
	'3.0.0',
	'2.50.4-rc.1',
	'2.50.4+build',
]) {
	it(`rejects ${version} as the next patch after 2.50.3`, () => {
		assert.throws(
			() => determinePatchRelease('2.50.3', version),
			/Expected the next stable v2 patch/,
		);
	});
}

it('rejects a prerelease base', () => {
	assert.throws(
		() => determinePatchRelease('2.50.4-rc.1', '2.50.4'),
		/Expected the next stable v2 patch/,
	);
});
