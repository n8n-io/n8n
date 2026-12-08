import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	backportLabels,
	buildsOf,
	changedPins,
	readPins,
	releaseBranches,
	renderDropped,
	renderMismatches,
	unreadablePins,
} from './base-image-backport.mjs';

const digest = (char) => `sha256:${char.repeat(64)}`;
const sha = (char) => char.repeat(40);
const pin = (name, ref) => `variable "${name}" {\n  default = "${ref}"\n}\n`;

const before = [
	'variable "NODE_VERSION" { default = "26.13.1" }\n',
	pin('DHI_REF', `dhi.io/node:26.13.1-alpine3.24-dev@${digest('a')}`),
	pin('RUNTIME_IMAGE', `n8nio/base:26.13.1-${sha('1')}@${digest('a')}`),
	pin('PC_BUILDER_IMAGE', `n8nio/node-pc:26.13.1-${sha('1')}-dev@${digest('a')}`),
].join('');

describe('readPins', () => {
	it('reads the pinned images and skips the other variables', () => {
		assert.deepEqual(
			[...readPins(before).keys()],
			['DHI_REF', 'RUNTIME_IMAGE', 'PC_BUILDER_IMAGE'],
		);
	});
});

describe('buildsOf', () => {
	it('gives the commit and the Dockerfile directory of each image that n8n built', () => {
		const after = before
			.replace(`26.13.1-alpine3.24-dev@${digest('a')}`, `26.13.1-alpine3.24-dev@${digest('b')}`)
			.replace(
				`n8nio/base:26.13.1-${sha('1')}@${digest('a')}`,
				`n8nio/base:26.13.1-${sha('2')}@${digest('b')}`,
			)
			.replace(
				`node-pc:26.13.1-${sha('1')}-dev@${digest('a')}`,
				`node-pc:26.13.1-${sha('2')}-dev@${digest('b')}`,
			);
		assert.deepEqual(buildsOf(changedPins(before, after)), [
			{ commit: sha('2'), dir: 'docker/images/n8n-base', sources: ['RUNTIME_IMAGE'] },
			{ commit: sha('2'), dir: 'docker/images/node-pc', sources: ['PC_BUILDER_IMAGE'] },
		]);
	});

	it('has no build when only the images of other publishers change', () => {
		const after = before.replace(`alpine3.24-dev@${digest('a')}`, `alpine3.24-dev@${digest('b')}`);
		assert.deepEqual(buildsOf(changedPins(before, after)), []);
	});
});

describe('releaseBranches', () => {
	it('takes the branch of the highest release tag at each track tag', () => {
		const tags = new Map([
			['beta', sha('b')],
			['n8n@3.5.3', sha('a')],
			['n8n@3.5.4', sha('b')],
			['stable', sha('c')],
			['n8n@3.4.5', sha('c')],
			['n8n@3.4.10', sha('c')],
			['n8n@3.4.5-rc.1', sha('c')],
		]);
		assert.deepEqual(releaseBranches(tags), {
			beta: 'release-candidate/3.5.x',
			stable: 'release-candidate/3.4.x',
		});
	});

	it('takes the newest minor when one commit has release tags of two minors', () => {
		const tags = new Map([
			['beta', sha('b')],
			['n8n@3.4.10', sha('b')],
			['n8n@3.5.0', sha('b')],
		]);
		assert.equal(releaseBranches(tags).beta, 'release-candidate/3.5.x');
	});

	it('gives no branch when the track tag points to a commit without a release tag', () => {
		const tags = new Map([
			['beta', sha('b')],
			['n8n@3.5.4', sha('a')],
		]);
		assert.deepEqual(releaseBranches(tags), { beta: null, stable: null });
	});

	it('gives no branch when the track tag does not exist', () => {
		assert.deepEqual(releaseBranches(new Map([['n8n@3.5.4', sha('b')]])), {
			beta: null,
			stable: null,
		});
	});
});

describe('backportLabels', () => {
	const builds = [{ commit: sha('2'), dir: 'docker/images/n8n-base', sources: ['RUNTIME_IMAGE'] }];
	const branches = { beta: 'release-candidate/3.6.x', stable: 'release-candidate/3.5.x' };
	const labels = ['Backport to Beta', 'Backport to Stable', 'other'];

	it('keeps all labels when the Dockerfiles are the same on every release branch', () => {
		const result = backportLabels(labels, builds, { branches, sameDir: () => true });
		assert.deepEqual(result, { kept: labels, dropped: [] });
	});

	it('drops the label of a branch with other Dockerfiles', () => {
		const sameDir = (_commit, branch) => branch !== 'release-candidate/3.5.x';
		const { kept, dropped } = backportLabels(labels, builds, { branches, sameDir });
		assert.deepEqual(kept, ['Backport to Beta', 'other']);
		assert.equal(
			renderDropped(dropped),
			'No `Backport to Stable`: `docker/images/n8n-base` on `release-candidate/3.5.x` is not the same as at `2222222`, where master built the pinned images.',
		);
	});

	it('compares nothing without a build', () => {
		const sameDir = () => assert.fail('no comparison expected');
		assert.deepEqual(backportLabels(labels, [], { branches, sameDir }).kept, labels);
	});

	it('drops a label whose track has no release branch', () => {
		const sameDir = () => assert.fail('no comparison expected');
		const result = backportLabels(['Backport to Beta', 'other'], builds, { branches: {}, sameDir });
		assert.deepEqual(result.kept, ['other']);
		assert.equal(
			renderDropped(result.dropped),
			'No `Backport to Beta`: the `beta` tag gives no release branch, so the Dockerfiles cannot be compared.',
		);
	});
});

describe('renderMismatches', () => {
	it('names the pins, the directory and the build commit', () => {
		const builds = [
			{
				commit: sha('5'),
				dir: 'docker/images/n8n-base',
				sources: ['RUNTIME_IMAGE', 'DEBIAN_RUNTIME_IMAGE'],
			},
		];
		assert.deepEqual(renderMismatches(builds), [
			'`RUNTIME_IMAGE`, `DEBIAN_RUNTIME_IMAGE`: master built the image from `docker/images/n8n-base` at `5555555`, which is not the same as in this PR. Pin an image that master built from the same Dockerfiles.',
		]);
	});
});

describe('unreadablePins', () => {
	it('lists a changed pin of an image that n8n builds without a build commit', () => {
		const at = `@sha256:${'a'.repeat(64)}`;
		const changes = [
			{ source: 'RUNTIME_IMAGE', newest: `n8nio/base:26.13.1-${sha('1')}${at}` },
			{ source: 'DEBIAN_RUNTIME_IMAGE', newest: `n8nio/base:26.13.1-debian-${sha('1')}${at}` },
			{ source: 'PC_BUILDER_IMAGE', newest: `n8nio/node-pc:26.13.1-manual${at}` },
			{ source: 'DHI_REF', newest: `dhi.io/node:26.13.1-alpine3.24-dev${at}` },
		];
		assert.deepEqual(unreadablePins(changes), ['PC_BUILDER_IMAGE']);
	});
});
