import fs from 'node:fs';
import path from 'node:path';
import { ESLint, type Linter } from 'eslint';
import { spawnSync } from 'node:child_process';
import { isRecord } from '@n8n/utils/is-record';
import tmp from 'tmp';
import semver from 'semver';
import axios from 'axios';
import glob from 'fast-glob';
import { defineConfig } from 'eslint/config';

import {
	checkPackageProvenance,
	NPM_PROVENANCE_PREDICATE_TYPE,
	type PackageMetadata,
} from './provenance.js';
import { canLoadNodes, checkUsableAsTool, loadNodes } from './node-descriptions.js';

// Cap registry/tarball requests; axios has no default timeout, so a stalled
// connection would otherwise hang the scan indefinitely.
axios.defaults.timeout = 300_000;

const { stdout } = process;
const TEMP_DIR = tmp.dirSync({ unsafeCleanup: true }).name;
const registry = 'https://registry.npmjs.org/';

type Attestation = {
	readonly predicateType?: string;
	readonly bundle?: { readonly dsseEnvelope?: { readonly payload?: string } };
};

/** The GitHub repository and commit that the npm provenance attestation says a package was built from. */
export type SourceRepo = {
	readonly owner: string;
	readonly repo: string;
	readonly gitCommit: string;
};

export type Finding = {
	readonly file: string;
	readonly line: number;
	readonly column: number;
	readonly rule: string | null;
	readonly message: string;
	/** Which download the file is in: the attested source repository or the npm tarball. */
	readonly origin?: 'source' | 'package';
};

export const CHECKS = {
	PROVENANCE: 'provenance',
	SOURCE_REPOSITORY: 'source',
	ESLINT: 'eslint',
	DESCRIPTION: 'description',
} as const;

export type Check = (typeof CHECKS)[keyof typeof CHECKS];

const ESLINT_SEVERITY = {
	WARNING: 1,
	ERROR: 2,
} as const satisfies Record<string, Linter.Severity>;

/** The input cannot be scanned, for example a path without a package.json. */
export class ScanInputError extends Error {
	override name = 'ScanInputError';
}

/** The result of one check, for example the provenance check or one ESLint pass. */
export type AnalysisResult =
	| {
			readonly passed: true;
			readonly message?: string;
			readonly details?: never;
			readonly findings?: never;
			readonly check?: never;
			/** ESLint warnings. They never fail a scan. */
			readonly warnings?: readonly Finding[];
	  }
	| {
			readonly passed: false;
			readonly message: string;
			readonly details?: string;
			readonly findings?: readonly Finding[];
			/** ESLint warnings. They never fail a scan. */
			readonly warnings?: readonly Finding[];
			/** The check that did not pass. Not set when the scan failed before the first check. */
			readonly check?: Check;
			/** The scan could not finish, so the package was not fully checked. */
			readonly incomplete?: boolean;
	  };

/** The result of a whole scan of one package, merged from its checks. */
export type PackageScan = AnalysisResult & {
	readonly packageName: string;
	readonly version: string | null;
	/** Checks that did not run, so a pass does not cover them. */
	readonly skippedChecks?: readonly Check[];
	/** The attested source that was linted. Only set once the scan has fetched it. */
	readonly source?: SourceRepo;
};

/**
 * The file that `--output` writes for a `PackageScan`. It is a separate type so
 * that internal changes do not change the format that CI jobs read.
 */
export type JsonReport = {
	readonly package: string;
	readonly version: string | null;
	readonly status: 'passed' | 'failed' | 'error';
	readonly check: Check | null;
	readonly message: string | null;
	readonly findings: readonly Finding[];
	readonly warnings: readonly Finding[];
	readonly skippedChecks: readonly Check[];
	readonly source: SourceRepo | null;
};

export const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);

export const EXIT_CODES = {
	/** The package passed all checks. */
	SCAN_SUCCEEDED: 0,
	/** The scan could not finish. Matches Node.js, which exits with 1 on an uncaught exception. */
	INTERNAL_ERROR: 1,
	/** The scan finished and the package failed a check. */
	SCAN_FAILED: 2,
} as const;

export const getExitCode = (result: AnalysisResult) => {
	if (result.passed) return EXIT_CODES.SCAN_SUCCEEDED;
	return result.incomplete ? EXIT_CODES.INTERNAL_ERROR : EXIT_CODES.SCAN_FAILED;
};

const STATUSES = {
	[EXIT_CODES.SCAN_SUCCEEDED]: 'passed',
	[EXIT_CODES.SCAN_FAILED]: 'failed',
	[EXIT_CODES.INTERNAL_ERROR]: 'error',
} as const;

export const toJsonReport = (scan: PackageScan): JsonReport => ({
	package: scan.packageName,
	version: scan.version,
	status: STATUSES[getExitCode(scan)],
	check: scan.check ?? null,
	message: scan.message ?? null,
	findings: scan.findings ?? [],
	warnings: scan.warnings ?? [],
	skippedChecks: scan.skippedChecks ?? [],
	source: scan.source ?? null,
});

/**
 * Checks if the given childPath is contained within the parentPath. Resolves
 * the paths before comparing them, so that relative paths are also supported.
 */
export const isContainedWithin = (parentPath: string, childPath: string): boolean => {
	parentPath = path.resolve(parentPath);
	childPath = path.resolve(childPath);

	if (parentPath === childPath) {
		return true;
	}

	return childPath.startsWith(parentPath + path.sep);
};

/**
 * Joins the given paths to the parentPath, ensuring that the resulting path
 * is still contained within the parentPath. If not, it throws an error to
 * prevent path traversal vulnerabilities.
 */
export const safeJoinPath = (parentPath: string, ...paths: string[]): string => {
	const candidate = path.join(parentPath, ...paths);

	if (!isContainedWithin(parentPath, candidate)) {
		throw new Error(
			`Path traversal detected, refusing to join paths: ${parentPath} and ${JSON.stringify(paths)}`,
		);
	}

	return candidate;
};

export const resolvePackage = (
	packageSpec: string,
): { packageName: string; version: string | null } => {
	// Validate input to prevent command injection
	if (!/^[a-zA-Z0-9@/_.-]+$/.test(packageSpec)) {
		throw new ScanInputError('Invalid package specification');
	}

	const isScoped = packageSpec.startsWith('@');
	const hasScopedVersion = isScoped && packageSpec.includes('@', 1);

	switch (true) {
		case hasScopedVersion: {
			const lastAtIndex = packageSpec.lastIndexOf('@');
			return {
				packageName: packageSpec.substring(0, lastAtIndex),
				version: packageSpec.substring(lastAtIndex + 1),
			};
		}
		case isScoped && !hasScopedVersion:
			return { packageName: packageSpec, version: null };
		default: {
			const [packageName = '', version] = packageSpec.split('@');
			return { packageName, version: version || null };
		}
	}
};

export const formatPackageSpec = (packageName: string, version: string | null): string =>
	version ? `${packageName}@${version}` : packageName;

/**
 * Picks the exact version to scan: the latest one without a spec, the highest
 * match for a range, and otherwise the version a dist-tag points to.
 */
export const resolveVersion = (metadata: PackageMetadata, version: string | null): string => {
	const isRange = version !== null && semver.validRange(version) !== null && !semver.valid(version);

	switch (true) {
		case !version: {
			const latest = metadata['dist-tags'].latest;
			if (!latest) throw new Error('No latest version found');
			return latest;
		}
		case isRange: {
			const match = semver.maxSatisfying(Object.keys(metadata.versions), version);
			if (!match) throw new Error(`No version found matching "${version}"`);
			return match;
		}
		default:
			return metadata['dist-tags'][version] ?? version;
	}
};

const downloadAndExtractPackage = async (packageName: string, version: string) => {
	try {
		// Download the tarball using safe arguments
		const npmResult = spawnSync('npm', ['-q', 'pack', `${packageName}@${version}`], {
			cwd: TEMP_DIR,
			stdio: 'pipe',
			shell: process.platform === 'win32',
		});
		if (npmResult.status !== 0) {
			throw new Error(`npm pack failed: ${npmResult.stderr?.toString()}`);
		}
		const tarballName = fs.readdirSync(TEMP_DIR).find((file) => file.endsWith('.tgz'));
		if (!tarballName) {
			throw new Error('Tarball not found');
		}

		// Unpack the tarball
		const packageDir = safeJoinPath(TEMP_DIR, `${packageName}-${version}`);
		fs.mkdirSync(packageDir, { recursive: true });
		const tarResult = spawnSync(
			'tar',
			['-xzf', tarballName, '-C', packageDir, '--strip-components=1'],
			{
				cwd: TEMP_DIR,
				stdio: 'pipe',
				shell: process.platform === 'win32',
			},
		);
		if (tarResult.status !== 0) {
			throw new Error(`tar extraction failed: ${tarResult.stderr?.toString()}`);
		}
		fs.unlinkSync(safeJoinPath(TEMP_DIR, tarballName));

		return packageDir;
	} catch (error: unknown) {
		console.error(`\nFailed to download package: ${errorMessage(error)}`);
		throw error;
	}
};

/**
 * Extracts the source repository and commit a package was built from, out of
 * its npm provenance attestation. Provenance is already mandatory for the
 * scan to proceed, so any package that reaches this point attests exactly
 * which source produced the published artifact.
 *
 * Returns `null` when the attestation is missing, malformed, or points at an
 * unsupported host.
 */
export const parseSourceRepo = (
	attestations: readonly Attestation[] | undefined,
): SourceRepo | null => {
	const provenance = attestations?.find((a) => a.predicateType === NPM_PROVENANCE_PREDICATE_TYPE);
	const payload = provenance?.bundle?.dsseEnvelope?.payload;
	if (!payload) return null;

	let statement: unknown;
	try {
		statement = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
	} catch {
		return null;
	}

	const dependencies = field(
		field(field(statement, 'predicate'), 'buildDefinition'),
		'resolvedDependencies',
	);
	const dependency: unknown = Array.isArray(dependencies) ? dependencies[0] : undefined;
	const uri = field(dependency, 'uri');
	const gitCommit = field(field(dependency, 'digest'), 'gitCommit');
	if (typeof uri !== 'string' || typeof gitCommit !== 'string') return null;

	// ponytail: GitHub only — add a host→archive-URL mapping if GitLab-built packages show up
	const match =
		/^git\+https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:@|$)/.exec(uri);
	if (!match?.[1] || !match[2] || !/^[0-9a-f]{40,64}$/i.test(gitCommit)) return null;

	return { owner: match[1], repo: match[2], gitCommit };
};

// A source fetch failure fails the scan outright, so bound the requests —
// a stalled connection must not hang the gate.
const SOURCE_FETCH_TIMEOUT_MS = 30_000;

// Request timeout and rate limiting are on our side, not on the package author
const TRANSIENT_CLIENT_ERRORS = new Set([408, 429]);

export const isSourceUnavailable = (error: unknown): boolean => {
	if (!axios.isAxiosError(error)) return false;
	const status = error.response?.status;
	return (
		status !== undefined && status >= 400 && status < 500 && !TRANSIENT_CLIENT_ERRORS.has(status)
	);
};

const fetchSourceInfo = async (packageName: string, version: string) => {
	const { data } = await axios.get<{ attestations?: Attestation[] }>(
		`${registry}-/npm/v1/attestations/${packageName}@${version}`,
		{ timeout: SOURCE_FETCH_TIMEOUT_MS },
	);
	return parseSourceRepo(data.attestations);
};

/**
 * Finds the directory inside a source checkout whose package.json declares
 * the given package name — handles both single-package repos and monorepos.
 */
export const findPackageRoot = (sourceDir: string, packageName: string): string | null => {
	const packageJsonPaths = glob.sync('**/package.json', {
		cwd: sourceDir,
		absolute: true,
		ignore: ['**/node_modules/**'],
	});

	for (const packageJsonPath of packageJsonPaths) {
		try {
			const packageJson: unknown = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
			if (field(packageJson, 'name') === packageName) {
				return path.dirname(packageJsonPath);
			}
		} catch {
			// Unparseable package.json (e.g. a fixture) — keep looking
		}
	}

	return null;
};

const downloadAndExtractSource = async (
	{ owner, repo, gitCommit }: SourceRepo,
	packageName: string,
) => {
	const url = `https://codeload.github.com/${owner}/${repo}/tar.gz/${gitCommit}`;
	const { data } = await axios.get<ArrayBuffer>(url, {
		responseType: 'arraybuffer',
		timeout: SOURCE_FETCH_TIMEOUT_MS,
	});

	const tarballName = `source-${gitCommit}.tgz`;
	fs.writeFileSync(safeJoinPath(TEMP_DIR, tarballName), Buffer.from(data));

	const sourceDir = safeJoinPath(TEMP_DIR, `source-${gitCommit}`);
	fs.mkdirSync(sourceDir, { recursive: true });
	const tarResult = spawnSync(
		'tar',
		['-xzf', tarballName, '-C', sourceDir, '--strip-components=1'],
		{
			cwd: TEMP_DIR,
			stdio: 'pipe',
			shell: process.platform === 'win32',
		},
	);
	if (tarResult.status !== 0) {
		throw new Error(`tar extraction failed: ${tarResult.stderr?.toString()}`);
	}
	fs.unlinkSync(safeJoinPath(TEMP_DIR, tarballName));

	return findPackageRoot(sourceDir, packageName);
};

/**
 * What `n8n-node lint` covers at dev time: the shippable node/credential
 * sources plus package.json. Deliberately excludes repo dev files (gulpfile,
 * test configs, committed dist/) that never end up in the published package.
 */
export const SOURCE_FILE_PATTERNS = ['package.json', '{nodes,credentials}/**/*.{js,ts,json}'];

/**
 * Builds the flat ESLint config the scanner lints packages with. Exported so
 * tests can assert the external `eslint-plugin-n8n-nodes-base` plugin and its
 * rulesets are wired in, independent of ESLint execution.
 */
export const buildScanConfig = async (): Promise<Linter.Config[]> => {
	const { n8nCommunityNodesPlugin } = await import('@n8n/eslint-plugin-community-nodes');
	const parser = await import('@typescript-eslint/parser');
	const n8nNodesPlugin = (await import('eslint-plugin-n8n-nodes-base')).default;

	return defineConfig(
		n8nCommunityNodesPlugin.configs.recommended,
		{
			rules: { 'no-console': 'error' },
		},
		// Register the full `eslint-plugin-n8n-nodes-base` plugin and apply its
		// three rulesets so the scan gate enforces the same rules as
		// `n8n-node lint` (see node-cli/src/configs/eslint.ts). The off-overrides
		// below are kept identical. The `.ts` globs only ever match the
		// provenance-attested source checkout — the tarball leg lints compiled
		// `.js` and the published package.json only, where these rules would
		// no-op (the description AST is buried in a constructor) or
		// false-positive (the filename-convention rules hard-code a `.ts`
		// suffix that compiled output can never satisfy).
		{ plugins: { 'n8n-nodes-base': n8nNodesPlugin } },
		{
			files: ['package.json'],
			rules: { ...n8nNodesPlugin.configs.community.rules },
		},
		{
			files: ['**/credentials/**/*.ts'],
			rules: {
				...n8nNodesPlugin.configs.credentials.rules,
				// Not valid for community nodes
				'n8n-nodes-base/cred-class-field-documentation-url-miscased': 'off',
				// @n8n/eslint-plugin-community-nodes credential-password-field rule is more accurate
				'n8n-nodes-base/cred-class-field-type-options-password-missing': 'off',
			},
		},
		{
			files: ['**/nodes/**/*.ts'],
			rules: {
				...n8nNodesPlugin.configs.nodes.rules,
				// Inputs and outputs can be enum instead of string "main"
				'n8n-nodes-base/node-class-description-inputs-wrong-regular-node': 'off',
				'n8n-nodes-base/node-class-description-outputs-wrong': 'off',
				// Sometimes the 3rd party API does have a maximum limit, so maxValue is valid
				'n8n-nodes-base/node-param-type-options-max-value-present': 'off',
			},
		},
		// JSON files (notably `package.json`) are not parseable by ESLint's
		// default JS parser, so register the TypeScript parser for them. The
		// community-nodes rules that gate on `package.json` walk a TSESTree
		// `ObjectExpression` AST, which `@typescript-eslint/parser` produces
		// when given a top-level JSON object literal.
		{
			files: ['**/*.json'],
			languageOptions: { parser },
		},
		// The external `nodes`/`credentials` rulesets walk a TSESTree AST, so
		// TS sources (when present in the tarball) need the TS parser too.
		{
			files: ['**/*.ts'],
			languageOptions: { parser },
		},
	);
};

const findingsWithSeverity = (
	packageDir: string,
	results: readonly ESLint.LintResult[],
	severity: Linter.Severity,
): Finding[] =>
	results.flatMap((result) =>
		result.messages
			.filter((message) => message.severity === severity)
			.map((message) => ({
				file: path.relative(packageDir, result.filePath),
				line: message.line,
				column: message.column,
				rule: message.ruleId,
				message: message.message,
			})),
	);

export const lintDirectory = async (
	packageDir: string,
	filePatterns = ['**/*.js', '**/*.ts', '**/*.json'],
): Promise<AnalysisResult> => {
	const eslint = new ESLint({
		cwd: packageDir,
		allowInlineConfig: false,
		overrideConfigFile: true,
		overrideConfig: await buildScanConfig(),
	});

	try {
		// Lint both JS and JSON files. JSON inclusion is required because rules
		// such as `no-overrides-field`, `valid-peer-dependencies`, and
		// `package-name-convention` only run against `package.json`. Without
		// it the scanner silently skips every package.json-based rule.
		const filesToLint = glob.sync(filePatterns, {
			cwd: packageDir,
			absolute: true,
			ignore: ['node_modules/**', '**/package-lock.json'],
		});

		if (filesToLint.length === 0) {
			return { passed: true, message: 'No files found to analyze' };
		}

		const results = await eslint.lintFiles(filesToLint);
		const findings = findingsWithSeverity(packageDir, results, ESLINT_SEVERITY.ERROR);
		const warnings = findingsWithSeverity(packageDir, results, ESLINT_SEVERITY.WARNING);

		if (findings.length > 0) {
			const formatter = await eslint.loadFormatter('stylish');
			// Only the errors, since the warnings are reported on their own
			const formattedResults = await formatter.format(ESLint.getErrorResults(results));
			return {
				passed: false,
				check: CHECKS.ESLINT,
				message: 'ESLint violations found',
				details: formattedResults,
				findings,
				warnings,
			};
		}

		return { passed: true, warnings };
	} catch (error: unknown) {
		console.error(error);
		return {
			passed: false,
			check: CHECKS.ESLINT,
			message: `Analysis failed: ${errorMessage(error)}`,
			incomplete: true,
		};
	}
};

const withOrigin = (findings: readonly Finding[] | undefined, origin: Finding['origin']) =>
	(findings ?? []).map((finding) => ({ ...finding, origin }));

const findingsFrom = (result: AnalysisResult, origin: Finding['origin']): Finding[] =>
	withOrigin(result.findings, origin);

const summarizeFindings = (sourceCount: number, packageCount: number): string | null => {
	const counts = [
		sourceCount > 0 ? `${sourceCount} in the source` : null,
		packageCount > 0 ? `${packageCount} in the package` : null,
	].filter((count) => count !== null);
	return counts.length > 0 ? `ESLint violations found: ${counts.join(', ')}` : null;
};

const mergeResults = (
	sourceResult: AnalysisResult,
	packageResult: AnalysisResult,
): AnalysisResult => {
	const warnings = [
		...withOrigin(sourceResult.warnings, 'source'),
		...withOrigin(packageResult.warnings, 'package'),
	];
	const failures = [sourceResult, packageResult].filter((result) => !result.passed);
	if (failures.length === 0) return { passed: true, warnings };

	const sourceFindings = findingsFrom(sourceResult, 'source');
	const packageFindings = findingsFrom(packageResult, 'package');
	// Incomplete runs come first, so an incomplete scan is never reported as a plain failure
	const incompleteRuns = failures.filter((result) => result.incomplete);
	const message = [
		...incompleteRuns.map((result) => result.message),
		summarizeFindings(sourceFindings.length, packageFindings.length),
	]
		.filter((part) => part !== null)
		.join('. ');
	const details = failures.flatMap((result) => result.details || []).join('\n');

	return {
		passed: false,
		message,
		details: details || undefined,
		findings: [...sourceFindings, ...packageFindings],
		warnings,
		check: CHECKS.ESLINT,
		incomplete: incompleteRuns.length > 0,
	};
};

const writeAnalyzed = (label: string, result: AnalysisResult) => {
	if (stdout.isTTY) {
		stdout.clearLine(0);
		stdout.cursorTo(0);
	}
	stdout.write(
		!result.passed && result.incomplete
			? `❌ Could not analyze "${label}" \n`
			: `✅ Analyzed "${label}" \n`,
	);
};

export const isLocalPath = (packageSpec: string): boolean => {
	const [firstSegment] = packageSpec.replaceAll('\\', '/').split('/');
	return firstSegment === '.' || firstSegment === '..' || path.isAbsolute(packageSpec);
};

/** npm provenance and the attested source only exist after publishing. */
export const LOCAL_SKIPPED_CHECKS: readonly Check[] = [CHECKS.PROVENANCE, CHECKS.SOURCE_REPOSITORY];

const readPackageJson = (packageDir: string): unknown => {
	let stats: fs.Stats;
	try {
		stats = fs.statSync(packageDir);
	} catch {
		throw new ScanInputError(`No directory found at "${packageDir}"`);
	}
	if (!stats.isDirectory()) {
		throw new ScanInputError(`"${packageDir}" is not a directory`);
	}

	const packageJsonPath = path.join(packageDir, 'package.json');
	let contents: string;
	try {
		contents = fs.readFileSync(packageJsonPath, 'utf8');
	} catch {
		throw new ScanInputError(`No package.json found in "${packageDir}"`);
	}
	try {
		return JSON.parse(contents);
	} catch (error: unknown) {
		throw new ScanInputError(`Invalid package.json in "${packageDir}": ${errorMessage(error)}`);
	}
};

type NpmPackResult = { files: Array<{ path: string }> };

// Asks npm so the `files` field and `.npmignore` apply exactly as on publish.
const listPublishedFiles = (packageDir: string): string[] => {
	const npmResult = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
		cwd: packageDir,
		stdio: 'pipe',
		encoding: 'utf8',
		shell: process.platform === 'win32',
	});
	if (npmResult.status !== 0) {
		throw new Error(`Could not list the package files: ${npmResult.stderr.trim()}`);
	}

	const packResults: NpmPackResult[] = JSON.parse(npmResult.stdout);
	return packResults.flatMap((packResult) => packResult.files.map((file) => file.path));
};

const wholeFileFinding = (file: string, rule: string | null, message: string): Finding => ({
	file,
	line: 1,
	column: 1,
	rule,
	message,
	origin: 'package',
});

/**
 * Returns the node files in `n8n.nodes` that npm would publish, because the lint
 * step checked only these. Each other node file gets a warning.
 */
const findPublishedNodeFiles = (
	packageDir: string,
	packageJson: unknown,
	publishedJsFiles: readonly string[],
): { files: string[]; warnings: Finding[] } => {
	const nodes = field(field(packageJson, 'n8n'), 'nodes');
	// npm lists normalized paths, and the lint step accepts any path that starts with `dist/`
	const declaredFiles = (Array.isArray(nodes) ? nodes : [])
		.filter((file) => typeof file === 'string')
		.map((file) => path.posix.normalize(file));
	const published = new Set(publishedJsFiles);

	const files = declaredFiles.filter((file) => published.has(file));
	const warnings = declaredFiles
		.filter((file) => !published.has(file))
		.map((file) =>
			wholeFileFinding(
				file,
				null,
				fs.existsSync(path.join(packageDir, file))
					? 'npm would not publish this node file, so the scanner did not check its description.'
					: 'This node file does not exist. Build the package to check its description.',
			),
		);
	return { files, warnings };
};

const formatDescriptionFindings = (findings: readonly Finding[]): string =>
	findings.map((finding) => `${finding.file}\n  ${finding.message}  (${finding.rule})`).join('\n');

/**
 * Loads the built nodes and checks their descriptions, for rules that need the
 * whole description. ESLint cannot read a description that the node builds
 * from other files, for example from spread variables or imported properties.
 */
export const checkNodeDescriptions = async (
	packageDir: string,
	packageJson: unknown,
	publishedJsFiles: readonly string[],
): Promise<AnalysisResult> => {
	const { files, warnings: fileWarnings } = findPublishedNodeFiles(
		packageDir,
		packageJson,
		publishedJsFiles,
	);
	if (files.length === 0) return { passed: true, warnings: fileWarnings };

	let nodes: Awaited<ReturnType<typeof loadNodes>>;
	try {
		nodes = await loadNodes(packageDir, files);
	} catch (error: unknown) {
		const message = `Could not load the nodes to check their descriptions: ${errorMessage(error)}`;
		return {
			passed: true,
			warnings: [...fileWarnings, wholeFileFinding('package.json', null, message)],
		};
	}

	const warnings = [
		...fileWarnings,
		...nodes.flatMap((node) =>
			'error' in node
				? [
						wholeFileFinding(
							node.file,
							null,
							`Could not load the node to check its description: ${node.error}`,
						),
					]
				: [],
		),
	];
	const problems = await Promise.all(nodes.map(checkUsableAsTool));
	const findings = problems
		.filter((problem) => problem !== null)
		.map((problem) => wholeFileFinding(problem.file, problem.rule, problem.message));

	if (findings.length === 0) return { passed: true, warnings };
	return {
		passed: false,
		check: CHECKS.DESCRIPTION,
		message: `Node description violations found: ${findings.length} in the package`,
		details: formatDescriptionFindings(findings),
		findings,
		warnings,
	};
};

const withDescriptionResult = (
	lintResult: AnalysisResult,
	descriptionResult: AnalysisResult,
): AnalysisResult => {
	const warnings = [...(lintResult.warnings ?? []), ...(descriptionResult.warnings ?? [])];
	return { ...descriptionResult, warnings };
};

/**
 * Lints a package directory on disk the way a published package is linted, so
 * authors can check it before they submit. npm provenance and the attested
 * source only exist after publishing, so this skips them.
 */
export const analyzeLocalPackage = async (packageDir: string): Promise<PackageScan> => {
	const packageJson = readPackageJson(packageDir);
	const packageName = field(packageJson, 'name');
	if (typeof packageName !== 'string') {
		throw new ScanInputError(`No package name in the package.json in "${packageDir}"`);
	}
	const rawVersion = field(packageJson, 'version');
	const version = typeof rawVersion === 'string' ? rawVersion : null;
	const label = formatPackageSpec(packageName, version);

	const publishedJsFiles = listPublishedFiles(packageDir).filter((file) => file.endsWith('.js'));
	if (publishedJsFiles.length === 0) {
		stdout.write(
			'⚠️ The package has no JavaScript files to publish. Build it to also lint the compiled output.\n',
		);
	}

	stdout.write(`Analyzing "${label}"...`);
	const lintResult = mergeResults(
		await lintDirectory(packageDir, SOURCE_FILE_PATTERNS),
		await lintDirectory(packageDir, [
			'package.json',
			...publishedJsFiles.map((file) => glob.escapePath(file)),
		]),
	);
	// Loading a node runs its code, so only a package that passed the lint rules is loaded
	const result =
		lintResult.passed && canLoadNodes()
			? withDescriptionResult(
					lintResult,
					await checkNodeDescriptions(packageDir, packageJson, publishedJsFiles),
				)
			: lintResult;
	writeAnalyzed(label, result);

	const skippedChecks = canLoadNodes()
		? LOCAL_SKIPPED_CHECKS
		: [...LOCAL_SKIPPED_CHECKS, CHECKS.DESCRIPTION];
	return { packageName, version, ...result, skippedChecks };
};

export const analyzePackageByName = async (
	packageName: string,
	version: string | null,
): Promise<PackageScan> => {
	let sourceInfo: SourceRepo | null = null;
	try {
		const { data: packageMetadata } = await axios.get<PackageMetadata>(
			`${registry}/${packageName}`,
		);
		const exactVersion = resolveVersion(packageMetadata, version);
		const label = `${packageName}@${exactVersion}`;

		stdout.write(`Checking provenance for "${label}"...`);
		const provenanceResult = checkPackageProvenance(packageMetadata, exactVersion);
		if (stdout.isTTY) {
			stdout.clearLine(0);
			stdout.cursorTo(0);
		}

		if (!provenanceResult.passed) {
			stdout.write(`❌ Provenance check failed for "${label}" \n`);

			return {
				packageName,
				version: exactVersion,
				...provenanceResult,
				check: CHECKS.PROVENANCE,
			};
		}

		stdout.write(`✅ Provenance check passed for "${label}" \n`);

		// Lint the source the provenance attestation points at: the
		// node/credential rules are written for `.ts` sources and mostly no-op
		// (or false-positive on filenames) against the compiled output shipped
		// in the tarball. An unreachable source is a hard failure — falling
		// back to a tarball-only scan would silently reintroduce that blind
		// spot.
		stdout.write(`Fetching source for "${label}"...`);
		let sourceDir: string | null = null;
		let sourceError: unknown = null;
		try {
			sourceInfo = await fetchSourceInfo(packageName, exactVersion);
			if (sourceInfo) {
				sourceDir = await downloadAndExtractSource(sourceInfo, packageName);
			}
		} catch (error: unknown) {
			sourceError = error;
		}
		if (stdout.isTTY) {
			stdout.clearLine(0);
			stdout.cursorTo(0);
		}

		if (!sourceDir || !sourceInfo) {
			const reason = sourceError
				? errorMessage(sourceError)
				: 'unsupported or unlocatable source repository';
			stdout.write(`❌ Could not fetch source for "${label}" \n`);

			if (sourceError && !isSourceUnavailable(sourceError)) {
				return {
					packageName,
					version: exactVersion,
					passed: false,
					check: CHECKS.SOURCE_REPOSITORY,
					message: `Analysis failed: could not fetch the attested source repository (${reason})`,
					incomplete: true,
				};
			}

			return {
				packageName,
				version: exactVersion,
				passed: false,
				check: CHECKS.SOURCE_REPOSITORY,
				message: `Could not fetch the source repository recorded in the package's npm provenance (${reason}). The scan lints the attested source, so it must be reachable — publish with provenance from a public GitHub repository.`,
			};
		}

		const shortCommit = sourceInfo.gitCommit.slice(0, 7);
		stdout.write(
			`✅ Fetched source from "github.com/${sourceInfo.owner}/${sourceInfo.repo}@${shortCommit}" \n`,
		);

		stdout.write(`Downloading "${label}"...`);
		const packageDir = await downloadAndExtractPackage(packageName, exactVersion);
		if (stdout.isTTY) {
			stdout.clearLine(0);
			stdout.cursorTo(0);
		}
		stdout.write(`✅ Downloaded "${label}" \n`);

		stdout.write(`Analyzing "${label}"...`);
		// The source checkout gets the full rule set on real `.ts` sources.
		// The shipped artifact must stay scanned too: provenance pins the
		// source commit, not the build output — a build step can emit anything
		// into `dist/`. Scope the tarball leg to compiled `.js` and the
		// published package.json; `.ts`/`.d.ts` declarations are covered better
		// by the source scan and only false-positive on filename rules here.
		const analysisResult = mergeResults(
			await lintDirectory(sourceDir, SOURCE_FILE_PATTERNS),
			await lintDirectory(packageDir, ['**/*.js', 'package.json']),
		);
		writeAnalyzed(label, analysisResult);

		return {
			packageName,
			version: exactVersion,
			...analysisResult,
			source: sourceInfo,
		};
	} catch (error: unknown) {
		console.error(`Failed to analyze "${formatPackageSpec(packageName, version)}":`, error);
		return {
			packageName,
			version,
			passed: false,
			message: `Analysis failed: ${errorMessage(error)}`,
			incomplete: true,
			...(sourceInfo ? { source: sourceInfo } : {}),
		};
	}
};
