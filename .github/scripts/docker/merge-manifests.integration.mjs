// Run with pnpm --dir .github/scripts test:docker-registry. Requires Docker and Buildx.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { merge } from './merge-manifests.mjs';

it('publishes single and dual-platform OCI indexes only to a disposable local registry', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'release-registry-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const docker = (...args) =>
		execFileSync('docker', args, { cwd: dir, encoding: 'utf8', timeout: 90000 }).trim();
	const container = docker(
		'run',
		'-d',
		'--rm',
		'-p',
		'127.0.0.1::5000',
		'registry:3@sha256:5899cc96578f6bebce9d7cf8a910ced5f15b42ca5914544d2552ba8e89cfb92a',
	);
	t.after(() => execFileSync('docker', ['stop', container]));
	const registry = docker('port', container, '5000/tcp');
	assert.match(registry, /^127\.0\.0\.1:\d+$/);
	for (let attempt = 0; attempt < 30; attempt++) {
		const response = await fetch(`http://${registry}/v2/`, {
			signal: AbortSignal.timeout(1000),
		}).catch(() => null);
		if (response?.ok) break;
		if (attempt === 29) assert.fail('Local registry did not start');
		await delay(200);
	}
	const image = `${registry}/fixture/n8n`;
	writeFileSync(join(dir, 'Dockerfile'), 'FROM scratch\nCOPY hello /hello\n');
	writeFileSync(join(dir, 'hello'), 'fixture');
	const expected = {};
	for (const arch of ['amd64', 'arm64']) {
		writeFileSync(
			join(dir, 'docker-bake.hcl'),
			`target "n8n" {\n platforms=["linux/${arch}"]\n tags=["${image}:build-${arch}"]\n}\n`,
		);
		docker(
			'buildx',
			'bake',
			'n8n',
			'--set',
			'*.output=type=image,oci-mediatypes=true,push=true',
			'--provenance=false',
			'--sbom=false',
			'--metadata-file',
			'build.json',
		);
		t.after(() =>
			execFileSync('docker', ['image', 'rm', `${image}:build-${arch}`], { stdio: 'ignore' }),
		);
		expected[arch] = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8')).n8n[
			'containerimage.digest'
		];
		const tags = [`${image}:release`, `${image}:alias`];
		const sources = Object.values(expected).map((digest) => `${image}@${digest}`);
		const result = await merge(
			{ label: 'n8n', image, tags, sources, expected },
			join(dir, 'index.json'),
		);
		const ref = `${image}@${result.digest}`;
		assert.equal(
			docker('buildx', 'imagetools', 'inspect', '--raw', tags[1]),
			docker('buildx', 'imagetools', 'inspect', '--raw', ref),
		);
	}
});
