import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import fg from 'fast-glob';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';

const PINNED_DIGEST = /^[^@\s]+@sha256:[a-f0-9]{64}$/;
const NON_PIN_IMAGE_VARS = new Set(['IMAGE_BASE_NAME', 'RUNNERS_IMAGE_BASE_NAME', 'IMAGE_TAG']);

const BAKE_OWNED_DOCKERFILES = [
	'docker/images/n8n/Dockerfile*',
	'docker/images/runners/Dockerfile*',
	'docker/images/base/Dockerfile*',
	'docker/images/node-pc/Dockerfile*',
];

const NATIVE_BUILD_FORBIDDEN = [
	{
		pattern: /\bnpm\s+rebuild\b/,
		message:
			'Avoid `npm rebuild` in native-module Docker stages. Invoke bundled `node-gyp.js rebuild --release` directly.',
	},
	{
		pattern: /\bnpx\s+node-gyp\b/,
		message: "Avoid `npx node-gyp` in Dockerfiles. Use npm's bundled `node-gyp.js` path directly.",
	},
];

/**
 * Enforces Docker image pin formatting and native-module build conventions:
 * - Image pin variables in `docker/docker-bake.hcl` must be plain `tag@sha256:<64-hex>` strings.
 * - Bake-owned Dockerfiles must not reintroduce default `ARG *_IMAGE=...` pins.
 * - Dockerfiles must not use `npm rebuild` or `npx node-gyp`.
 */
export class DockerConventionsRule extends BaseRule<CodeHealthContext> {
	readonly id = 'docker-conventions';
	readonly name = 'Docker Pin & Native Module Conventions';
	readonly description =
		'Enforce tag@sha256 pins in docker-bake.hcl, no default pin ARGs in bake-owned Dockerfiles, and no npm rebuild / npx node-gyp.';
	readonly severity = 'error' as const;

	async analyze(context: CodeHealthContext): Promise<Violation[]> {
		const { rootDir } = context;
		const violations: Violation[] = [];

		violations.push(...this.checkBakePins(rootDir));
		violations.push(...(await this.checkDockerfiles(rootDir)));

		return violations;
	}

	private checkBakePins(rootDir: string): Violation[] {
		const bakePath = path.join(rootDir, 'docker', 'docker-bake.hcl');
		if (!fs.existsSync(bakePath)) return [];

		const content = fs.readFileSync(bakePath, 'utf-8');
		const violations: Violation[] = [];
		const varRegex = /variable\s+"([^"]+)"\s*\{([^}]*)\}/g;

		for (const match of content.matchAll(varRegex)) {
			const varName = match[1];
			const body = match[2];
			if (NON_PIN_IMAGE_VARS.has(varName)) continue;
			if (!varName.endsWith('_IMAGE') && !varName.endsWith('_REF')) continue;

			const line = content.slice(0, match.index ?? 0).split('\n').length;
			const defaultMatch = /default\s*=\s*"([^"]*)"/.exec(body);

			if (!defaultMatch) {
				violations.push(
					this.createViolation(
						bakePath,
						line,
						1,
						`Pin variable \`${varName}\` in docker-bake.hcl must use a plain string literal default.`,
						'Write `default = "<image>:<tag>@sha256:<64-hex>"` without HCL interpolation.',
					),
				);
				continue;
			}

			const value = defaultMatch[1];
			if (value.includes('${') || !PINNED_DIGEST.test(value)) {
				violations.push(
					this.createViolation(
						bakePath,
						line,
						1,
						`Pin variable \`${varName}\` has invalid pin \`${value}\`. Pins must be plain \`tag@sha256:<64-hex>\` strings.`,
						'Pin both an explicit tag and a 64-char sha256 digest without interpolation.',
					),
				);
			}
		}

		return violations;
	}

	private async checkDockerfiles(rootDir: string): Promise<Violation[]> {
		const violations: Violation[] = [];

		const bakeOwned = new Set(await fg(BAKE_OWNED_DOCKERFILES, { cwd: rootDir, absolute: true }));
		const allDockerfiles = await fg('docker/images/**/Dockerfile*', {
			cwd: rootDir,
			absolute: true,
		});

		for (const filePath of allDockerfiles) {
			const lines = fs.readFileSync(filePath, 'utf-8').split('\n');
			const isBakeOwned = bakeOwned.has(filePath);

			for (let i = 0; i < lines.length; i++) {
				const raw = lines[i];
				const trimmed = raw.trim();
				if (trimmed.startsWith('#')) continue;

				if (isBakeOwned) {
					const argMatch = /^ARG\s+([A-Z0-9_]+(?:_IMAGE|_REF))\s*=\s*(.+)$/.exec(trimmed);
					if (argMatch) {
						violations.push(
							this.createViolation(
								filePath,
								i + 1,
								1,
								`Bake-owned Dockerfile defines a default value for \`ARG ${argMatch[1]}\`. Keep image pins in docker/docker-bake.hcl only.`,
								`Declare \`ARG ${argMatch[1]}\` with no default value.`,
							),
						);
					}
				}

				for (const { pattern, message } of NATIVE_BUILD_FORBIDDEN) {
					if (pattern.test(trimmed)) {
						violations.push(this.createViolation(filePath, i + 1, 1, message));
					}
				}
			}
		}

		return violations;
	}
}
