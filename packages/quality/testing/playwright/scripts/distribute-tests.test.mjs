import { encodeImpactMap } from '@n8n/test-impact';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', () => ({ execFileSync: vi.fn() }));

const NON_APP_FILES = [
	'packages/cli/src/server.test.ts',
	'packages/frontend/editor-ui/src/App.spec.vue',
	'packages/core/src/task.test.js',
	'packages/core/src/task.spec.mjs',
	'packages/cli/src/__tests__/helpers.ts',
	'packages/cli/src/__mocks__/service.ts',
	'packages/cli/src/__fixtures__/workflow.ts',
	'packages/cli/src/test/helpers.ts',
	'packages/cli/test/integration/server.ts',
	'packages/frontend/editor-ui/src/components/Button.stories.ts',
	'packages/cli/src/types.d.ts',
	'packages/cli/src/types.d.mts',
	'packages/cli/package.json',
	'packages/cli/tsconfig.json',
	'packages/cli/vitest.config.ts',
	'packages/cli/scripts/build.mjs',
	'packages/cli/src/schema.json',
	'packages/cli/src/README.md',
	'packages/cli/dist/server.js',
	'packages/quality/testing/test-impact/src/select.ts',
	'packages/quality/testing/janitor/src/cli.ts',
	'packages/@n8n/eslint-config/src/base.ts',
	'packages/@n8n/node-cli/src/index.ts',
	'packages/@n8n/backend-test-utils/src/index.ts',
	'packages/frontend/@n8n/storybook/src/main.ts',
	'packages/frontend/@n8n/frontend-vite-config/src/index.ts',
	'packages/modules/inbox/frontend/src/components/InboxList.test.ts',
	'packages/modules/inbox/frontend/src/components/InboxList.spec.vue',
	'packages/modules/inbox/frontend/src/__tests__/helpers.ts',
	'packages/modules/inbox/frontend/src/components/InboxList.stories.ts',
	'packages/modules/inbox/frontend/src/types.d.ts',
	'packages/modules/inbox/frontend/vitest.config.ts',
	'packages/modules/inbox/frontend/scripts/build.mjs',
	'packages/modules/apps/backend/src/apps.controller.test.ts',
	'packages/modules/apps/backend/src/apps.controller.spec.ts',
	'packages/modules/apps/backend/src/__tests__/helpers.ts',
	'packages/modules/apps/backend/src/__mocks__/service.ts',
	'packages/modules/apps/backend/src/__fixtures__/app.ts',
	'packages/modules/apps/backend/src/types.d.ts',
	'packages/modules/apps/backend/vitest.config.ts',
	'packages/modules/apps/backend/scripts/build.mjs',
	'packages/modules/apps/backend/dist/apps.controller.js',
	'scripts/build.mjs',
	'.github/scripts/check.ts',
];

async function distribute(selection) {
	execFileSync.mockReturnValue(JSON.stringify(selection));
	await import('./distribute-tests.mjs');
}

describe('E2E coverage warning', () => {
	const originalArgv = process.argv;
	let stderr;

	beforeEach(() => {
		vi.resetModules();
		execFileSync.mockReset();
		process.argv = [
			'node',
			'distribute-tests.mjs',
			'--matrix',
			'1',
			'--impact',
			'--files=packages/cli/src/server.ts',
		];
		stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(() => {
		process.argv = originalArgv;
		vi.restoreAllMocks();
	});

	it('counts and lists only uncovered app source files', async () => {
		const appFiles = [
			'packages/cli/src/server.ts',
			'packages/frontend/editor-ui/src/App.vue',
			'packages/nodes-base/nodes/Markdown/Markdown.node.ts',
			'packages/@n8n/nodes-langchain/nodes/agents/Agent.node.ts',
			'packages/@n8n/utils/src/index.ts',
		];
		await distribute({ mode: 'scoped', specs: [], uncovered: [...NON_APP_FILES, ...appFiles] });

		expect(stderr).toHaveBeenCalledWith(
			`  ⚠ 5 changed file(s) have no E2E coverage — not run, relying on unit + sanity: ${appFiles.join(', ')}`,
		);
	});

	it.each([
		'packages/modules/inbox/frontend/src/components/InboxList.vue',
		'packages/modules/insights/frontend/src/index.ts',
		'packages/modules/apps/backend/src/apps.controller.ts',
		'packages/modules/insights/backend/src/insights.controller.ts',
		'packages/modules/quick-connect/backend/src/quick-connect.controller.ts',
		'packages/modules/workflow-builder/backend/src/workflow-builder.module.ts',
	])('warns for uncovered app module source: %s', async (file) => {
		process.argv[process.argv.length - 1] = `--files=${file}`;
		await distribute({ mode: 'scoped', specs: [], uncovered: [...NON_APP_FILES, file] });

		expect(stderr).toHaveBeenCalledWith(
			`  ⚠ 1 changed file(s) have no E2E coverage — not run, relying on unit + sanity: ${file}`,
		);
	});

	it('uses the app source count for the sample limit', async () => {
		const appFiles = Array.from({ length: 7 }, (_, i) => `packages/core/src/source-${i}.ts`);
		await distribute({ mode: 'scoped', specs: [], uncovered: [...NON_APP_FILES, ...appFiles] });

		expect(stderr).toHaveBeenCalledWith(
			`  ⚠ 7 changed file(s) have no E2E coverage — not run, relying on unit + sanity: ${appFiles.slice(0, 5).join(', ')}, +2 more`,
		);
	});

	it.each([NON_APP_FILES, [], undefined])(
		'does not warn without uncovered app source',
		async (uncovered) => {
			await distribute({ mode: 'scoped', specs: [], uncovered });

			expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining('have no E2E coverage'));
		},
	);

	it('keeps broad selection without a coverage warning', async () => {
		await distribute({ mode: 'broad', uncovered: ['packages/cli/src/server.ts'] });

		expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining('have no E2E coverage'));
		expect(stderr).toHaveBeenCalledWith('  mode: broad');
	});

	it('keeps the full uncovered list in selector JSON output', async () => {
		const selection = {
			mode: 'scoped',
			specs: [],
			uncovered: [...NON_APP_FILES, 'packages/cli/src/server.ts'],
		};
		const output = JSON.stringify(selection);
		execFileSync.mockReturnValue(output);
		const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
		process.argv = [
			'node',
			fileURLToPath(new URL('./select-affected-e2e.mjs', import.meta.url)),
			...selection.uncovered,
		];

		await import('./select-affected-e2e.mjs');

		expect(execFileSync).toHaveBeenCalledTimes(1);
		expect(execFileSync).toHaveBeenCalledWith(
			'node',
			expect.arrayContaining(['select', `--changed-files=${selection.uncovered.join(',')}`]),
			{ encoding: 'utf-8' },
		);
		expect(stdout).toHaveBeenCalledWith(output);
	});

	it('skips playwright --list when impact matches 0 specs', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		process.argv = [
			'node',
			'distribute-tests.mjs',
			'--matrix',
			'4',
			'--orchestrate',
			'--impact',
			'--files=packages/cli/src/server.ts',
		];
		await distribute({ mode: 'scoped', specs: [], uncovered: [] });

		expect(execFileSync).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith(
			JSON.stringify([{ shard: 1, specs: '', images: '', skip: true }]),
		);
	});
});

describe('Shard matrix from one Playwright list pass', () => {
	const originalArgv = process.argv;
	const spec = (path, extra = {}) => ({
		path,
		capabilities: [],
		services: [],
		fixturePools: [`pool:${path}`],
		...extra,
	});
	// Playwright lists specs in no useful order. The matrix must not depend on it.
	const DISCOVERED = [
		spec('tests/e2e/z-proxy.spec.ts', { capabilities: ['proxy'] }),
		spec('tests/e2e/a-vault.spec.ts', { services: ['vault'] }),
		spec('tests/e2e/m-slow.spec.ts'),
		spec('tests/infrastructure/not-e2e.spec.ts'),
		spec('tests/e2e/ai/hitl-for-tools.spec.ts'),
	];
	let tempDir;
	let log;

	/** Runs the script. `selection` is the answer of the impact selector. */
	async function matrixFor(argv, discovered, selection) {
		execFileSync.mockImplementation((_command, args, options) => {
			if (!args.includes('--list')) return JSON.stringify(selection);
			writeFileSync(options.env.DISTRIBUTION_COUNTER_OUTPUT, JSON.stringify({ specs: discovered }));
			return '';
		});
		process.argv = ['node', 'distribute-tests.mjs', '--matrix', '4', '--orchestrate', ...argv];
		await import('./distribute-tests.mjs');
		return JSON.parse(log.mock.calls[0][0]);
	}

	beforeEach(() => {
		vi.resetModules();
		execFileSync.mockReset();
		tempDir = mkdtempSync(join(tmpdir(), 'distribute-tests-'));
		writeFileSync(
			join(tempDir, 'metrics.json'),
			JSON.stringify({ specs: { 'tests/e2e/m-slow.spec.ts': { avgDuration: 90_000 } } }),
		);
		vi.doMock('../janitor.config.mjs', () => ({
			default: {
				rootDir: tempDir,
				orchestration: {
					metricsPath: 'metrics.json',
					specFilter: 'tests/e2e/',
					defaultDuration: 60_000,
					maxGroupDuration: 300_000,
				},
			},
		}));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		log = vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(() => {
		process.argv = originalArgv;
		vi.doUnmock('../janitor.config.mjs');
		vi.doUnmock('./select-affected-e2e.mjs');
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		rmSync(tempDir, { recursive: true, force: true });
	});

	function schedulerRequest() {
		vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', 'https://oidc.invalid/token?job=1');
		vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'job-token');
		return vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(Response.json({ value: 'job-identity' }));
	}

	it('schedules only the runnable impact selection and shares the same manifest across runners', async () => {
		const output = join(tempDir, 'job-output');
		vi.stubEnv('GITHUB_OUTPUT', output);
		vi.stubEnv('GITHUB_RUN_ATTEMPT', '1');
		const selected = ['tests/e2e/a-vault.spec.ts', 'tests/e2e/m-slow.spec.ts'];
		const run = '24457436-2d7a-4dd6-a6b5-0ffef1264345';
		const request = schedulerRequest().mockResolvedValueOnce(
			Response.json({
				strategy: 'dynamic',
				specs: selected,
				run,
				shardCount: 2,
				missingTimings: 0,
			}),
		);
		vi.stubEnv(
			'PLAYWRIGHT_IMPACT_SELECTION',
			JSON.stringify({ mode: 'scoped', specs: [...selected, DISCOVERED[4].path] }),
		);
		vi.stubEnv('PLAYWRIGHT_LIVE_METRICS', join(tempDir, 'live.json'));
		writeFileSync(
			join(tempDir, 'live.json'),
			JSON.stringify({
				specs: {
					'tests/e2e/a-vault.spec.ts': { avgDuration: 12_000, flakyRate: 0.02, testCount: 3 },
					'tests/e2e/m-slow.spec.ts': { avgDuration: 86_400_001 },
					'tests/e2e/z-proxy.spec.ts': { avgDuration: 50_000 },
				},
			}),
		);
		const matrix = await matrixFor(['--from-impact', '--devhub'], DISCOVERED);
		const calls = request.mock.calls.map(([url, options]) => [
			String(url),
			options.headers.authorization,
			options.body && JSON.parse(options.body),
		]);
		expect(calls).toEqual([
			[
				'https://oidc.invalid/token?job=1&audience=devhub-ci-scheduler',
				'Bearer job-token',
				undefined,
			],
			[
				'https://devhub.services.n8n.cloud/api/v1/ci/scheduler/plan',
				'Bearer job-identity',
				{
					changedFiles: [],
					maxRunners: 4,
					metrics: {
						'tests/e2e/a-vault.spec.ts': { avgDuration: 12_000, flakyRate: 0.02 },
						'tests/e2e/m-slow.spec.ts': { avgDuration: 90_000 },
					},
					specs: selected.map((path) => ({ path, fixturePools: ['pool:' + path] })),
				},
			],
		]);
		expect(matrix).toEqual(
			[1, 2].map((shard) => ({
				shard,
				schedulerAttempt: '1',
				images: 'caddy n8n postgres redis taskRunner vault',
			})),
		);
		expect(console.error).toHaveBeenCalledWith(
			'DevHub: %d specs on %d runners, %d missing timings',
			2,
			2,
			0,
		);
		expect(readFileSync(output, 'utf8').trim()).toBe(
			'scheduler=' + JSON.stringify({ run, specs: selected, attempt: '1' }),
		);
	});

	it('uses the existing shard packer if plan creation times out, without posting a second plan', async () => {
		vi.stubEnv('GITHUB_RUN_ATTEMPT', '2');
		const request = schedulerRequest().mockRejectedValue(Error('timeout'));
		const matrix = await matrixFor(['--devhub'], DISCOVERED);
		expect(request).toHaveBeenCalledTimes(2);
		expect(matrix.map((shard) => shard.staticAttempt)).toEqual(['2', '2', '2']);
		expect(matrix.map((shard) => shard.specs)).toEqual([
			'tests/e2e/m-slow.spec.ts',
			'tests/e2e/a-vault.spec.ts',
			'tests/e2e/z-proxy.spec.ts',
		]);
	});

	it('rejects a plan that loses selected specs', async () => {
		schedulerRequest().mockResolvedValueOnce(
			Response.json({
				strategy: 'dynamic',
				shardCount: 1,
				run: '24457436-2d7a-4dd6-a6b5-0ffef1264345',
				specs: ['tests/e2e/m-slow.spec.ts'],
			}),
		);
		await expect(matrixFor(['--devhub'], DISCOVERED)).rejects.toThrow('does not match');
	});

	it('uses fresh durations for packing and keeps saved timings for missing specs', async () => {
		vi.stubEnv('PLAYWRIGHT_LIVE_METRICS', join(tempDir, 'live.json'));
		writeFileSync(
			join(tempDir, 'live.json'),
			JSON.stringify({ specs: { 'tests/e2e/z-proxy.spec.ts': { avgDuration: 120_000 } } }),
		);

		const matrix = await matrixFor(['--include-metadata'], DISCOVERED);
		expect(matrix.map(({ specs, testTime }) => [specs, testTime])).toEqual([
			['tests/e2e/z-proxy.spec.ts', 120_000],
			['tests/e2e/m-slow.spec.ts', 90_000],
			['tests/e2e/a-vault.spec.ts', 60_000],
		]);
	});

	it('packs the runnable e2e specs by duration, then by path, with their images', async () => {
		const matrix = await matrixFor([], DISCOVERED);

		expect(execFileSync).toHaveBeenCalledTimes(1);
		expect(matrix).toEqual([
			{
				shard: 1,
				specs: 'tests/e2e/m-slow.spec.ts',
				images: 'caddy n8n postgres redis taskRunner',
			},
			{
				shard: 2,
				specs: 'tests/e2e/a-vault.spec.ts',
				images: 'caddy n8n postgres redis taskRunner vault',
			},
			{
				shard: 3,
				specs: 'tests/e2e/z-proxy.spec.ts',
				images: 'caddy mockserver n8n postgres redis taskRunner',
			},
		]);
	});

	it('keeps only the specs that impact selection returns', async () => {
		const matrix = await matrixFor(['--impact', '--files=packages/cli/src/server.ts'], DISCOVERED, {
			mode: 'scoped',
			specs: ['tests/e2e/a-vault.spec.ts', 'tests/e2e/ai/hitl-for-tools.spec.ts'],
		});

		expect(matrix.map((shard) => shard.specs)).toEqual(['tests/e2e/a-vault.spec.ts']);
	});

	it('skips the run when the filters remove every discovered spec', async () => {
		const matrix = await matrixFor([], DISCOVERED.slice(3));

		expect(matrix).toEqual([{ shard: 1, specs: '', images: '', skip: true }]);
	});

	it.each([
		{ specs: [] },
		{ specs: ['tests/e2e/ai/hitl-for-tools.spec.ts'] },
		{ specs: ['tests/infrastructure/not-e2e.spec.ts'] },
	])(
		'emits an empty scoped impact selection without running playwright: $specs',
		async ({ specs }) => {
			execFileSync.mockReturnValue(JSON.stringify({ mode: 'scoped', specs }));
			process.argv = [
				'node',
				'distribute-tests.mjs',
				'--select-impact',
				'--files=packages/cli/src/server.ts',
			];
			await import('./distribute-tests.mjs');

			expect(JSON.parse(log.mock.calls[0][0])).toEqual({ mode: 'scoped', specs: [] });
			expect(execFileSync).toHaveBeenCalledTimes(1);
			expect(execFileSync.mock.calls[0][1]).not.toContain('--list');
		},
	);

	it.each([
		{ specs: [], expected: { mode: 'broad' } },
		{
			specs: ['tests/e2e/m-slow.spec.ts'],
			expected: { mode: 'scoped', specs: ['tests/e2e/m-slow.spec.ts'] },
		},
	])(
		'honors force-e2e without widening a nonempty selection: $specs',
		async ({ specs, expected }) => {
			vi.stubEnv('PLAYWRIGHT_FORCE_E2E', 'true');
			process.argv = [
				'node',
				'distribute-tests.mjs',
				'--select-impact',
				'--files=packages/cli/src/server.ts',
			];
			await distribute({ mode: 'scoped', specs });
			expect(JSON.parse(log.mock.calls[0][0])).toEqual(expected);
		},
	);

	it('emits a broad impact selection without running playwright', async () => {
		execFileSync.mockReturnValue(JSON.stringify({ mode: 'broad', failOpen: 'map missing' }));
		process.argv = [
			'node',
			'distribute-tests.mjs',
			'--select-impact',
			'--files=packages/cli/src/server.ts',
		];
		await import('./distribute-tests.mjs');

		expect(JSON.parse(log.mock.calls[0][0])).toEqual({ mode: 'broad' });
		expect(execFileSync).toHaveBeenCalledTimes(1);
		expect(execFileSync.mock.calls[0][1]).not.toContain('--list');
	});

	it('reuses a saved scoped impact selection without re-running janitor', async () => {
		const target = DISCOVERED[1];
		execFileSync.mockReturnValue(
			JSON.stringify({
				mode: 'scoped',
				specs: [
					target.path,
					'tests/e2e/ai/hitl-for-tools.spec.ts',
					'tests/infrastructure/not-e2e.spec.ts',
				],
			}),
		);
		process.argv = [
			'node',
			'distribute-tests.mjs',
			'--select-impact',
			'--files=packages/cli/src/server.ts',
		];
		await import('./distribute-tests.mjs');

		const selection = JSON.parse(log.mock.calls[0][0]);
		expect(selection).toEqual({ mode: 'scoped', specs: [target.path] });
		expect(execFileSync).toHaveBeenCalledTimes(1);

		vi.resetModules();
		log.mockClear();
		execFileSync.mockClear();
		vi.stubEnv('PLAYWRIGHT_IMPACT_SELECTION', JSON.stringify(selection));
		const matrix = await matrixFor(['--from-impact', '--project=sqlite:e2e'], DISCOVERED);
		expect(matrix).toEqual([
			{ shard: 1, specs: target.path, images: 'caddy n8n postgres redis taskRunner vault' },
		]);
		expect(execFileSync).toHaveBeenCalledTimes(1);
		expect(execFileSync.mock.calls[0][1]).toContain('--list');
		expect(execFileSync.mock.calls[0][1]).toContain('--project=sqlite:e2e');
	});

	async function representativeSelectionMatrix({
		extra = '',
		full = false,
		drift = false,
		allRunnable = false,
	} = {}) {
		const file = 'packages/cli/src/server.ts';
		const paths = Array.from({ length: 30 }, (_, i) => `tests/e2e/case-${i}.spec.ts`);
		const selected = ['tests/e2e/absent.spec.ts', ...paths];
		const other = 'tests/e2e/other.spec.ts';
		const mapPath = join(tempDir, 'map.json');
		const map = encodeImpactMap(
			{
				[file]: { 1: selected },
				'other.ts': { 1: [other] },
				'boot.ts': { 1: ['<boot>'] },
			},
			'map-sha',
		);
		writeFileSync(mapPath, JSON.stringify(map));
		vi.doMock('./select-affected-e2e.mjs', async (importOriginal) => ({
			...(await importOriginal()),
			resolveMapPath: () => mapPath,
		}));
		process.argv = ['node', 'distribute-tests.mjs', '--select-impact', '--files=' + file + extra];
		await distribute({ mode: 'scoped', specs: full ? [...selected, other] : selected });
		vi.stubEnv('PLAYWRIGHT_IMPACT_SELECTION', log.mock.calls[0][0]);
		if (drift) writeFileSync(mapPath, JSON.stringify({ ...map, sha: 'other-map' }));
		vi.resetModules();
		log.mockClear();
		const discovered = paths.map((path, i) =>
			spec(path, { fixturePools: [i === 1 ? 'special' : 'default'] }),
		);
		const matrix = await matrixFor(
			['--from-impact'],
			allRunnable ? discovered : [...discovered, spec(full ? 'tests/e2e/new.spec.ts' : other)],
		);
		return matrix.flatMap((shard) => shard.specs.split(' ')).sort();
	}

	it('chooses representatives from runnable specs in each fixture pool after the CI handoff', async () => {
		expect(await representativeSelectionMatrix()).toEqual([
			'tests/e2e/case-0.spec.ts',
			'tests/e2e/case-1.spec.ts',
		]);
	});

	it('keeps all runnable impact specs when Playwright excludes licensed tests', async () => {
		vi.stubEnv('PLAYWRIGHT_GREP_INVERT', '@licensed');

		expect(await representativeSelectionMatrix()).toHaveLength(30);
	});

	it.each([
		['startup expands to every mapped spec before discovery', { full: true }],
		['the whole runnable project matches', { allRunnable: true }],
		['the map changes between jobs', { drift: true }],
		['a dependency also changes', { extra: ',packages/cli/package.json' }],
		[
			'a Playwright fixture also changes',
			{ extra: ',packages/quality/testing/playwright/fixtures/base.ts' },
		],
	])('keeps all selected specs when %s', async (_, options) => {
		expect(await representativeSelectionMatrix(options)).toHaveLength(30);
	});

	it('runs the full discovered suite from a saved broad impact selection', async () => {
		vi.stubEnv('PLAYWRIGHT_IMPACT_SELECTION', JSON.stringify({ mode: 'broad' }));
		const matrix = await matrixFor(['--from-impact'], DISCOVERED);

		expect(matrix.map((shard) => shard.specs)).toEqual([
			'tests/e2e/m-slow.spec.ts',
			'tests/e2e/a-vault.spec.ts',
			'tests/e2e/z-proxy.spec.ts',
		]);
		expect(execFileSync).toHaveBeenCalledTimes(1);
		expect(execFileSync.mock.calls[0][1]).toContain('--list');
	});

	it.each(['', '{}', JSON.stringify({ mode: 'scoped', specs: [123] })])(
		'fails instead of skipping tests when the impact selection is invalid: %j',
		async (raw) => {
			vi.stubEnv('PLAYWRIGHT_IMPACT_SELECTION', raw);
			await expect(matrixFor(['--from-impact'], DISCOVERED)).rejects.toThrow();
		},
	);
});
