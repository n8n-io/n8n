import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { getDigest, getImageName } from './get-manifest-digests.mjs';

describe('getImageName', () => {
	it('returns an empty string for empty input', () => {
		assert.equal(getImageName(''), '');
	});

	it('strips a tag from a standard registry reference', () => {
		assert.equal(getImageName('ghcr.io/n8n-io/n8n:nightly'), 'ghcr.io/n8n-io/n8n');
		assert.equal(
			getImageName('ghcr.io/n8n-io/runners:v3-nightly-distroless'),
			'ghcr.io/n8n-io/runners',
		);
		assert.equal(getImageName('n8n:latest'), 'n8n');
	});

	it('preserves registry ports on tagless and tagged references', () => {
		assert.equal(getImageName('localhost:5000/n8n'), 'localhost:5000/n8n');
		assert.equal(getImageName('localhost:5000/n8n:1.2.3'), 'localhost:5000/n8n');
		assert.equal(getImageName('registry.internal:8443/org/n8n'), 'registry.internal:8443/org/n8n');
		assert.equal(
			getImageName('registry.internal:8443/org/n8n:nightly'),
			'registry.internal:8443/org/n8n',
		);
	});

	it('strips digest suffixes with or without tags', () => {
		const digest = 'sha256:' + 'a'.repeat(64);
		assert.equal(getImageName(`ghcr.io/n8n-io/n8n@${digest}`), 'ghcr.io/n8n-io/n8n');
		assert.equal(getImageName(`ghcr.io/n8n-io/n8n:nightly@${digest}`), 'ghcr.io/n8n-io/n8n');
		assert.equal(getImageName(`localhost:5000/n8n@${digest}`), 'localhost:5000/n8n');
		assert.equal(getImageName(`localhost:5000/n8n:1.0@${digest}`), 'localhost:5000/n8n');
	});
});

describe('getDigest', () => {
	it('returns an empty string for empty input without invoking docker', () => {
		let called = false;
		const digest = getDigest('', () => {
			called = true;
			return Buffer.from('');
		});
		assert.equal(digest, '');
		assert.equal(called, false);
	});

	it('invokes docker via argument array and computes the sha256 digest of raw manifest bytes', () => {
		const payload = Buffer.from('{"schemaVersion":2,"manifests":[]}\n', 'utf8');
		const expected = `sha256:${createHash('sha256').update(payload).digest('hex')}`;
		let receivedCmd;
		let receivedArgs;

		const digest = getDigest('localhost:5000/n8n:nightly', (cmd, args) => {
			receivedCmd = cmd;
			receivedArgs = args;
			return payload;
		});

		assert.equal(receivedCmd, 'docker');
		assert.deepEqual(receivedArgs, [
			'buildx',
			'imagetools',
			'inspect',
			'localhost:5000/n8n:nightly',
			'--raw',
		]);
		assert.equal(digest, expected);
	});

	it('rejects image references with leading dashes or whitespace/newlines', () => {
		const noop = () => Buffer.from('');
		assert.throws(() => getDigest('--raw', noop), /Invalid image reference/);
		assert.throws(
			() => getDigest('ghcr.io/n8n-io/n8n:nightly\nextra=1', noop),
			/Invalid image reference/,
		);
		assert.throws(
			() => getDigest('ghcr.io/n8n-io/n8n:nightly extra', noop),
			/Invalid image reference/,
		);
	});
});
