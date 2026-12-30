import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DockerConventionsRule } from './docker-conventions.rule.js';

describe('DockerConventionsRule', () => {
	let rootDir: string;
	let rule: DockerConventionsRule;

	function write(rel: string, content: string) {
		const fullPath = path.join(rootDir, rel);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docker-conventions-'));
		rule = new DockerConventionsRule();
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	it('accepts properly pinned docker-bake.hcl and clean Dockerfiles', async () => {
		const digest = 'a'.repeat(64);
		write(
			'docker/docker-bake.hcl',
			`variable "DOCKER_BUILD_BASE_IMAGE" { default = false }\nvariable "RUNTIME_IMAGE" {\n  # default = "bad"\n  default = "n8nio/base:26.13.1-abc@sha256:${digest}"\n}`,
		);
		write('docker/images/n8n/Dockerfile', 'ARG RUNTIME_IMAGE\nFROM $' + '{RUNTIME_IMAGE}\n');
		write('docker/images/n8n-base/Dockerfile', 'ARG ALPINE_IMAGE\nFROM $' + '{ALPINE_IMAGE}\n');

		expect(await rule.analyze({ rootDir })).toEqual([]);
	});

	it('rejects npm rebuild in runner Dockerfiles too', async () => {
		write('docker/images/runners/Dockerfile.distroless', 'RUN npm rebuild isolated-vm\n');

		const violations = await rule.analyze({ rootDir });
		expect(violations.map(({ message }) => message)).toEqual([
			expect.stringContaining('Avoid `npm rebuild`'),
		]);
	});

	it('flags floating tags, digest-only pins, n8n-base default pin ARGs, npm rebuild, and npx node-gyp', async () => {
		const digest = 'b'.repeat(64);
		write(
			'docker/docker-bake.hcl',
			[
				'variable "RUNTIME_IMAGE" { default = "n8nio/base:latest" }',
				`variable "ALPINE_IMAGE" { default = "alpine@sha256:${digest}" }`,
			].join('\n'),
		);
		write(
			'docker/images/n8n-base/Dockerfile',
			'ARG ALPINE_IMAGE=alpine:3.24\nRUN npm rebuild sqlite3 && npx node-gyp rebuild\n',
		);

		const violations = await rule.analyze({ rootDir });
		expect(violations).toHaveLength(5);
	});
});
