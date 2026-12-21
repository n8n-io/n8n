import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type { ExecutionRepository, IExecutionResponse, WorkflowRepository } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { EventMessageWorkflow } from '../../event-message-classes/event-message-workflow';
import { MessageEventBusLogWriter } from '../../message-event-bus-writer/message-event-bus-log-writer';
import { MessageEventBus } from '../message-event-bus';
import type { WorkflowCrashJournal } from '@/crash-loop/workflow-crash-journal';
import type { ExecutionCrashService } from '@/executions/execution-crash.service';
import type { ExecutionRecoveryService } from '@/executions/execution-recovery.service';

vi.unmock('@/eventbus/message-event-bus/message-event-bus');
vi.unmock('node:fs');

interface BusConfigOverrides {
	logFullPath?: string;
	logBaseName?: string;
	keepLogCount?: number;
	crashRecoveryMode?: 'simple' | 'extensive';
	executionsMode?: 'regular' | 'queue';
	workflowDeactivationEnabled?: boolean;
}

const buildGlobalConfig = (overrides: BusConfigOverrides = {}) =>
	mock<GlobalConfig>({
		eventBus: {
			logWriter: {
				logBaseName: overrides.logBaseName ?? 'n8nEventLog',
				logFullPath: overrides.logFullPath ?? '',
				keepLogCount: overrides.keepLogCount ?? 3,
				maxFileSizeInKB: 10240,
				maxMessagesPerParse: 10_000,
				maxTotalMessagesPerFile: 500_000,
			},
			checkUnsentInterval: 0,
			crashRecoveryMode: overrides.crashRecoveryMode ?? 'extensive',
		},
		executions: {
			mode: overrides.executionsMode ?? 'regular',
			recovery: { workflowDeactivationEnabled: overrides.workflowDeactivationEnabled ?? false },
		},
	});

describe('MessageEventBus.initialize', () => {
	let tempDir: string;
	let logger: ReturnType<typeof mock<Logger>>;
	let getInstanceSpy: MockInstance;
	const mockedWriter = mock<MessageEventBusLogWriter>();
	const executionRepository = mock<ExecutionRepository>();
	const workflowRepository = mock<WorkflowRepository>();
	const executionCrashService = mock<ExecutionCrashService>();
	const recoveryService = mock<ExecutionRecoveryService>();
	const workflowCrashJournal = mock<WorkflowCrashJournal>();

	const buildBus = (globalConfig: GlobalConfig) =>
		new MessageEventBus(
			logger,
			executionRepository,
			workflowRepository,
			recoveryService,
			executionCrashService,
			globalConfig,
			mock<InstanceSettings>({ n8nFolder: tempDir }),
			workflowCrashJournal,
		);

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'message-event-bus-test-'));
		logger = mock<Logger>();
		getInstanceSpy = vi
			.spyOn(MessageEventBusLogWriter, 'getInstance')
			.mockResolvedValue(mockedWriter);
		mockedWriter.getUnsentAndUnfinishedExecutions.mockResolvedValue({
			unsentMessages: [],
			unfinishedExecutions: {},
		});
		mockedWriter.getLogFileName.mockReturnValue('mocked.log');
		mockedWriter.isRecoveryProcessRunning.mockReturnValue(false);
		executionRepository.findUnfinishedIds.mockResolvedValue([]);
		executionRepository.findRunningIds.mockResolvedValue([]);
		workflowRepository.getWorkflowInfo.mockResolvedValue([]);
	});

	afterEach(() => {
		getInstanceSpy.mockRestore();
		rmSync(tempDir, { recursive: true, force: true });
		vi.unstubAllEnvs();
		vi.clearAllMocks();
	});

	describe('path routing', () => {
		it.each<{
			name: string;
			workerId?: string;
			webhookProcessorId?: string;
			expectedBase: (dir: string) => string;
		}>([
			{
				name: 'worker default appends -worker suffix',
				workerId: 'host-1',
				expectedBase: (dir) => join(dir, 'n8nEventLog-worker'),
			},
			{
				name: 'webhook processor default appends -webhook-processor suffix',
				webhookProcessorId: 'host-2',
				expectedBase: (dir) => join(dir, 'n8nEventLog-webhook-processor'),
			},
			{
				name: 'main default has no suffix',
				expectedBase: (dir) => join(dir, 'n8nEventLog'),
			},
		])('$name', async ({ workerId, webhookProcessorId, expectedBase }) => {
			const bus = buildBus(buildGlobalConfig({ logFullPath: '' }));

			await bus.initialize({ workerId, webhookProcessorId });

			expect(getInstanceSpy).toHaveBeenCalledWith({
				resolvedPath: { logFullBasePath: expectedBase(tempDir) },
			});
		});
	});

	it('warns when logFullPath is set and a default-location log exists', async () => {
		const stalePath = join(tempDir, 'n8nEventLog-worker.log');
		writeFileSync(stalePath, '');
		const customLog = join(tempDir, 'custom.log');
		const bus = buildBus(buildGlobalConfig({ logFullPath: customLog }));

		await bus.initialize({ workerId: 'host-1' });

		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(stalePath));
	});

	describe('startup recovery', () => {
		it('merges log and database unfinished ids, logs active workflows, and marks them crashed in simple mode', async () => {
			mockedWriter.getUnsentAndUnfinishedExecutions.mockResolvedValue({
				unsentMessages: [],
				unfinishedExecutions: { b: [], c: [] },
			});
			executionRepository.findUnfinishedIds.mockResolvedValue(['a', 'b']);
			workflowRepository.getWorkflowInfo.mockResolvedValue([{ id: 'w1', name: 'W1' }]);
			const bus = buildBus(buildGlobalConfig({ crashRecoveryMode: 'simple' }));

			await bus.initialize({});

			expect(workflowRepository.getWorkflowInfo).toHaveBeenCalledWith({ activeOnly: true });
			expect(logger.info).toHaveBeenCalledWith('   - W1 (ID: w1)');
			expect(executionCrashService.markAsCrashed).toHaveBeenCalledWith(
				['b', 'c', 'a'],
				'startup-recovery',
			);
		});

		it('crashes the other executions and starts when one execution cannot be marked in simple mode', async () => {
			executionRepository.findUnfinishedIds.mockResolvedValue(['a', 'bad', 'c']);
			const crashedIds: string[] = [];
			executionCrashService.markAsCrashed.mockImplementation(async (executionIds) => {
				const ids = [executionIds].flat();
				// One failed insert rolls back every execution of the batch.
				if (ids.includes('bad')) throw new Error('ended insert failed');
				crashedIds.push(...ids);
				return [];
			});
			onTestFinished(() => {
				executionCrashService.markAsCrashed.mockReset();
			});
			const bus = buildBus(buildGlobalConfig({ crashRecoveryMode: 'simple' }));

			await bus.initialize({});

			expect(crashedIds).toEqual(['a', 'c']);
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to recover execution bad at startup: ended insert failed',
				expect.objectContaining({ executionId: 'bad' }),
			);
			expect(mockedWriter.endRecoveryProcess).toHaveBeenCalledTimes(1);
		});

		it('recovers the other executions and starts when recovery fails in extensive mode', async () => {
			executionRepository.findUnfinishedIds.mockResolvedValue(['a', 'bad', 'c']);
			recoveryService.recoverFromLogs.mockImplementation(async (executionId) => {
				if (executionId === 'bad') throw new Error('ended insert failed');
				return mock<IExecutionResponse>({ status: 'crashed', workflowId: `wf-${executionId}` });
			});
			recoveryService.autoDeactivateWorkflowsIfNeeded.mockRejectedValue(
				new Error('deactivation insert failed'),
			);
			onTestFinished(() => {
				recoveryService.recoverFromLogs.mockReset();
				recoveryService.autoDeactivateWorkflowsIfNeeded.mockReset();
			});
			const bus = buildBus(buildGlobalConfig({ workflowDeactivationEnabled: true }));

			await bus.initialize({});

			expect(logger.warn).toHaveBeenCalledWith('Found unfinished executions: a, c');
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to recover execution bad at startup: ended insert failed',
				expect.objectContaining({ executionId: 'bad' }),
			);
			expect(recoveryService.autoDeactivateWorkflowsIfNeeded).toHaveBeenCalledWith(
				new Set(['wf-a', 'wf-c']),
			);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to deactivate crashed workflows at startup: deactivation insert failed',
				expect.anything(),
			);
			expect(mockedWriter.endRecoveryProcess).toHaveBeenCalledTimes(1);
		});

		it('notes the workflows of the logged executions that are still running', async () => {
			const started = (workflowId?: string) =>
				new EventMessageWorkflow({ eventName: 'n8n.workflow.started', payload: { workflowId } });
			mockedWriter.getUnsentAndUnfinishedExecutions.mockResolvedValue({
				unsentMessages: [],
				unfinishedExecutions: {
					a: [started('wf-1')],
					b: [started('wf-2')],
					c: [started('wf-3')],
					d: [started()],
				},
			});
			executionRepository.findRunningIds.mockResolvedValue(['a', 'd']);
			const bus = buildBus(buildGlobalConfig({ crashRecoveryMode: 'simple' }));

			await bus.initialize({});

			expect(executionRepository.findRunningIds).toHaveBeenCalledWith(['a', 'b', 'c', 'd']);
			expect(workflowCrashJournal.noteUnfinishedExecutions).toHaveBeenCalledWith(new Set(['wf-1']));
		});

		it('notes only manual executions in queue mode, while they are not offloaded', async () => {
			vi.stubEnv('OFFLOAD_MANUAL_EXECUTIONS_TO_WORKERS', '');
			const started = (workflowId: string, isManual: boolean) =>
				new EventMessageWorkflow({
					eventName: 'n8n.workflow.started',
					payload: { workflowId, isManual },
				});
			mockedWriter.getUnsentAndUnfinishedExecutions.mockResolvedValue({
				unsentMessages: [],
				unfinishedExecutions: { a: [started('wf-1', true)], b: [started('wf-2', false)] },
			});
			executionRepository.findRunningIds.mockResolvedValue(['a']);
			const bus = buildBus(
				buildGlobalConfig({ crashRecoveryMode: 'simple', executionsMode: 'queue' }),
			);

			await bus.initialize({});

			expect(executionRepository.findRunningIds).toHaveBeenCalledWith(['a']);
			expect(workflowCrashJournal.noteUnfinishedExecutions).toHaveBeenCalledWith(new Set(['wf-1']));
		});

		it('skips the query in queue mode when manual executions are offloaded', async () => {
			vi.stubEnv('OFFLOAD_MANUAL_EXECUTIONS_TO_WORKERS', 'true');
			mockedWriter.getUnsentAndUnfinishedExecutions.mockResolvedValue({
				unsentMessages: [],
				unfinishedExecutions: {
					a: [
						new EventMessageWorkflow({
							eventName: 'n8n.workflow.started',
							payload: { workflowId: 'wf-1', isManual: true },
						}),
					],
				},
			});
			const bus = buildBus(
				buildGlobalConfig({ crashRecoveryMode: 'simple', executionsMode: 'queue' }),
			);

			await bus.initialize({});

			expect(executionRepository.findRunningIds).not.toHaveBeenCalled();
			expect(workflowCrashJournal.noteUnfinishedExecutions).not.toHaveBeenCalled();
		});

		it('does not read unfinished executions from the database in queue mode', async () => {
			mockedWriter.getUnsentAndUnfinishedExecutions.mockResolvedValue({
				unsentMessages: [],
				unfinishedExecutions: { b: [], c: [] },
			});
			const bus = buildBus(
				buildGlobalConfig({ crashRecoveryMode: 'simple', executionsMode: 'queue' }),
			);

			await bus.initialize({});

			expect(executionRepository.findUnfinishedIds).not.toHaveBeenCalled();
			expect(executionRepository.findRunningIds).not.toHaveBeenCalled();
			expect(executionCrashService.markAsCrashed).toHaveBeenCalledWith(
				['b', 'c'],
				'startup-recovery',
			);
		});
	});
});
