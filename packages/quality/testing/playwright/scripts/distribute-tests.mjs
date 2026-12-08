#!/usr/bin/env node
// @ts-check

/**
 * n8n CI Adapter for Test Distribution
 *
 * Discovers runnable specs, fixture pools, capabilities, and services in one
 * Playwright `--list` pass, packs shards with `distributeShards` from
 * `@n8n/test-impact`, and maps capabilities to n8n-specific Docker images.
 *
 * Impact scoping is a domain-partitioned UNION of two analyzers (DEVP-364):
 *   - app-source partition (changes outside packages/quality/testing/playwright/)
 *     → V8 coverage map via `janitor select` (see select-affected-e2e.mjs)
 *   - playwright-internal partition (changes inside the playwright package)
 *     → AST walk via `janitor impact --test-list`
 * Union the two spec sets, filter the discovered specs against that allowlist,
 * and balance shards over the filtered subset.
 *
 * FAIL-OPEN at every layer: if EITHER analyzer bails to broad (V8 map missing,
 * AST throws, etc.), broad wins — orchestration runs without the allowlist and
 * the full suite ships. Never skip a test on uncertainty.
 *
 * Usage:
 *   node distribute-tests.mjs --matrix <shards> --orchestrate  # GitHub Actions matrix with images
 *   node distribute-tests.mjs --matrix <shards> --orchestrate --include-metadata
 *   node distribute-tests.mjs --matrix <shards>                # Simple matrix (no distribution)
 *   node distribute-tests.mjs <shards> <index>                 # Specs for a single shard
 */

import { distributeShards } from '@n8n/test-impact';
import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'path';
import { fileURLToPath } from 'url';

import { buildDistributionSpecs, filterDistributionSpecs } from './distribution-groups.mjs';
import { getRequiredImages } from './distribution-images.mjs';
import { buildArgs, resolveMapPath } from './select-affected-e2e.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLAYWRIGHT_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
const JANITOR_CLI = path.resolve(__dirname, '..', '..', 'janitor', 'dist', 'cli.js');
const DISTRIBUTION_REPORTER = path.resolve(__dirname, 'distribution-counter-reporter.ts');
const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve('@playwright/test/cli');
const PLAYWRIGHT_PREFIX = path.relative(REPO_ROOT, PLAYWRIGHT_DIR) + path.sep;
const CONTAINER_STARTUP_TIME = 22_500; // 22.5s average per fixture

// Specs excluded from orchestrated distribution. Under coverage instrumentation
// (no container reuse + slower execution), high-flake specs balloon into
// multi-minute retry tails that tip a single shard over its timeout. Quarantine
// them here until the flakiness is fixed via the Flaky pipeline.
//   tests/e2e/ai/hitl-for-tools.spec.ts — 34.2% flakyRate (2x next worst)
// NOTE: this list is shared with impact-scoped PR CI, so a quarantined spec is
// removed from PR shards too and cannot gate a PR. If a shard's whole spec list
// is quarantined it becomes the `skip` sentinel below (never the full suite).
const QUARANTINE = new Set(['tests/e2e/ai/hitl-for-tools.spec.ts']);

/**
 * Partition CSV of changed files into (a) inside the playwright package,
 * (b) everywhere else. The AST analyzer can only trace (a); the V8 coverage
 * map keys on (b). Empty CSVs short-circuit to empty arrays.
 */
function partitionFiles(filesCsv) {
	const internal = [];
	const external = [];
	for (const raw of filesCsv.split(',')) {
		const f = raw.trim();
		if (!f) continue;
		if (f.startsWith(PLAYWRIGHT_PREFIX)) internal.push(f);
		else external.push(f);
	}
	return { internal, external };
}

/** Only executable app source can have V8 E2E coverage. */
function isCoverageWarningSource(file) {
	const sourcePath =
		/^packages\/(?:(?:cli|core|workflow)\/src|nodes-base\/(?:nodes|credentials|utils)|@n8n\/[^/]+\/(?:src|nodes|credentials|utils)|frontend\/(?:editor-ui|@n8n\/[^/]+)\/src|modules\/[^/]+\/(?:frontend|backend)\/src)\//;
	const toolingPackage =
		/^packages\/(?:@n8n\/(?:backend-test-utils|create-node|(?:eslint|oxlint|stylelint|typescript|vitest)-config|eslint-plugin-community-nodes|module-cli|node-cli)|frontend\/@n8n\/(?:frontend-vite-config|storybook))\//;
	return (
		sourcePath.test(file) &&
		!toolingPackage.test(file) &&
		/\.(?:[cm]?[jt]sx?|vue)$/.test(file) &&
		!/(?:^|\/)(?:__tests__|__mocks__|__fixtures__|tests?|fixtures|dist|node_modules)\//.test(
			file,
		) &&
		!/\.(?:test|spec|stories)\./.test(file) &&
		!/\.d\.[cm]?ts$/.test(file)
	);
}

/**
 * Query the V8 coverage map for specs affected by app-source changes.
 *
 * Returns `{ broad: true, reason }` whenever the underlying selection is broad
 * (map missing/stale/corrupt, or any unmapped change file). Broad propagates
 * up the union as "broad wins" — orchestrate runs without the allowlist.
 *
 * Any thrown error from the wrapper is caught and treated as broad — fail-open.
 */
function selectV8Specs(externalFiles, base) {
	if (externalFiles.length === 0)
		return { broad: false, specs: new Set(), reason: 'no app-source changes' };
	try {
		const cliArgs = buildArgs({
			changedFiles: externalFiles.join(','),
			mapPath: resolveMapPath(),
			allSpecs: process.env.ALL_SPECS_FILE,
			base: base ?? '',
		});
		const out = execFileSync('node', [JANITOR_CLI, ...cliArgs], {
			encoding: 'utf-8',
			stdio: ['pipe', 'pipe', 'inherit'],
		});
		const parsed = JSON.parse(out);
		if (parsed.mode === 'broad') {
			return {
				broad: true,
				// Not "unmapped": every non-fail-open broad reason is a file the map
				// can't be trusted for (runtime-defining, resolution-changing, or an
				// unscoped dependency change), which may well have a map entry.
				reason: parsed.failOpen ?? `forced broad by: ${(parsed.unmapped ?? []).join(', ')}`,
			};
		}
		// Filter only the warning. Keep the selector's full uncovered list in its JSON output.
		const uncoveredSource = (parsed.uncovered ?? []).filter(isCoverageWarningSource);
		if (uncoveredSource.length) {
			const sample = uncoveredSource.slice(0, 5).join(', ');
			const more = uncoveredSource.length > 5 ? `, +${uncoveredSource.length - 5} more` : '';
			console.error(
				`  ⚠ ${uncoveredSource.length} changed file(s) have no E2E coverage — not run, relying on unit + sanity: ${sample}${more}`,
			);
		}
		return { broad: false, specs: new Set(parsed.specs ?? []) };
	} catch (error) {
		return { broad: true, reason: `select-e2e failed: ${String(error)}` };
	}
}

/**
 * Query the AST walker for specs affected by playwright-internal changes.
 *
 * Returns a Set of spec paths (playwright-root-relative) or `{ broad: true }`
 * if the analyzer fails. The AST walk only sees relationships expressed in
 * source — a change to a non-test file the walker doesn't recognise is
 * silently dropped, but that is the AST's own concern; we only fail-open on
 * thrown errors, matching the V8 path.
 */
function selectAstSpecs(internalFiles, base) {
	if (internalFiles.length === 0) return { broad: false, specs: new Set() };
	// Strip the playwright prefix — janitor runs with cwd=PLAYWRIGHT_DIR.
	const normalized = internalFiles.map((f) =>
		f.startsWith(PLAYWRIGHT_PREFIX) ? f.slice(PLAYWRIGHT_PREFIX.length) : f,
	);
	const cliArgs = ['impact', '--test-list', `--files=${normalized.join(',')}`];
	if (base) cliArgs.push(`--base=${base}`);
	try {
		const out = execFileSync('node', [JANITOR_CLI, ...cliArgs], {
			cwd: PLAYWRIGHT_DIR,
			encoding: 'utf-8',
			stdio: ['pipe', 'pipe', 'inherit'],
		});
		const specs = out
			.split('\n')
			.map((s) => s.trim())
			.filter(Boolean);
		return { broad: false, specs: new Set(specs) };
	} catch (error) {
		return { broad: true, reason: `ast impact failed: ${String(error)}` };
	}
}

function logSelectionDecision(decision) {
	console.error('\n🎯 Impact selection:');
	console.error(`  mode: ${decision.mode}`);
	if (decision.v8) {
		const v8 = decision.v8;
		console.error(
			`  v8 (app-source): ${v8.broad ? `broad (${v8.reason})` : `${v8.specs.size} specs`}`,
		);
	} else {
		console.error('  v8 (app-source): skipped (no app-source changes)');
	}
	if (decision.ast) {
		const ast = decision.ast;
		console.error(
			`  ast (playwright): ${ast.broad ? `broad (${ast.reason})` : `${ast.specs.size} specs`}`,
		);
	} else {
		console.error('  ast (playwright): skipped (no playwright changes)');
	}
	if (decision.unionSize !== undefined) {
		console.error(`  union: ${decision.unionSize} specs`);
	}
	console.error('');
}

function loadMetrics(metricsPath, rootDir) {
	const metrics = {};
	if (!metricsPath) return metrics;

	const resolved = path.isAbsolute(metricsPath) ? metricsPath : path.resolve(rootDir, metricsPath);
	if (!existsSync(resolved)) {
		console.error(`Warning: Metrics file not found: ${resolved}`);
		return metrics;
	}

	try {
		const raw = JSON.parse(readFileSync(resolved, 'utf8'));
		if (raw && typeof raw === 'object' && raw.specs && typeof raw.specs === 'object') {
			for (const [specPath, data] of Object.entries(raw.specs)) {
				if (data && typeof data === 'object' && data.avgDuration) {
					metrics[specPath] = data.avgDuration;
				}
			}
		}
	} catch (error) {
		console.error(`Warning: Failed to parse metrics file ${resolved}: ${String(error)}`);
	}
	return metrics;
}

async function getOrchestration(numShards, options = {}) {
	const { default: janitorConfig } = await import('../janitor.config.mjs');
	const orchestration = janitorConfig.orchestration;
	const rootDir = janitorConfig.rootDir ?? PLAYWRIGHT_DIR;

	let specs = options.specs ?? [];
	if (orchestration.specFilter) {
		specs = specs.filter((spec) => spec.path.startsWith(orchestration.specFilter));
	}
	if (options.includeSpecs) {
		const include = new Set(options.includeSpecs);
		specs = specs.filter((spec) => include.has(spec.path));
	}
	specs = [...specs].sort((a, b) => a.path.localeCompare(b.path));

	const metrics = loadMetrics(orchestration.metricsPath, rootDir);
	return distributeShards(specs, numShards, metrics, orchestration);
}

function discoverSpecs(project, grepInvert) {
	const temp = mkdtempSync(path.join(tmpdir(), 'distribution-groups-'));
	const reportPath = path.join(temp, 'playwright-profiles.json');
	try {
		execFileSync(
			process.execPath,
			[
				PLAYWRIGHT_CLI,
				'test',
				'--list',
				`--project=${project}`,
				'--workers=1',
				`--reporter=${DISTRIBUTION_REPORTER}`,
				...(grepInvert ? [`--grep-invert=${grepInvert}`] : []),
			],
			{
				cwd: PLAYWRIGHT_DIR,
				env: { ...process.env, DISTRIBUTION_COUNTER_OUTPUT: reportPath },
				stdio: ['ignore', 'ignore', 'inherit'],
			},
		);
		const report = JSON.parse(readFileSync(reportPath, 'utf8'));
		return buildDistributionSpecs(report);
	} finally {
		try {
			rmSync(temp, { recursive: true, force: true });
		} catch {
			// best-effort
		}
	}
}

/**
 * Resolve the impact decision for a CI run: union AST + V8 selection over the
 * changed-files partition, OR broad if either analyzer bails.
 *
 * Returns `null` when broad — caller orchestrates without the allowlist.
 */
function resolveImpactAllowlist(filesCsv, base) {
	const { internal, external } = partitionFiles(filesCsv);
	const v8 = selectV8Specs(external, base);
	const ast = selectAstSpecs(internal, base);

	// Fail-open: either bails → broad wins. Run everything.
	if (v8.broad || ast.broad) {
		logSelectionDecision({
			mode: 'broad',
			v8: external.length > 0 ? v8 : null,
			ast: internal.length > 0 ? ast : null,
		});
		return null;
	}

	const union = new Set([...(v8.specs ?? []), ...(ast.specs ?? [])]);
	logSelectionDecision({
		mode: 'scoped',
		v8: external.length > 0 ? v8 : null,
		ast: internal.length > 0 ? ast : null,
		unionSize: union.size,
	});

	return union;
}

const args = process.argv.slice(2);
const matrixMode = args.includes('--matrix');
const orchestrateMode = args.includes('--orchestrate');
const impactMode = args.includes('--impact');
const includeMetadata = args.includes('--include-metadata');
const project =
	args.find((a) => a.startsWith('--project='))?.slice('--project='.length) ?? 'multi-main:e2e';
const grepInvert =
	args.find((a) => a.startsWith('--grep-invert='))?.slice('--grep-invert='.length) ??
	process.env.PLAYWRIGHT_GREP_INVERT;
const filesArg = args.find((a) => a.startsWith('--files='))?.slice('--files='.length) || undefined;
const baseArg = args.find((a) => a.startsWith('--base='))?.slice('--base='.length) || undefined;
const shards = parseInt(args.find((a) => !a.startsWith('-')) ?? '');

if (!shards || shards < 1) {
	console.error('Usage: node distribute-tests.mjs --matrix <shards> [--orchestrate] [--impact]');
	console.error('       node distribute-tests.mjs <shards> <index>');
	process.exit(1);
}

let impactSpecs = null;
let impactEmpty = false;
if (impactMode && filesArg) {
	impactSpecs = resolveImpactAllowlist(filesArg, baseArg);
	impactEmpty = impactSpecs !== null && impactSpecs.size === 0;
} else if (impactMode) {
	console.error('Impact: no --files provided — running full suite');
}

const skipEmptyOrchestration = matrixMode && orchestrateMode && impactEmpty;

async function orchestrateFromPlaywright() {
	const discoveredSpecs = discoverSpecs(project, grepInvert);
	const runnablePaths = discoveredSpecs.map((spec) => spec.path);
	const candidates = impactSpecs ? [...impactSpecs] : runnablePaths;
	const selectedSpecs = filterDistributionSpecs(candidates, runnablePaths, QUARANTINE);
	return await getOrchestration(shards, {
		specs: discoveredSpecs,
		includeSpecs: selectedSpecs,
	});
}

if (matrixMode) {
	if (!orchestrateMode) {
		const matrix = Array.from({ length: shards }, (_, i) => ({
			shard: i + 1,
			specs: '',
			images: '',
		}));
		console.log(JSON.stringify(matrix));
	} else if (skipEmptyOrchestration) {
		console.error('\n⏭️  No specs to run — impact selection matched 0 specs. Skipping.\n');
		console.log(JSON.stringify([{ shard: 1, specs: '', images: '', skip: true }]));
	} else {
		const result = await orchestrateFromPlaywright();

		const shardsWithSpecs = result.shards;

		if (shardsWithSpecs.length === 0) {
			console.error(
				'\n⏭️  No specs to run — all filtered out by discovery/impact/quarantine. Skipping.\n',
			);
			console.log(JSON.stringify([{ shard: 1, specs: '', images: '', skip: true }]));
		} else {
			console.error('\n📊 Shard Distribution:');
			let maxShardTime = 0;
			for (const shard of shardsWithSpecs) {
				const overhead = shard.fixtureCount * CONTAINER_STARTUP_TIME;
				const totalTime = shard.testTime + overhead;
				maxShardTime = Math.max(maxShardTime, totalTime);
				const testMins = (shard.testTime / 60_000).toFixed(1);
				const totalMins = (totalTime / 60_000).toFixed(1);
				const requirements = [...shard.capabilities, ...shard.services];
				const suffix = requirements.length > 0 ? ` [${requirements.join(', ')}]` : '';
				console.error(
					`  Shard ${shard.shard}: ${shard.specs.length} specs, ${testMins} min test + ${(overhead / 1000).toFixed(0)}s startup = ${totalMins} min${suffix}`,
				);
			}
			const totalTestMins = (result.totalTestTime / 60_000).toFixed(1);
			console.error(`\n  Total test time: ${totalTestMins} min`);
			console.error(
				`  Expected wall-clock: ~${(maxShardTime / 60_000).toFixed(1)} min (longest shard)\n`,
			);

			const matrix = shardsWithSpecs.map((shard) => ({
				shard: shard.shard,
				specs: shard.specs.join(' '),
				images: getRequiredImages(shard.capabilities, shard.services).join(' '),
				...(includeMetadata
					? {
							capabilities: shard.capabilities,
							services: shard.services,
							fixturePools: shard.fixturePools,
							fixtureCount: shard.fixtureCount,
							testTime: shard.testTime,
						}
					: {}),
			}));
			console.log(JSON.stringify(matrix));
		}
	}
} else {
	const index = parseInt(args[1]);
	if (isNaN(index) || index < 0 || index >= shards) {
		console.error(`Index must be between 0 and ${shards - 1}`);
		process.exit(1);
	}
	const result = await orchestrateFromPlaywright();
	const shard = result.shards[index];
	if (shard) {
		console.log(shard.specs.join('\n'));
	}
}
