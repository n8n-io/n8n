import { ExecutionsConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { runsOnQueueWorker } from '@/workflow-runner';

import { instrumentedRunGap } from '../instrumented-run-guard';

const V2_GAP = 'Test runs and evaluations do not support Engine v2 workflows yet.';

/**
 * `runsOnQueueWorker` is the queue decision of `WorkflowRunner.run`. A run with hooks stays on
 * main in every mode, so the guard has no queue gap and a test run cannot reach a worker.
 */
describe('instrumented run routing', () => {
	const instrumented = { configureAdditionalData: () => {} };
	const plain = { configureAdditionalData: undefined };

	function setUp(mode: 'regular' | 'queue') {
		Container.set(ExecutionsConfig, { mode } as ExecutionsConfig);
	}

	afterEach(() => {
		Container.reset();
		vi.unstubAllEnvs();
	});

	it.each<[mode: 'regular' | 'queue', offload: string | undefined, plainOnWorker: boolean]>([
		['regular', undefined, false],
		['regular', 'true', false],
		['queue', undefined, true],
		['queue', 'false', true],
		['queue', 'true', true],
	])('%s mode, legacy offload flag %s: a plain run on a worker = %s', (mode, offload, onWorker) => {
		setUp(mode);
		vi.stubEnv('OFFLOAD_MANUAL_EXECUTIONS_TO_WORKERS', offload);

		expect(runsOnQueueWorker({ mode }, plain)).toBe(onWorker);
		expect(runsOnQueueWorker({ mode }, instrumented)).toBe(false);
		expect(runsOnQueueWorker({ mode }, { ...plain, runInCurrentProcess: true })).toBe(false);
		expect(instrumentedRunGap({ settings: {} })).toBeUndefined();
	});

	it.each(['regular', 'queue'] as const)('refuses an Engine v2 workflow in %s mode', (mode) => {
		setUp(mode);

		expect(instrumentedRunGap({ settings: { engineType: 'v2' } })).toBe(V2_GAP);
	});
});
