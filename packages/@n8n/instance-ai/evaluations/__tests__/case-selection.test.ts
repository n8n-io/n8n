import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { CliArgs } from '../cli/args';
import type { WorkflowTestCaseWithFile } from '../data/workflows';
import type { EvalLogger } from '../harness/logger';
import { selectCases } from '../run/case-selection';

const entry = (fileSlug: string, requiresMemoryCompaction?: boolean): WorkflowTestCaseWithFile => ({
	fileSlug,
	testCase: {
		complexity: 'simple',
		tags: [],
		datasets: ['full'],
		conversation: [{ role: 'user', text: 'Build a workflow' }],
		...(requiresMemoryCompaction !== undefined ? { requiresMemoryCompaction } : {}),
	},
});

function setup(assistantRuntime: CliArgs['assistantRuntime']) {
	const args = mock<CliArgs>({
		buildViaMcp: false,
		prebuiltWorkflows: undefined,
		assistantRuntime,
	});
	const logger = mock<EvalLogger>();
	return { args, logger };
}

describe('selectCases on the Assistant agent', () => {
	beforeEach(() => {
		vi.stubEnv('N8N_EVAL_PROMPT_VERSION', undefined);
	});
	afterEach(() => vi.unstubAllEnvs());

	it('skips the cases that need memory compaction and names them', () => {
		const { args, logger } = setup('agents');

		const { testCasesWithFiles } = selectCases(
			args,
			[entry('plain'), entry('compaction-a', true), entry('compaction-b', true)],
			logger,
		);

		expect(testCasesWithFiles.map(({ fileSlug }) => fileSlug)).toEqual(['plain']);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringMatching(
				/skipping 2 .*no observer threshold override.*compaction-a, compaction-b/,
			),
		);
	});

	it('throws when every selected case needs memory compaction', () => {
		const { args, logger } = setup('agents');

		expect(() => selectCases(args, [entry('compaction-a', true)], logger)).toThrow(
			/--assistant-runtime agents supports none of the selected test cases/,
		);
	});

	it('keeps the compaction cases on the Instance AI runtime', () => {
		const { args, logger } = setup('instance-ai');

		const { testCasesWithFiles } = selectCases(
			args,
			[entry('plain'), entry('compaction-a', true)],
			logger,
		);

		expect(testCasesWithFiles).toHaveLength(2);
		expect(logger.warn).not.toHaveBeenCalled();
	});
});

describe('selectCases with Agent run fields', () => {
	const directEntry = (
		fileSlug: string,
		agentRun: Record<string, unknown>,
		scenario: Record<string, unknown> = {},
	): WorkflowTestCaseWithFile => ({
		fileSlug,
		testCase: {
			complexity: 'simple',
			tags: [],
			datasets: ['full'],
			agentRun: { ...agentRun },
			executionScenarios: [
				{ name: 's', description: 'd', dataSetup: 'x', successCriteria: 'y', ...scenario },
			],
		},
	});

	it('keeps memory and multi-turn cases without a warning: every field is acted on', () => {
		const { args, logger } = setup('instance-ai');

		const { testCasesWithFiles } = selectCases(
			args,
			[
				directEntry('memory', { configOverrides: { memory: {} } }),
				directEntry('sessions', {}, { sessions: [{ goal: 'g', maxTurns: 6 }] }),
				directEntry('plain', {}),
			],
			logger,
		);

		expect(testCasesWithFiles).toHaveLength(3);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('warns that userTurns is deprecated, and still runs the case', () => {
		const { args, logger } = setup('instance-ai');

		const { testCasesWithFiles } = selectCases(
			args,
			[
				directEntry('old-chat', {}, { userTurns: { goal: 'g', maxTurns: 6 } }),
				directEntry('new-chat', {}, { sessions: [{ goal: 'g', maxTurns: 6 }] }),
			],
			logger,
		);

		expect(testCasesWithFiles).toHaveLength(2);
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatch(/userTurns.*sessions.*old-chat/s);
		expect(vi.mocked(logger.warn).mock.calls[0][0]).not.toMatch(/new-chat/);
	});

	it('warns that the removed keepMemory is ignored, and still runs the case', () => {
		const { args, logger } = setup('instance-ai');

		const { testCasesWithFiles } = selectCases(
			args,
			[directEntry('kept', { keepMemory: true }), directEntry('stripped', { keepMemory: false })],
			logger,
		);

		expect(testCasesWithFiles).toHaveLength(2);
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatch(/keepMemory.*ignored.*kept, stripped/s);
	});
});

describe('selectCases with a prebuilt manifest', () => {
	const directEntry = (fileSlug: string): WorkflowTestCaseWithFile => ({
		fileSlug,
		testCase: {
			complexity: 'simple',
			tags: [],
			datasets: ['full'],
			agentRun: {},
			executionScenarios: [{ name: 's', description: 'd', dataSetup: 'x', successCriteria: 'y' }],
		},
	});

	function manifestArgs(manifest: Record<string, string[]>) {
		const path = join(mkdtempSync(join(tmpdir(), 'prebuilt-')), 'manifest.json');
		writeFileSync(path, JSON.stringify(manifest));
		const args = mock<CliArgs>({
			buildViaMcp: false,
			prebuiltWorkflows: path,
			baseUrls: ['http://localhost:5678'],
			filter: undefined,
			exclude: undefined,
			tier: undefined,
			assistantRuntime: 'instance-ai',
		});
		return { args, logger: mock<EvalLogger>() };
	}

	it('keeps direct Agent cases the manifest does not list, since they skip the build', () => {
		const { args, logger } = manifestArgs({ built: ['wf-1'] });

		const { testCasesWithFiles } = selectCases(
			args,
			[entry('built'), entry('unbuilt'), directEntry('direct')],
			logger,
		);

		expect(testCasesWithFiles.map(({ fileSlug }) => fileSlug)).toEqual(['built', 'direct']);
	});

	it('runs direct Agent cases when the manifest covers no workflow case', () => {
		const { args, logger } = manifestArgs({ other: ['wf-1'] });

		const { testCasesWithFiles } = selectCases(args, [directEntry('direct')], logger);

		expect(testCasesWithFiles.map(({ fileSlug }) => fileSlug)).toEqual(['direct']);
	});
});
