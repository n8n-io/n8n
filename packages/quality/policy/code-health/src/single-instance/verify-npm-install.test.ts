import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
	buildNpmInstallManifest,
	closureOf,
	expectedNpmDuplicateReason,
	findWorkspacePackageJsonFiles,
	filesTriggerFullRun,
	matchChangedFiles,
	resolveTargets,
} from './verify-npm-install.js';

function attributedCopy(requiredBy: string | null, range: string | null) {
	return {
		version: '1.0.0',
		path: 'node_modules/example',
		requiredBy,
		range,
		section: requiredBy ? ('dependencies' as const) : null,
		isWorkspace: false,
		inPnpmStore: false,
	};
}

describe('expectedNpmDuplicateReason', () => {
<<<<<<< HEAD
	it('allows the exact known form-data origins', () => {
=======
	it('allows the exact Zod origins in the release install', () => {
		expect(
			expectedNpmDuplicateReason({
				name: 'zod',
				copies: [
					attributedCopy(null, null),
					attributedCopy('@microsoft/agents-activity', '3.25.75'),
					attributedCopy('@microsoft/agents-hosting', '3.25.75'),
					attributedCopy('@modelcontextprotocol/core', '^4.2.0'),
					attributedCopy('@modelcontextprotocol/server', '^4.2.0'),
				],
			}),
		).toContain('MCP v2 requires Zod 4');
	});

	it('rejects form-data duplicates even from the previously allowed origins', () => {
>>>>>>> 0b5feee2 (ci: Apply the workspace form-data pin in the release checker (#46679))
		expect(
			expectedNpmDuplicateReason({
				name: 'form-data',
				copies: [
					attributedCopy(null, null),
					attributedCopy('@getzep/zep-cloud', '4.0.0'),
					attributedCopy('@getzep/zep-js', '4.0.0'),
				],
			}),
		).toBeUndefined();
	});

	it('rejects a changed dependency range', () => {
		expect(
			expectedNpmDuplicateReason({
				name: '@langchain/core',
				copies: [
					attributedCopy(null, null),
					attributedCopy('langchain', '^0.1.60'),
					attributedCopy('@langchain/textsplitters', '>0.2.0 <0.3.0'),
				],
			}),
		).toBeUndefined();
	});
});

describe('buildNpmInstallManifest', () => {
	it.each([
		{ pin: '  form-data: 4.0.6\n', expected: { 'form-data': '4.0.6' } },
		{ pin: '  "axios>form-data": 4.0.6\n', expected: {} },
	])('mirrors only the global form-data pin ($pin)', ({ pin, expected }) => {
		const root = mkdtempSync(join(tmpdir(), 'npm-install-overrides-test-'));
		try {
			writeFileSync(join(root, 'pnpm-workspace.yaml'), `overrides:\n  zod: 3.25.76\n${pin}`);
			const manifest = buildNpmInstallManifest(root, ['n8n-core'], {
				'n8n-core': '/tarballs/core.tgz',
				'n8n-workflow': '/tarballs/workflow.tgz',
			});
			expect(manifest).toEqual({
				name: 'single-instance-scratch',
				private: true,
				dependencies: { 'n8n-core': 'file:/tarballs/core.tgz' },
				overrides: {
					'n8n-core': 'file:/tarballs/core.tgz',
					'n8n-workflow': 'file:/tarballs/workflow.tgz',
					...expected,
				},
			});
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

/** Build a WorkspacePkg fixture from `[depName, section]` pairs (only names + sections matter). */
function ws(name: string, deps: Array<[string, string]>) {
	return {
		relDir: `packages/${name}`,
		info: {
			filePath: `/x/${name}/package.json`,
			packageName: name,
			private: false,
			deps: deps.map(([depName, section]) => ({
				name: depName,
				version: '',
				line: 1,
				usesCatalog: false,
				section,
			})),
		},
	};
}

const byName = new Map([
	[
		'a',
		ws('a', [
			['b', 'dependencies'],
			['ext', 'dependencies'],
		]),
	],
	['b', ws('b', [['c', 'peerDependencies']])],
	['c', ws('c', [['d', 'optionalDependencies']])],
	['d', ws('d', [])],
	['solo', ws('solo', [['ext', 'dependencies']])],
	['dev-only', ws('dev-only', [['a', 'devDependencies']])],
]) as unknown as Parameters<typeof closureOf>[1];

describe('findWorkspacePackageJsonFiles', () => {
	it('excludes package fixtures that are not part of the pnpm workspace', () => {
		const rootDir = resolve(process.cwd(), '../../../..');
		const files = findWorkspacePackageJsonFiles(rootDir);

		expect(files).toContain(resolve(rootDir, 'packages/quality/policy/code-health/package.json'));
		expect(files).not.toContain(
			resolve(
				rootDir,
				'packages/quality/testing/playwright/fixtures/community-packages/packages/n8n-nodes-compat-v1-1.0.0/package.json',
			),
		);
	});
});

describe('closureOf', () => {
	it('follows dependencies, peerDependencies and optionalDependencies transitively', () => {
		expect(closureOf(['a'], byName).sort()).toEqual(['a', 'b', 'c', 'd']);
	});

	it('ignores non-workspace (external) deps', () => {
		expect(closureOf(['solo'], byName).sort()).toEqual(['solo']);
	});

	it('does not follow devDependencies (they are not published)', () => {
		expect(closureOf(['dev-only'], byName).sort()).toEqual(['dev-only']);
	});

	it('terminates on a dependency cycle', () => {
		const cyclic = new Map([
			['a', ws('a', [['b', 'dependencies']])],
			['b', ws('b', [['a', 'dependencies']])],
		]) as unknown as Parameters<typeof closureOf>[1];
		expect(closureOf(['a'], cyclic).sort()).toEqual(['a', 'b']);
	});
});

describe('matchChangedFiles', () => {
	const dirs: Array<[string, string]> = [
		['pkg', 'packages/@n8n/pkg/'],
		['pkg-sub', 'packages/@n8n/pkg/sub/'],
	];

	it('maps a file to its owning package', () => {
		expect(matchChangedFiles(['packages/@n8n/pkg/src/x.ts'], dirs)).toEqual(['pkg']);
	});

	it('prefers the longest matching prefix when packages nest', () => {
		expect(matchChangedFiles(['packages/@n8n/pkg/sub/x.ts'], dirs)).toEqual(['pkg-sub']);
	});

	it('returns nothing for files outside any package', () => {
		expect(matchChangedFiles(['README.md'], dirs)).toEqual([]);
	});
});

describe('filesTriggerFullRun', () => {
	it('escalates on the catalog / root manifest', () => {
		expect(filesTriggerFullRun(['pnpm-workspace.yaml'])).toBe(true);
		expect(filesTriggerFullRun(['package.json'])).toBe(true);
	});

	it('escalates on a change to the single-instance tool itself', () => {
		expect(
			filesTriggerFullRun(['packages/quality/policy/code-health/src/single-instance/libs.ts']),
		).toBe(true);
	});

	it('does not escalate on an ordinary package source change', () => {
		expect(filesTriggerFullRun(['packages/core/src/index.ts'])).toBe(false);
	});
});

describe('resolveTargets', () => {
	it('does not mistake --report-only for a package name', () => {
		expect(resolveTargets(['a', '--report-only'], byName, '/x')).toEqual(['a']);
	});

	// Flag-only args must reach the usage error rather than silently verifying nothing.
	it('resolves no targets when only flags are passed', () => {
		expect(resolveTargets(['--report-only'], byName, '/x')).toEqual([]);
	});

	it('still expands --all alongside the flag', () => {
		expect(resolveTargets(['--all', '--report-only'], byName, '/x')?.sort()).toEqual([
			'a',
			'b',
			'c',
			'd',
			'dev-only',
			'solo',
		]);
	});
});
