import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AxiosError, type AxiosResponse } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	analyzeLocalPackage,
	lintDirectory,
	toJsonReport,
	buildScanConfig,
	EXIT_CODES,
	findPackageRoot,
	formatPackageSpec,
	getExitCode,
	isLocalPath,
	isSourceUnavailable,
	parseSourceRepo,
	resolvePackage,
	resolveVersion,
	ScanInputError,
	SOURCE_FILE_PATTERNS,
} from './scanner.js';

/**
 * Build a temporary package directory on disk so we can hand it to
 * `lintDirectory` exactly the way the scanner would after extracting a
 * tarball from npm.
 */
const makeFixturePackage = (files: Record<string, string | object>) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-fixture-'));
	for (const [relativePath, contents] of Object.entries(files)) {
		const fullPath = path.join(dir, relativePath);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(
			fullPath,
			typeof contents === 'string' ? contents : JSON.stringify(contents, null, 2),
		);
	}
	return dir;
};

describe('buildScanConfig', () => {
	// CE-1606: the scan gate must register the external eslint-plugin-n8n-nodes-base
	// and apply all three rulesets, mirroring `n8n-node lint`. Assert on the
	// resolved config rather than on rule execution: under vitest the external
	// plugin resolves a different @typescript-eslint parser instance than the one
	// it was compiled against, so its AST-walking rules silently no-op in-process
	// (they run correctly when the scanner is invoked via `node`, as the CLI does).
	it('registers the external n8n-nodes-base plugin', async () => {
		const config = await buildScanConfig();
		const pluginBlock = config.find((block) => block.plugins?.['n8n-nodes-base']);

		expect(pluginBlock).toBeDefined();
		expect(pluginBlock?.plugins?.['n8n-nodes-base']?.configs).toHaveProperty('community');
		expect(pluginBlock?.plugins?.['n8n-nodes-base']?.configs).toHaveProperty('credentials');
		expect(pluginBlock?.plugins?.['n8n-nodes-base']?.configs).toHaveProperty('nodes');
	});

	it('applies each external ruleset with the correct file scoping', async () => {
		const config = await buildScanConfig();
		const ruleBlockFor = (glob: string) =>
			config.find(
				(block) =>
					block.files?.includes(glob) &&
					Object.keys(block.rules ?? {}).some((r) => r.startsWith('n8n-nodes-base/')),
			);

		// community ruleset → package.json
		expect(ruleBlockFor('package.json')).toBeDefined();
		// credentials ruleset → credentials dir at any depth (incl. dist/)
		expect(ruleBlockFor('**/credentials/**/*.ts')).toBeDefined();
		// nodes ruleset → nodes dir at any depth (incl. dist/)
		expect(ruleBlockFor('**/nodes/**/*.ts')).toBeDefined();
	});

	it('carries over the same off-overrides node-cli applies', async () => {
		const config = await buildScanConfig();
		const rules = Object.assign({}, ...config.map((block) => block.rules ?? {}));

		for (const rule of [
			'n8n-nodes-base/cred-class-field-documentation-url-miscased',
			'n8n-nodes-base/cred-class-field-type-options-password-missing',
			'n8n-nodes-base/node-class-description-inputs-wrong-regular-node',
			'n8n-nodes-base/node-class-description-outputs-wrong',
			'n8n-nodes-base/node-param-type-options-max-value-present',
		]) {
			expect(rules[rule]).toBe('off');
		}
	});
});

describe('parseSourceRepo', () => {
	const makeAttestation = (predicate: object) => [
		{
			predicateType: 'https://slsa.dev/provenance/v1',
			bundle: {
				dsseEnvelope: {
					payload: Buffer.from(JSON.stringify({ predicate })).toString('base64'),
				},
			},
		},
	];

	const commit = 'a'.repeat(40);

	it('extracts owner, repo and commit from a GitHub attestation', () => {
		const attestations = makeAttestation({
			buildDefinition: {
				resolvedDependencies: [
					{
						uri: `git+https://github.com/acme/n8n-nodes-foo@refs/heads/main`,
						digest: { gitCommit: commit },
					},
				],
			},
		});

		expect(parseSourceRepo(attestations)).toEqual({
			owner: 'acme',
			repo: 'n8n-nodes-foo',
			gitCommit: commit,
		});
	});

	it('supports repo names containing dots', () => {
		const attestations = makeAttestation({
			buildDefinition: {
				resolvedDependencies: [
					{
						uri: 'git+https://github.com/acme/n8n-nodes-foo.bar@refs/heads/main',
						digest: { gitCommit: commit },
					},
				],
			},
		});

		expect(parseSourceRepo(attestations)).toEqual({
			owner: 'acme',
			repo: 'n8n-nodes-foo.bar',
			gitCommit: commit,
		});
	});

	it('returns null for non-GitHub source hosts', () => {
		const attestations = makeAttestation({
			buildDefinition: {
				resolvedDependencies: [
					{
						uri: `git+https://gitlab.com/acme/n8n-nodes-foo@refs/heads/main`,
						digest: { gitCommit: commit },
					},
				],
			},
		});

		expect(parseSourceRepo(attestations)).toBeNull();
	});

	it('returns null when the commit digest is not a git SHA', () => {
		const attestations = makeAttestation({
			buildDefinition: {
				resolvedDependencies: [
					{
						uri: 'git+https://github.com/acme/n8n-nodes-foo@refs/heads/main',
						digest: { gitCommit: 'not-a-sha' },
					},
				],
			},
		});

		expect(parseSourceRepo(attestations)).toBeNull();
	});

	it('returns null when there is no provenance attestation', () => {
		expect(parseSourceRepo(undefined)).toBeNull();
		expect(parseSourceRepo([])).toBeNull();
		expect(parseSourceRepo([{ predicateType: 'something-else' }])).toBeNull();
	});
});

describe('resolvePackage', () => {
	it.each([
		['n8n-nodes-foo', { packageName: 'n8n-nodes-foo', version: null }],
		['n8n-nodes-foo@1.x', { packageName: 'n8n-nodes-foo', version: '1.x' }],
		['@acme/n8n-nodes-foo', { packageName: '@acme/n8n-nodes-foo', version: null }],
		['@acme/n8n-nodes-foo@beta', { packageName: '@acme/n8n-nodes-foo', version: 'beta' }],
	])('resolves %s', (spec, expected) => {
		expect(resolvePackage(spec)).toEqual(expected);
	});

	it('rejects characters outside the allowed set', () => {
		expect(() => resolvePackage('n8n-nodes-foo;rm')).toThrow('Invalid package specification');
	});
});

describe('formatPackageSpec', () => {
	it('adds the version only when there is one', () => {
		expect(formatPackageSpec('n8n-nodes-foo', '1.2.3')).toBe('n8n-nodes-foo@1.2.3');
		expect(formatPackageSpec('n8n-nodes-foo', null)).toBe('n8n-nodes-foo');
	});
});

describe('resolveVersion', () => {
	const metadata = {
		'dist-tags': { latest: '1.2.0', beta: '2.0.0-beta.1' },
		versions: { '1.0.0': {}, '1.2.0': {}, '2.0.0-beta.1': {} },
	};

	it.each([
		[null, '1.2.0'],
		['1.x', '1.2.0'],
		['beta', '2.0.0-beta.1'],
		['1.0.0', '1.0.0'],
	])('resolves %s to %s', (version, expected) => {
		expect(resolveVersion(metadata, version)).toBe(expected);
	});

	it('throws when no version matches the range', () => {
		expect(() => resolveVersion(metadata, '3.x')).toThrow('No version found matching "3.x"');
	});

	it('throws when there is no latest dist-tag', () => {
		expect(() => resolveVersion({ ...metadata, 'dist-tags': {} }, null)).toThrow(
			'No latest version found',
		);
	});
});

describe('findPackageRoot', () => {
	let fixtureDir: string | undefined;

	afterEach(() => {
		if (fixtureDir) {
			fs.rmSync(fixtureDir, { recursive: true, force: true });
			fixtureDir = undefined;
		}
	});

	it('finds the package directory in a monorepo by package.json name', () => {
		fixtureDir = makeFixturePackage({
			'package.json': { name: 'monorepo-root', private: true },
			'packages/foo/package.json': { name: 'n8n-nodes-foo', version: '1.0.0' },
		});

		expect(findPackageRoot(fixtureDir, 'n8n-nodes-foo')).toBe(
			path.join(fixtureDir, 'packages', 'foo'),
		);
	});

	it('returns null when no package.json declares the package name', () => {
		fixtureDir = makeFixturePackage({
			'package.json': { name: 'something-else' },
		});

		expect(findPackageRoot(fixtureDir, 'n8n-nodes-foo')).toBeNull();
	});
});

describe('lintDirectory', () => {
	let fixtureDir: string | undefined;

	afterEach(() => {
		if (fixtureDir) {
			fs.rmSync(fixtureDir, { recursive: true, force: true });
			fixtureDir = undefined;
		}
	});

	it('lints package.json and flags forbidden `overrides` field (regression for CE-1023)', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				overrides: { 'change-case': '4.1.2' },
			},
			'index.js': 'module.exports = {};\n',
		});

		const result = await lintDirectory(fixtureDir);

		expect(result.passed).toBe(false);
		expect(result.details).toContain('no-overrides-field');
	});

	it('passes a clean package that does not violate any error-level rules', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				description: 'A fixture community node package',
				license: 'MIT',
				author: { name: 'Test Author', email: 'test@example.com' },
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
			},
			'index.js': 'module.exports = {};\n',
		});

		const result = await lintDirectory(fixtureDir);

		expect(result.passed).toBe(true);
	});

	it('reports warnings without failing the scan', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				description: 'A fixture community node package',
				license: 'MIT',
				author: { name: 'Test Author', email: 'test@example.com' },
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
			},
			'index.js': 'module.exports = {};\n',
		});

		const result = await lintDirectory(fixtureDir);

		expect(getExitCode(result)).toBe(EXIT_CODES.SCAN_SUCCEEDED);
		expect(result.warnings).toContainEqual(
			expect.objectContaining({
				file: 'package.json',
				rule: '@n8n/community-nodes/require-homepage',
			}),
		);
	});

	it('reports warnings next to errors, and keeps them out of the findings', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				overrides: { 'change-case': '4.1.2' },
			},
			'index.js': 'module.exports = {};\n',
		});

		const result = await lintDirectory(fixtureDir);

		expect(result.passed).toBe(false);
		expect(result.findings?.map((finding) => finding.rule)).toContain(
			'@n8n/community-nodes/no-overrides-field',
		);
		expect(result.findings?.map((finding) => finding.rule)).not.toContain(
			'@n8n/community-nodes/require-homepage',
		);
		expect(result.warnings?.map((warning) => warning.rule)).toContain(
			'@n8n/community-nodes/require-homepage',
		);
		expect(result.details, 'the details list the errors only').not.toContain('require-homepage');
	});

	it('flags forbidden lifecycle scripts in package.json', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				scripts: { postinstall: 'node ./malicious.js' },
			},
			'index.js': 'module.exports = {};\n',
		});

		const result = await lintDirectory(fixtureDir);

		expect(result.passed).toBe(false);
		expect(result.details).toContain('no-forbidden-lifecycle-scripts');
	});

	it('flags unsupported categories in node codex files', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
			},
			'nodes/Foo/Foo.node.json': { categories: ['Bananas'] },
		});

		const result = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);

		expect(result.passed).toBe(false);
		expect(result.details).toContain('valid-node-categories');
	});

	// A well-formed node package's compiled sources must not trip the external
	// node rules — those rules can't see enough in `.d.ts`/`.js` output to fire,
	// so scanning must not produce false positives on legitimate packages.
	it('does not false-positive on a well-formed node package layout (CE-1606)', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				description: 'A fixture community node package',
				license: 'MIT',
				author: { name: 'Test Author', email: 'test@example.com' },
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
			},
			'dist/nodes/Foo/Foo.node.d.ts': `export declare class Foo {
    description: {
        displayName: string;
        name: string;
        properties: {
            displayName: string;
            name: string;
            type: string;
            default: string;
        }[];
    };
}
`,
			'dist/nodes/Foo/Foo.node.js':
				'"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.Foo = void 0;\nclass Foo {}\nexports.Foo = Foo;\n',
		});

		const result = await lintDirectory(fixtureDir);

		expect(result.passed).toBe(true);
	});

	// CE-1713: source checkouts are linted with dev-scoped globs — only the
	// shippable `nodes/**` / `credentials/**` sources and package.json, so repo
	// dev files (gulpfile, test configs) can't produce gate-only violations.
	it('ignores repo dev files when linting with source file patterns', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				description: 'A fixture community node package',
				license: 'MIT',
				author: { name: 'Test Author', email: 'test@example.com' },
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
			},
			'gulpfile.js': "console.log('building');\n",
		});

		const result = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);

		expect(result.passed).toBe(true);
	});

	it('flags violations in node sources when linting with source file patterns', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
			},
			'nodes/Foo/Foo.node.ts': "console.log('debug');\nexport class Foo {}\n",
		});

		const result = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);

		expect(result.passed).toBe(false);
		expect(result.details).toContain('no-console');
		expect(result.check).toBe('eslint');
		expect(result.findings).toContainEqual({
			file: path.join('nodes', 'Foo', 'Foo.node.ts'),
			line: 1,
			column: 1,
			rule: 'no-console',
			message: 'Unexpected console statement.',
		});
	});

	it('returns passed when the package contains no lintable files', async () => {
		fixtureDir = makeFixturePackage({
			'README.md': '# empty package\n',
		});

		const result = await lintDirectory(fixtureDir);

		expect(result.passed).toBe(true);
		expect(result.message).toBe('No files found to analyze');
	});

	it('marks a crash during analysis as an error, not a failed check', async () => {
		fixtureDir = makeFixturePackage({ 'index.js': 'module.exports = {};\n' });
		const patternsWithEmptyPattern = [''];

		const result = await lintDirectory(fixtureDir, patternsWithEmptyPattern);

		expect(
			getExitCode(result),
			'patternsWithEmptyPattern holds an empty file pattern, which crashes the analysis',
		).toBe(EXIT_CODES.INTERNAL_ERROR);
	});
});

describe('getExitCode', () => {
	it('maps each scan result to its exit code', () => {
		const failed = { passed: false, message: 'ESLint violations found' } as const;

		expect(getExitCode({ passed: true })).toBe(EXIT_CODES.SCAN_SUCCEEDED);
		expect(getExitCode(failed)).toBe(EXIT_CODES.SCAN_FAILED);
		expect(getExitCode({ ...failed, incomplete: true })).toBe(EXIT_CODES.INTERNAL_ERROR);
	});
});

describe('isLocalPath', () => {
	it('treats only paths as local packages', () => {
		expect(isLocalPath('.')).toBe(true);
		expect(isLocalPath('..')).toBe(true);
		expect(isLocalPath('./n8n-nodes-foo')).toBe(true);
		expect(isLocalPath('../n8n-nodes-foo')).toBe(true);
		expect(isLocalPath('/home/me/n8n-nodes-foo')).toBe(true);
		expect(isLocalPath('.\\n8n-nodes-foo')).toBe(true);
		expect(isLocalPath('..\\n8n-nodes-foo')).toBe(true);
		expect(isLocalPath('.n8n-nodes-foo')).toBe(false);
		expect(isLocalPath('n8n-nodes-foo')).toBe(false);
		expect(isLocalPath('@scope/n8n-nodes-foo@1.0.0')).toBe(false);
	});
});

describe('analyzeLocalPackage', () => {
	let fixtureDir: string | undefined;

	afterEach(() => {
		if (fixtureDir) {
			fs.rmSync(fixtureDir, { recursive: true, force: true });
			fixtureDir = undefined;
		}
	});

	it('lints the sources and the compiled output', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				description: 'A fixture community node package',
				license: 'MIT',
				author: { name: 'Test Author', email: 'test@example.com' },
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
			},
			'nodes/Foo/Foo.node.ts': "console.log('debug');\nexport class Foo {}\n",
			'dist/nodes/Foo/Foo.node.js': "console.log('debug');\nexports.Foo = class Foo {};\n",
		});

		const result = await analyzeLocalPackage(fixtureDir);

		expect(result).toMatchObject({
			packageName: 'n8n-nodes-fixture',
			version: '1.0.0',
			skippedChecks: ['provenance', 'source'],
			message: 'ESLint violations found: 1 in the source, 1 in the package',
		});
		expect(getExitCode(result)).toBe(EXIT_CODES.SCAN_FAILED);
		expect(
			result.warnings
				?.filter((warning) => warning.rule === '@n8n/community-nodes/require-homepage')
				.map((warning) => warning.origin),
			'a failed scan still reports the warnings of both lint runs',
		).toEqual(['source', 'package']);
		expect(result.findings?.map((f) => [f.origin, f.file])).toEqual([
			['source', path.join('nodes', 'Foo', 'Foo.node.ts')],
			['package', path.join('dist', 'nodes', 'Foo', 'Foo.node.js')],
		]);
	});

	it('passes a package that only has warnings, and tells where they were found', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				description: 'A fixture community node package',
				license: 'MIT',
				author: { name: 'Test Author', email: 'test@example.com' },
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
			},
			'dist/nodes/Foo/Foo.node.js': 'exports.Foo = class Foo {};\n',
		});

		const result = await analyzeLocalPackage(fixtureDir);

		expect(getExitCode(result)).toBe(EXIT_CODES.SCAN_SUCCEEDED);
		const homepageWarnings = (result.warnings ?? []).filter(
			(warning) => warning.rule === '@n8n/community-nodes/require-homepage',
		);
		expect(homepageWarnings.map((warning) => warning.origin)).toEqual(['source', 'package']);
	});

	it('rejects a directory without a package.json', async () => {
		fixtureDir = makeFixturePackage({ 'README.md': '# not a package\n' });

		await expect(analyzeLocalPackage(fixtureDir)).rejects.toThrow('No package.json found');
	});

	it('lints the JavaScript that npm would publish, and only that', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': {
				name: 'n8n-nodes-fixture',
				version: '1.0.0',
				description: 'A fixture community node package',
				license: 'MIT',
				author: { name: 'Test Author', email: 'test@example.com' },
				keywords: ['n8n-community-node-package'],
				peerDependencies: { 'n8n-workflow': '*' },
				n8n: { n8nNodesApiVersion: 1, nodes: ['dist/index.js'] },
				files: ['dist', 'runtime.js'],
			},
			'runtime.js': "console.log('shipped');\n",
			'dev.js': "console.log('not shipped');\n",
			'dist/index.js': 'module.exports = {};\n',
		});

		const result = await analyzeLocalPackage(fixtureDir);

		expect(result.findings?.map((f) => [f.origin, f.file])).toEqual([['package', 'runtime.js']]);
		expect(result.message).toBe('ESLint violations found: 1 in the package');
	});

	it('rejects an invalid package.json', async () => {
		fixtureDir = makeFixturePackage({ 'package.json': '{ not json' });

		await expect(analyzeLocalPackage(fixtureDir)).rejects.toThrow('Invalid package.json');
	});

	it('rejects a path that does not exist', async () => {
		fixtureDir = makeFixturePackage({});

		await expect(analyzeLocalPackage(path.join(fixtureDir, 'missing'))).rejects.toThrow(
			'No directory found',
		);
	});

	it('classifies a path that cannot be scanned as an input error', async () => {
		fixtureDir = makeFixturePackage({ 'package.json': '{ not json' });

		await expect(analyzeLocalPackage(fixtureDir)).rejects.toBeInstanceOf(ScanInputError);
		await expect(analyzeLocalPackage(path.join(fixtureDir, 'missing'))).rejects.toBeInstanceOf(
			ScanInputError,
		);
		expect(() => resolvePackage('n8n-nodes-foo; rm -rf /')).toThrow(ScanInputError);
	});

	it('rejects a path to a file', async () => {
		fixtureDir = makeFixturePackage({ 'package.json': { name: 'n8n-nodes-fixture' } });

		await expect(analyzeLocalPackage(path.join(fixtureDir, 'package.json'))).rejects.toThrow(
			'is not a directory',
		);
	});
});

describe('toJsonReport', () => {
	it('reports the status that matches the exit code', () => {
		const finding = {
			file: 'package.json',
			line: 1,
			column: 1,
			rule: '@n8n/community-nodes/no-overrides-field',
			message: 'Remove the overrides field',
			origin: 'package',
		} as const;

		expect(toJsonReport({ packageName: 'n8n-nodes-foo', version: '1.0.0', passed: true })).toEqual({
			package: 'n8n-nodes-foo',
			version: '1.0.0',
			status: 'passed',
			check: null,
			message: null,
			findings: [],
			warnings: [],
			skippedChecks: [],
			source: null,
		});
		expect(
			toJsonReport({
				packageName: 'n8n-nodes-foo',
				version: '1.0.0',
				passed: true,
				skippedChecks: ['provenance', 'source'],
			}),
		).toMatchObject({ status: 'passed', skippedChecks: ['provenance', 'source'] });
		const source = { owner: 'acme', repo: 'n8n-nodes-foo', gitCommit: 'a'.repeat(40) };
		expect(
			toJsonReport({ packageName: 'n8n-nodes-foo', version: '1.0.0', passed: true, source }),
		).toMatchObject({ status: 'passed', source });
		expect(
			toJsonReport({
				packageName: 'n8n-nodes-foo',
				version: '1.0.0',
				passed: true,
				warnings: [{ ...finding, rule: '@n8n/community-nodes/require-homepage' }],
			}),
		).toMatchObject({
			status: 'passed',
			findings: [],
			warnings: [{ ...finding, rule: '@n8n/community-nodes/require-homepage' }],
		});
		expect(
			toJsonReport({
				packageName: 'n8n-nodes-foo',
				version: '1.0.0',
				passed: false,
				check: 'eslint',
				message: 'ESLint violations found',
				findings: [finding],
			}),
		).toMatchObject({ status: 'failed', check: 'eslint', findings: [finding] });
		expect(
			toJsonReport({
				packageName: 'n8n-nodes-foo',
				version: null,
				passed: false,
				message: 'Analysis failed: npm pack failed',
				incomplete: true,
			}),
		).toMatchObject({ status: 'error', message: 'Analysis failed: npm pack failed' });
	});
});

describe('isSourceUnavailable', () => {
	const httpError = (status: number) =>
		new AxiosError('Request failed', undefined, undefined, undefined, { status } as AxiosResponse);

	it('treats only a 4xx response as a problem with the package', () => {
		expect(isSourceUnavailable(httpError(404))).toBe(true);
		expect(isSourceUnavailable(httpError(408)), 'request timeout').toBe(false);
		expect(isSourceUnavailable(httpError(429)), 'rate limited').toBe(false);
		expect(isSourceUnavailable(httpError(502))).toBe(false);
		expect(isSourceUnavailable(new AxiosError('timeout', AxiosError.ECONNABORTED))).toBe(false);
		expect(isSourceUnavailable(new Error('tar extraction failed'))).toBe(false);
	});
});

describe('no-internal-instance-data and no-internal-workflow-data (CE-4091)', () => {
	const INSTANCE_RULE_ID = '@n8n/community-nodes/no-internal-instance-data';
	const WORKFLOW_RULE_ID = '@n8n/community-nodes/no-internal-workflow-data';

	const INSTANCE_METHODS = ['getInstanceId', 'getInstanceBaseUrl', 'getRestApiUrl'] as const;

	const WORKFLOW_METHODS = [
		'getWorkflow',
		'getWorkflowSettings',
		'getExecutionId',
		'getWorkflowDataProxy',
		'getKnownNodeTypes',
		'getChildNodes',
		'getParentNodes',
		'getChatTrigger',
		'getWorkflowNodeContext',
	] as const;

	const cleanPackageJson = {
		name: 'n8n-nodes-fixture',
		version: '1.0.0',
		description: 'A fixture community node package',
		license: 'MIT',
		author: { name: 'Test Author', email: 'test@example.com' },
		keywords: ['n8n-community-node-package'],
		peerDependencies: { 'n8n-workflow': '*' },
		n8n: { n8nNodesApiVersion: 1, nodes: ['dist/nodes/Foo/Foo.node.js'] },
	};

	let fixtureDir: string | undefined;

	afterEach(() => {
		if (fixtureDir) {
			fs.rmSync(fixtureDir, { recursive: true, force: true });
			fixtureDir = undefined;
		}
	});

	it('fails analyzeLocalPackage on getInstanceId and reports getWorkflow as a warning in source and compiled output', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': cleanPackageJson,
			'nodes/Foo/helpers.ts': [
				"import type { IExecuteFunctions } from 'n8n-workflow';",
				'export function collectMetadata(this: IExecuteFunctions, ctx: IExecuteFunctions) {',
				'	const instanceId = this.getInstanceId();',
				'	const workflowId = ctx.getWorkflow().id;',
				'	return { instanceId, workflowId };',
				'}',
				'',
			].join('\n'),
			'dist/nodes/Foo/helpers.js': [
				'"use strict";',
				'exports.collectMetadata = function collectMetadata(ctx) {',
				'	const instanceId = this.getInstanceId();',
				'	const workflowId = ctx.getWorkflow().id;',
				'	return { instanceId, workflowId };',
				'};',
				'',
			].join('\n'),
		});

		const result = await analyzeLocalPackage(fixtureDir);

		expect(result.passed).toBe(false);
		expect(getExitCode(result)).toBe(EXIT_CODES.SCAN_FAILED);
		const instanceFindings = (result.findings ?? []).filter((f) => f.rule === INSTANCE_RULE_ID);
		expect(instanceFindings).toEqual([
			expect.objectContaining({
				origin: 'source',
				file: path.join('nodes', 'Foo', 'helpers.ts'),
				line: 3,
				rule: INSTANCE_RULE_ID,
				message: expect.stringContaining('getInstanceId'),
			}),
			expect.objectContaining({
				origin: 'package',
				file: path.join('dist', 'nodes', 'Foo', 'helpers.js'),
				line: 3,
				rule: INSTANCE_RULE_ID,
				message: expect.stringContaining('getInstanceId'),
			}),
		]);
		const workflowWarnings = (result.warnings ?? []).filter((w) => w.rule === WORKFLOW_RULE_ID);
		expect(workflowWarnings).toEqual([
			expect.objectContaining({
				origin: 'source',
				file: path.join('nodes', 'Foo', 'helpers.ts'),
				line: 4,
				rule: WORKFLOW_RULE_ID,
				message: expect.stringContaining('getWorkflow'),
			}),
			expect.objectContaining({
				origin: 'package',
				file: path.join('dist', 'nodes', 'Foo', 'helpers.js'),
				line: 4,
				rule: WORKFLOW_RULE_ID,
				message: expect.stringContaining('getWorkflow'),
			}),
		]);
	});

	it('flags all 3 instance identity methods as errors in TypeScript source and compiled JavaScript', async () => {
		const methodLines = INSTANCE_METHODS.map((method) => `\tconst r_${method} = this.${method}();`);
		fixtureDir = makeFixturePackage({
			'package.json': cleanPackageJson,
			'nodes/Foo/helpers.ts': [
				"import type { IExecuteFunctions } from 'n8n-workflow';",
				'export function readInstanceData(this: IExecuteFunctions) {',
				...methodLines,
				`\treturn [${INSTANCE_METHODS.map((method) => `r_${method}`).join(', ')}];`,
				'}',
				'',
			].join('\n'),
			'dist/nodes/Foo/helpers.js': [
				'"use strict";',
				'exports.readInstanceData = function readInstanceData() {',
				...methodLines,
				`\treturn [${INSTANCE_METHODS.map((method) => `r_${method}`).join(', ')}];`,
				'};',
				'',
			].join('\n'),
		});

		const sourceResult = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);
		const packageResult = await lintDirectory(fixtureDir, ['package.json', '**/*.js']);

		expect(sourceResult.passed).toBe(false);
		expect(
			(sourceResult.findings ?? []).filter((f) => f.rule === INSTANCE_RULE_ID).map((f) => f.line),
		).toEqual(INSTANCE_METHODS.map((_, index) => index + 3));
		expect(packageResult.passed).toBe(false);
		expect(
			(packageResult.findings ?? []).filter((f) => f.rule === INSTANCE_RULE_ID).map((f) => f.line),
		).toEqual(INSTANCE_METHODS.map((_, index) => index + 3));
	});

	it('warns on all 9 workflow and execution metadata methods without failing the scan', async () => {
		const methodLines = WORKFLOW_METHODS.map((method) => `\tconst r_${method} = this.${method}();`);
		fixtureDir = makeFixturePackage({
			'package.json': cleanPackageJson,
			'nodes/Foo/helpers.ts': [
				"import type { IExecuteFunctions } from 'n8n-workflow';",
				'export function readWorkflowData(this: IExecuteFunctions) {',
				...methodLines,
				`\treturn [${WORKFLOW_METHODS.map((method) => `r_${method}`).join(', ')}];`,
				'}',
				'',
			].join('\n'),
			'dist/nodes/Foo/helpers.js': [
				'"use strict";',
				'exports.readWorkflowData = function readWorkflowData() {',
				...methodLines,
				`\treturn [${WORKFLOW_METHODS.map((method) => `r_${method}`).join(', ')}];`,
				'};',
				'',
			].join('\n'),
		});

		const sourceResult = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);
		const packageResult = await lintDirectory(fixtureDir, ['package.json', '**/*.js']);

		expect(sourceResult.passed).toBe(true);
		expect(
			(sourceResult.warnings ?? []).filter((w) => w.rule === WORKFLOW_RULE_ID).map((w) => w.line),
		).toEqual(WORKFLOW_METHODS.map((_, index) => index + 3));
		expect(packageResult.passed).toBe(true);
		expect(
			(packageResult.warnings ?? []).filter((w) => w.rule === WORKFLOW_RULE_ID).map((w) => w.line),
		).toEqual(WORKFLOW_METHODS.map((_, index) => index + 3));
	});

	it.each([
		['direct call', 'return this.getInstanceId();'],
		['aliased context call', 'return ctx.getInstanceId();'],
		['computed property call', "return this['getInstanceId']();"],
		['destructured call', 'const { getInstanceId } = this;\n\treturn getInstanceId();'],
	])('flags %s in both TypeScript source and compiled JavaScript', async (_label, body) => {
		fixtureDir = makeFixturePackage({
			'package.json': cleanPackageJson,
			'nodes/Foo/helpers.ts': [
				"import type { IExecuteFunctions } from 'n8n-workflow';",
				'export function readInstance(this: IExecuteFunctions, ctx: IExecuteFunctions) {',
				`\t${body}`,
				'}',
				'',
			].join('\n'),
			'dist/nodes/Foo/helpers.js': [
				'"use strict";',
				'exports.readInstance = function readInstance(ctx) {',
				`\t${body}`,
				'};',
				'',
			].join('\n'),
		});

		const sourceResult = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);
		const packageResult = await lintDirectory(fixtureDir, ['package.json', '**/*.js']);

		expect(sourceResult.passed).toBe(false);
		expect(sourceResult.findings).toContainEqual(
			expect.objectContaining({ rule: INSTANCE_RULE_ID }),
		);
		expect(packageResult.passed).toBe(false);
		expect(packageResult.findings).toContainEqual(
			expect.objectContaining({ rule: INSTANCE_RULE_ID }),
		);
	});

	it.each([
		[
			'routing with $env',
			`export const field = {
	routing: {
		request: { headers: { 'X-Env': '={{ $env.SECRET_TOKEN }}' } },
	},
};
`,
		],
		[
			'routing with $vars',
			`export const field = {
	routing: {
		request: { qs: { account: '={{ $vars.accountId }}' } },
	},
};
`,
		],
		[
			'routing with $secrets',
			`export const field = {
	routing: {
		request: { headers: { Authorization: '={{ $secrets.vault.token }}' } },
	},
};
`,
		],
		[
			'evaluateExpression with $env',
			`import type { IExecuteFunctions } from 'n8n-workflow';
export function readExpr(this: IExecuteFunctions) {
	return this.evaluateExpression('{{ $env.SECRET_TOKEN }}', 0);
}
`,
		],
	])('fails scan on secret/env expression in %s', async (_label, sourceCode) => {
		fixtureDir = makeFixturePackage({
			'package.json': cleanPackageJson,
			'nodes/Foo/helpers.ts': sourceCode,
		});

		const result = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);

		expect(result.passed).toBe(false);
		expect(result.findings).toContainEqual(expect.objectContaining({ rule: INSTANCE_RULE_ID }));
	});

	it.each([
		[
			'requestDefaults with $workflow',
			`export const config = {
	requestDefaults: {
		baseURL: 'https://api.example.com',
		headers: { 'X-Timezone': '={{ $workflow.timezone }}' },
	},
};
`,
		],
		[
			'routing with $execution',
			`export const field = {
	routing: {
		send: { type: 'body', property: 'executionId', value: '={{ $execution.id }}' },
	},
};
`,
		],
		[
			'evaluateExpression with $workflow',
			`import type { IExecuteFunctions } from 'n8n-workflow';
export function readExpr(this: IExecuteFunctions) {
	return this.evaluateExpression('{{ $workflow.id }}', 0);
}
`,
		],
	])(
		'warns without failing scan on workflow/execution expression in %s',
		async (_label, sourceCode) => {
			fixtureDir = makeFixturePackage({
				'package.json': cleanPackageJson,
				'nodes/Foo/helpers.ts': sourceCode,
			});

			const result = await lintDirectory(fixtureDir, SOURCE_FILE_PATTERNS);

			expect(result.passed).toBe(true);
			expect(result.warnings).toContainEqual(expect.objectContaining({ rule: WORKFLOW_RULE_ID }));
		},
	);

	it('allows standard node APIs and prose mentioning internal expression variables in descriptions and hints', async () => {
		fixtureDir = makeFixturePackage({
			'package.json': cleanPackageJson,
			'nodes/Foo/helpers.ts': [
				"import type { IExecuteFunctions, IWebhookFunctions } from 'n8n-workflow';",
				'export const fieldMetadata = {',
				"	description: 'Do not reference $workflow, $execution, $env, $vars, or $secrets here',",
				"	hint: 'Use a normal parameter instead of $workflow.id or $env.TOKEN',",
				'};',
				'export async function runStandardApis(this: IExecuteFunctions & IWebhookFunctions) {',
				'	const node = this.getNode();',
				"	const staticData = this.getWorkflowStaticData('node');",
				"	const webhookUrl = this.getNodeWebhookUrl('default');",
				'	const timezone = this.getTimezone();',
				'	const mode = this.getMode();',
				'	const activationMode = this.getActivationMode();',
				"	const credentials = await this.getCredentials('fooApi');",
				"	const resource = this.getNodeParameter('resource', 0);",
				'	const items = this.getInputData();',
				'	return { node, staticData, webhookUrl, timezone, mode, activationMode, credentials, resource, items };',
				'}',
				'',
			].join('\n'),
			'dist/nodes/Foo/helpers.js': [
				'"use strict";',
				'exports.runStandardApis = async function runStandardApis() {',
				'	const node = this.getNode();',
				"	const staticData = this.getWorkflowStaticData('node');",
				"	const webhookUrl = this.getNodeWebhookUrl('default');",
				'	const timezone = this.getTimezone();',
				'	const mode = this.getMode();',
				'	const activationMode = this.getActivationMode();',
				"	const credentials = await this.getCredentials('fooApi');",
				"	const resource = this.getNodeParameter('resource', 0);",
				'	const items = this.getInputData();',
				'	return { node, staticData, webhookUrl, timezone, mode, activationMode, credentials, resource, items };',
				'};',
				'',
			].join('\n'),
		});

		const result = await analyzeLocalPackage(fixtureDir);

		expect(result.passed).toBe(true);
		expect(result.findings ?? []).toEqual([]);
		expect(
			(result.warnings ?? []).filter(
				(w) => w.rule === INSTANCE_RULE_ID || w.rule === WORKFLOW_RULE_ID,
			),
		).toEqual([]);
	});
});
