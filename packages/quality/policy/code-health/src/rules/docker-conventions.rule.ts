import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import fg from 'fast-glob';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';

// Require an explicit tag separator before @sha256 (e.g. `n8nio/base:26.13.1@sha256:<64-hex>`).
const PINNED_TAG_AND_DIGEST = /^[^@\s]+:[^:@\s]+@sha256:[a-f0-9]{64}$/;
const NON_PIN_IMAGE_VARS = new Set([
	'IMAGE_BASE_NAME',
	'RUNNERS_IMAGE_BASE_NAME',
	'IMAGE_TAG',
	'DOCKER_BUILD_BASE_IMAGE',
]);

const BAKE_OWNED_DOCKERFILES = [
	'docker/images/n8n/Dockerfile*',
	'docker/images/runners/Dockerfile*',
	'docker/images/n8n-base/Dockerfile*',
	'docker/images/node-pc/Dockerfile*',
];

// `Dockerfile.distroless` deletes `node_modules/.modules.yaml` before rebuilding `isolated-vm`.
const NPM_REBUILD_EXEMPT_FILES = new Set(['docker/images/runners/Dockerfile.distroless']);

const NATIVE_BUILD_FORBIDDEN = [
	{
		id: 'npm-rebuild',
		pattern: /\bnpm\s+rebuild\b/,
		message:
			'Avoid `npm rebuild` in native-module Docker stages. Invoke bundled `node-gyp.js rebuild --release` directly.',
	},
	{
		id: 'npx-node-gyp',
		pattern: /\bnpx\s+node-gyp\b/,
		message: "Avoid `npx node-gyp` in Dockerfiles. Use npm's bundled `node-gyp.js` path directly.",
	},
];

interface HclVariableBlock {
	name: string;
	body: string;
	line: number;
}

/** Strips `#` and `//` line comments outside double-quoted strings, preserving newlines. */
function stripHclComments(content: string): string {
	let out = '';
	let inQuote = false;
	let escaped = false;

	for (let i = 0; i < content.length; i++) {
		const ch = content[i];
		const next = content[i + 1];

		if (inQuote) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === '"') {
				inQuote = false;
			}
			continue;
		}

		if (ch === '"') {
			inQuote = true;
			out += ch;
			continue;
		}

		if (ch === '#' || (ch === '/' && next === '/')) {
			while (i < content.length && content[i] !== '\n') i++;
			if (i < content.length) out += '\n';
			continue;
		}

		out += ch;
	}

	return out;
}

/** Brace-aware parser for top-level `variable "<name>" { ... }` blocks in HCL. */
function parseHclVariables(rawContent: string): HclVariableBlock[] {
	const content = stripHclComments(rawContent);
	const blocks: HclVariableBlock[] = [];
	const headerRegex = /variable\s+"([^"]+)"\s*\{/g;

	for (const match of content.matchAll(headerRegex)) {
		const name = match[1];
		const startIdx = match.index ?? 0;
		const bodyStart = startIdx + match[0].length;
		const line = content.slice(0, startIdx).split('\n').length;

		let depth = 1;
		let inQuote = false;
		let escaped = false;
		let endIdx = bodyStart;

		for (let i = bodyStart; i < content.length; i++) {
			const ch = content[i];
			if (inQuote) {
				if (escaped) escaped = false;
				else if (ch === '\\') escaped = true;
				else if (ch === '"') inQuote = false;
				continue;
			}
			if (ch === '"') {
				inQuote = true;
			} else if (ch === '{') {
				depth++;
			} else if (ch === '}') {
				depth--;
				if (depth === 0) {
					endIdx = i;
					break;
				}
			}
		}

		blocks.push({ name, body: content.slice(bodyStart, endIdx), line });
	}

	return blocks;
}

/**
 * Enforces Docker image pin formatting and native-module build conventions:
 * - Image pin variables in `docker/docker-bake.hcl` must be plain `image:tag@sha256:<64-hex>` strings.
 * - Bake-owned Dockerfiles must not reintroduce default `ARG *_IMAGE=...` pins.
 * - Dockerfiles must not use `npm rebuild` (in pnpm trees) or `npx node-gyp`.
 */
export class DockerConventionsRule extends BaseRule<CodeHealthContext> {
	readonly id = 'docker-conventions';
	readonly name = 'Docker Pin & Native Module Conventions';
	readonly description =
		'Enforce image:tag@sha256 pins in docker-bake.hcl, no default pin ARGs in bake-owned Dockerfiles, and no npm rebuild / npx node-gyp.';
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

		for (const block of parseHclVariables(content)) {
			if (NON_PIN_IMAGE_VARS.has(block.name)) continue;
			if (!block.name.endsWith('_IMAGE') && !block.name.endsWith('_REF')) continue;

			const defaultMatch = /\bdefault\s*=\s*"([^"]*)"/.exec(block.body);
			if (!defaultMatch) {
				violations.push(
					this.createViolation(
						bakePath,
						block.line,
						1,
						`Pin variable \`${block.name}\` in docker-bake.hcl must use a plain string literal default.`,
						'Write `default = "<image>:<tag>@sha256:<64-hex>"` without HCL interpolation.',
					),
				);
				continue;
			}

			const value = defaultMatch[1];
			if (/\$\{/.test(value) || !PINNED_TAG_AND_DIGEST.test(value)) {
				violations.push(
					this.createViolation(
						bakePath,
						block.line,
						1,
						`Pin variable \`${block.name}\` has invalid pin \`${value}\`. Pins must be plain \`<image>:<tag>@sha256:<64-hex>\` strings.`,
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
			const relPosix = path.relative(rootDir, filePath).split(path.sep).join('/');
			const lines = fs.readFileSync(filePath, 'utf-8').split('\n');
			const isBakeOwned = bakeOwned.has(filePath);

			for (let i = 0; i < lines.length; i++) {
				const trimmed = lines[i].trim();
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

				for (const { id, pattern, message } of NATIVE_BUILD_FORBIDDEN) {
					if (id === 'npm-rebuild' && NPM_REBUILD_EXEMPT_FILES.has(relPosix)) continue;
					if (pattern.test(trimmed)) {
						violations.push(this.createViolation(filePath, i + 1, 1, message));
					}
				}
			}
		}

		return violations;
	}
}
