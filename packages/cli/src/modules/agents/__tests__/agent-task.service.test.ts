import type { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
import type { Mock } from 'vitest';
import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type { User, TransactionRunner, OperationContext, Transaction } from '@n8n/db';
import type { EventService, Publisher } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings, ScheduledTaskManager } from 'n8n-core';

import { BadRequestError, NotFoundError } from '@n8n/errors';

import { AgentChangePublisher } from '../agent-change-publisher.service';
import type { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import type { AgentModificationTelemetryService } from '../agent-modification-telemetry.service';
import { AgentSaveCompletionService } from '../agent-save-completion.service';
import type { AgentSkillVersionTelemetryService } from '../agent-skill-version-telemetry.service';
import { AgentTaskService } from '../agent-task.service';
import type { AgentUpdateBroadcaster } from '../agent-update-broadcaster';
import type { AgentsSettingsService } from '../agents-settings.service';
import type { AgentTaskSnapshot } from '../entities/agent-task-snapshot.entity';
import type { AgentTask } from '../entities/agent-task.entity';
import type { Agent } from '../entities/agent.entity';
import type {
	AgentTaskRunLockHandle,
	AgentTaskRunLockRepository,
} from '../repositories/agent-task-run-lock.repository';
import type { AgentTaskSnapshotRepository } from '../repositories/agent-task-snapshot.repository';
import type { AgentTaskRepository } from '../repositories/agent-task.repository';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentTaskJobRegistrar } from '../scheduling/agent-task-job-registrar';
import { getAgentConfigHash } from '../utils/agent-config-hash';
import {
	composeStoredJsonConfig,
	createAgentSkillRefsService,
} from './test-utils/stored-agent-config';

const AGENT_ID = 'agent-1';
const PROJECT_ID = 'project-1';
const telemetryContext = { user: { id: 'user-1' } as User, modifiedBy: 'user' as const };

const agentTaskGroup = (id = AGENT_ID) => ({ type: 'agent-task', id });

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
	return {
		id: 'task-1',
		agentId: AGENT_ID,
		name: 'Daily summary',
		objective: 'Summarize messages',
		cronExpression: '0 9 * * *',
		// Null is the pre-existing shape: the cron runs on the instance timezone.
		timezone: null,
		createdAt: new Date('2026-01-01T08:00:00.000Z'),
		updatedAt: new Date('2026-01-02T08:00:00.000Z'),
		...overrides,
	} as AgentTask;
}

/**
 * `tasks` are the PUBLISHED config refs (on `activeVersion.schema`) and the DRAFT
 * refs (on `schema`). Pass refs via overrides to exercise scheduling.
 */
function makeAgent(overrides: Partial<Agent> = {}): Agent {
	return {
		id: AGENT_ID,
		projectId: 'project-1',
		versionId: 'ver-1',
		activeVersionId: 'ver-1',
		activeVersion: { versionId: 'ver-1', publishedById: 'user-1', schema: { tasks: [] } },
		schema: { name: 'A', model: 'anthropic/x', instructions: 'do', tasks: [] },
		...overrides,
	} as Agent;
}

function makePublishedAgent(
	refs: Array<{ id: string; enabled: boolean }>,
	overrides: Partial<Agent> = {},
): Agent {
	return makeAgent({
		activeVersion: {
			versionId: 'ver-1',
			publishedById: 'user-1',
			schema: { tasks: refs.map((ref) => ({ type: 'task', id: ref.id, enabled: ref.enabled })) },
		},
		...overrides,
	} as Partial<Agent>);
}

/** The common fixture: a published agent whose only task is `task-1`, enabled. */
function publishedAgentWithTask(): Agent {
	return makePublishedAgent([{ id: 'task-1', enabled: true }]);
}

function makeSnapshot(overrides: Partial<AgentTaskSnapshot> = {}): AgentTaskSnapshot {
	return {
		versionId: 'ver-1',
		taskId: 'task-1',
		enabled: true,
		name: 'Daily summary',
		objective: 'Summarize messages',
		cronExpression: '0 9 * * *',
		timezone: null,
		createdAt: new Date('2026-01-01T08:00:00.000Z'),
		updatedAt: new Date('2026-01-02T08:00:00.000Z'),
		...overrides,
	} as AgentTaskSnapshot;
}

function makeRunLock(overrides: Partial<AgentTaskRunLockHandle> = {}): AgentTaskRunLockHandle {
	return {
		agentId: AGENT_ID,
		taskId: 'task-1',
		holderId: 'holder-1',
		heldUntil: new Date('2026-01-01T08:05:00.000Z'),
		...overrides,
	};
}

async function* emptyStream(): AsyncGenerator<never> {}

// eslint-disable-next-line require-yield
async function* throwingStream(): AsyncGenerator<never> {
	throw new Error('execution failed');
}

async function flushAsyncWork(): Promise<void> {
	await new Promise((resolve) => setImmediate(resolve));
}

describe('AgentTaskService', () => {
	const logger = mock<Logger>();
	const globalConfig = {
		generic: { timezone: 'UTC' },
		multiMainSetup: { enabled: false },
		scheduler: { misfireGraceSeconds: 60 },
	} as unknown as GlobalConfig;
	let taskRepository: ReturnType<typeof mock<AgentTaskRepository>>;
	let taskSnapshotRepository: ReturnType<typeof mock<AgentTaskSnapshotRepository>>;
	let taskRunLockRepository: ReturnType<typeof mock<AgentTaskRunLockRepository>>;
	let agentRepository: ReturnType<typeof mock<AgentRepository>>;
	let agentExecutionOrchestratorService: ReturnType<typeof mock<AgentExecutionOrchestratorService>>;
	let agentTaskScheduler: ReturnType<typeof mock<ScheduledTaskManager>>;
	let publisher: ReturnType<typeof mock<Publisher>>;
	let modificationTelemetry: ReturnType<typeof mock<AgentModificationTelemetryService>>;
	let durableJobRegistrar: ReturnType<typeof mock<AgentTaskJobRegistrar>>;
	let settingsService: ReturnType<typeof mock<AgentsSettingsService>>;
	let transactionRunner: ReturnType<typeof mock<TransactionRunner>>;
	const ctx: OperationContext = { trx: mock<Transaction>() };
	let service: AgentTaskService;

	function setMultiMain(enabled: boolean): void {
		(globalConfig.multiMainSetup as { enabled: boolean }).enabled = enabled;
	}

	/** Build a service with a specific leadership role — cron registration is leader-only. */
	function buildService(isLeader: boolean): AgentTaskService {
		return new AgentTaskService(
			logger,
			globalConfig,
			taskRepository,
			taskSnapshotRepository,
			taskRunLockRepository,
			agentRepository,
			agentExecutionOrchestratorService,
			mock<InstanceSettings>({ isLeader }),
			agentTaskScheduler,
			new AgentChangePublisher(publisher, globalConfig, logger),
			durableJobRegistrar,
			new AgentSaveCompletionService(
				mock<EventService>(),
				mock<AgentUpdateBroadcaster>(),
				modificationTelemetry,
				mock<AgentSkillVersionTelemetryService>(),
			),
			settingsService,
			transactionRunner,
			createAgentSkillRefsService(),
			mock<AgentDefinitionService>(),
		);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		settingsService = mock<AgentsSettingsService>();
		settingsService.getEnabled.mockResolvedValue(true);
		setMultiMain(false);
		taskRepository = mock<AgentTaskRepository>();
		taskSnapshotRepository = mock<AgentTaskSnapshotRepository>();
		taskRunLockRepository = mock<AgentTaskRunLockRepository>();
		taskRunLockRepository.acquire.mockResolvedValue(makeRunLock());
		taskRunLockRepository.renew.mockResolvedValue(true);
		taskRunLockRepository.release.mockResolvedValue(undefined);
		// `create` fills the body so `save`/`toDto` see a complete entity.
		(taskRepository.create as unknown as Mock).mockImplementation((data: Partial<AgentTask>) =>
			makeTask(data),
		);
		agentRepository = mock<AgentRepository>();
		agentRepository.saveDraftFenced.mockResolvedValue(true);
		transactionRunner = mock<TransactionRunner>();
		transactionRunner.run.mockImplementation(async (_ctx, fn) => await fn(ctx));
		taskRepository.saveDefinitions.mockImplementation(async (tasks) => tasks);
		agentExecutionOrchestratorService = mock<AgentExecutionOrchestratorService>();
		agentTaskScheduler = mock<ScheduledTaskManager>();
		agentTaskScheduler.register.mockReturnValue(true);
		agentTaskScheduler.getTargetIds.mockReturnValue([]);
		agentTaskScheduler.hasTarget.mockReturnValue(false);
		publisher = mock<Publisher>();
		publisher.publishCommand.mockResolvedValue(undefined);
		modificationTelemetry = mock<AgentModificationTelemetryService>();
		durableJobRegistrar = mock<AgentTaskJobRegistrar>();
		// Legacy scheduling is the default under test. Durable-path cases flip this.
		durableJobRegistrar.isEnabled.mockReturnValue(false);
		// Default to the leader so existing registration assertions hold.
		service = buildService(true);
	});

	describe('create', () => {
		it('stores the absolute instant and retains the display timezone', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				Object.assign(makeAgent(), { projectId: PROJECT_ID }),
			);
			const task = await service.create(
				AGENT_ID,
				PROJECT_ID,
				{
					name: 'Report',
					objective: 'Send',
					enabled: true,
					runAt: '2099-12-25T14:00:00+01:00',
					timezone: 'Europe/Berlin',
				},
				telemetryContext,
			);
			expect(task).toMatchObject({
				cronExpression: null,
				runAt: '2099-12-25T13:00:00.000Z',
				timezone: 'Europe/Berlin',
			});
		});

		it.each([
			[{}, 'exactly one'],
			[{ runAt: '2099-01-01T00:00:00Z', cronExpression: '* * * * *' }, 'exactly one'],
			[{ runAt: '2000-01-01T00:00:00Z' }, 'future'],
			[{ runAt: 'not a date' }, 'ISO 8601'],
		] as const)('rejects invalid create schedule %j', async (schedule, message) => {
			await expect(
				service.create(
					AGENT_ID,
					PROJECT_ID,
					{
						name: 'Report',
						objective: 'Send',
						enabled: true,
						...schedule,
					},
					telemetryContext,
				),
			).rejects.toThrow(message);
		});

		it('creates the body and attaches a config ref enabled', async () => {
			const agent = makeAgent({
				schema: { name: 'a', model: 'm', instructions: 'i', tasks: [] },
			} as Partial<Agent>);
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(agent);

			const dto = await service.create(
				AGENT_ID,
				PROJECT_ID,
				{
					name: 'Daily',
					objective: 'Do X',
					cronExpression: '0 9 * * *',
					enabled: true,
				},
				telemetryContext,
			);

			expect(dto.id).toMatch(/^task_/);
			expect(dto.name).toBe('Daily');
			expect(dto.runAt).toBeNull();
			expect(taskRepository.create).toHaveBeenCalledWith(
				expect.objectContaining({
					id: expect.stringMatching(/^task_/),
					agentId: AGENT_ID,
					name: 'Daily',
					objective: 'Do X',
					cronExpression: '0 9 * * *',
					// No timezone given, so the task follows the instance timezone.
					timezone: null,
				}),
			);
			expect(agent.schema?.tasks).toEqual([
				{ type: 'task', id: expect.stringMatching(/^task_/), enabled: true },
			]);
			expect(taskRepository.saveDefinitions).toHaveBeenCalledTimes(1);
			expect(agentRepository.saveDraftFenced).toHaveBeenCalledWith(agent, ctx, undefined, {
				allowArchivedUpdate: false,
			});
		});

		it('rejects an invalid cron without creating', async () => {
			await expect(
				service.create(
					AGENT_ID,
					PROJECT_ID,
					{
						name: 'x',
						objective: 'y',
						cronExpression: 'not-a-cron',
						enabled: true,
					},
					telemetryContext,
				),
			).rejects.toThrow(BadRequestError);
			expect(taskRepository.create).not.toHaveBeenCalled();
		});

		it('persists the timezone the schedule was authored in', async () => {
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(
				makeAgent({
					schema: { name: 'a', model: 'm', instructions: 'i', tasks: [] },
				} as Partial<Agent>),
			);

			const dto = await service.create(
				AGENT_ID,
				PROJECT_ID,
				{
					name: 'Daily',
					objective: 'Do X',
					cronExpression: '0 8 * * *',
					timezone: 'Europe/London',
					enabled: true,
				},
				telemetryContext,
			);

			expect(dto.timezone).toBe('Europe/London');
			expect(taskRepository.create).toHaveBeenCalledWith(
				expect.objectContaining({ cronExpression: '0 8 * * *', timezone: 'Europe/London' }),
			);
		});

		it('rejects an unknown timezone without creating', async () => {
			await expect(
				service.create(
					AGENT_ID,
					PROJECT_ID,
					{
						name: 'x',
						objective: 'y',
						cronExpression: '0 9 * * *',
						timezone: 'Mars/Olympus_Mons',
						enabled: true,
					},
					telemetryContext,
				),
			).rejects.toThrow(BadRequestError);
			expect(taskRepository.create).not.toHaveBeenCalled();
		});

		it('does not register a cron job on create (scheduling follows publish)', async () => {
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(
				makeAgent({
					schema: { name: 'a', model: 'm', instructions: 'i', tasks: [] },
				} as Partial<Agent>),
			);

			await service.create(
				AGENT_ID,
				PROJECT_ID,
				{
					name: 'x',
					objective: 'y',
					cronExpression: '0 9 * * *',
					enabled: true,
				},
				telemetryContext,
			);

			expect(agentTaskScheduler.register).not.toHaveBeenCalled();
		});
	});

	describe('createTasks', () => {
		const taskOneDto = {
			name: 'Daily summary',
			objective: 'Do X',
			cronExpression: '0 9 * * *',
			enabled: true,
		};
		const taskTwoDto = {
			name: 'Weekly digest',
			objective: 'Do Y',
			cronExpression: '0 9 * * 1',
			enabled: true,
		};

		it('creates multiple tasks with unique enabled refs, saved with the agent in one transaction, preserving order', async () => {
			const agent = makeAgent({
				schema: { name: 'a', model: 'm', instructions: 'i', tasks: [] },
			} as Partial<Agent>);
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(agent);

			const { tasks: dtos, configHash } = await service.createTasks(
				AGENT_ID,
				PROJECT_ID,
				[taskOneDto, taskTwoDto],
				telemetryContext,
			);

			expect(dtos).toHaveLength(2);
			expect(dtos[0].name).toBe('Daily summary');
			expect(dtos[1].name).toBe('Weekly digest');
			expect(dtos[0].id).not.toEqual(dtos[1].id);

			expect(agentRepository.findByIdAndProjectId).toHaveBeenCalledTimes(1);
			expect(agent.schema?.tasks).toEqual([
				{ type: 'task', id: dtos[0].id, enabled: true },
				{ type: 'task', id: dtos[1].id, enabled: true },
			]);
			// Save task bodies and config refs in the same transaction.
			expect(transactionRunner.run).toHaveBeenCalledTimes(1);
			expect(taskRepository.saveDefinitions).toHaveBeenCalledWith(
				[
					expect.objectContaining({ name: taskOneDto.name }),
					expect.objectContaining({ name: taskTwoDto.name }),
				],
				ctx,
			);
			expect(agentRepository.saveDraftFenced).toHaveBeenCalledWith(agent, ctx, undefined, {
				allowArchivedUpdate: false,
			});
			expect(configHash).toBe(getAgentConfigHash(composeStoredJsonConfig(agent)));
		});

		it('rejects an empty batch before loading or writing anything', async () => {
			await expect(service.createTasks(AGENT_ID, PROJECT_ID, [], telemetryContext)).rejects.toThrow(
				BadRequestError,
			);

			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
			expect(taskRepository.create).not.toHaveBeenCalled();
			expect(taskRepository.saveDefinitions).not.toHaveBeenCalled();
		});

		it('rejects the whole batch without writing when any cron is invalid', async () => {
			await expect(
				service.createTasks(
					AGENT_ID,
					PROJECT_ID,
					[taskOneDto, { ...taskTwoDto, cronExpression: 'not-a-cron' }],
					telemetryContext,
				),
			).rejects.toThrow(BadRequestError);

			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
			expect(taskRepository.create).not.toHaveBeenCalled();
			expect(taskRepository.saveDefinitions).not.toHaveBeenCalled();
		});

		it('rejects when the agent is not found in the project', async () => {
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(null);

			await expect(
				service.createTasks(AGENT_ID, PROJECT_ID, [taskOneDto], telemetryContext),
			).rejects.toThrow(NotFoundError);

			expect(taskRepository.create).not.toHaveBeenCalled();
			expect(taskRepository.saveDefinitions).not.toHaveBeenCalled();
		});

		it('rejects when the agent has no config yet', async () => {
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(
				makeAgent({ schema: null } as Partial<Agent>),
			);

			await expect(
				service.createTasks(AGENT_ID, PROJECT_ID, [taskOneDto], telemetryContext),
			).rejects.toThrow(BadRequestError);

			expect(taskRepository.create).not.toHaveBeenCalled();
			expect(taskRepository.saveDefinitions).not.toHaveBeenCalled();
		});
	});

	describe('list', () => {
		it('maps task bodies to DTOs', async () => {
			(taskRepository.findByAgentId as Mock).mockResolvedValue([
				makeTask({ id: 't1' }),
				makeTask({ id: 't2' }),
			]);

			const result = await service.list(AGENT_ID);

			expect(result.map((task) => task.id)).toEqual(['t1', 't2']);
		});

		it('serializes timestamps to ISO strings', async () => {
			(taskRepository.findByAgentId as Mock).mockResolvedValue([makeTask()]);

			const [dto] = await service.list(AGENT_ID);

			expect(dto.createdAt).toBe('2026-01-01T08:00:00.000Z');
			expect(dto.updatedAt).toBe('2026-01-02T08:00:00.000Z');
		});
	});

	describe('update', () => {
		/** The task row `update` mutates, with both lookups it performs stubbed. */
		function arrangeUpdate(overrides: Partial<AgentTask> = {}): AgentTask {
			const task = makeTask(overrides);
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(task);
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(makeAgent());
			return task;
		}

		it('switches schedule types and preserves an expired date on a name change', async () => {
			const task = arrangeUpdate({
				runAt: new Date('2001-01-01T12:00:00.000Z'),
				cronExpression: null,
			});
			const patch = async (dto: Parameters<AgentTaskService['update']>[3]) =>
				await service.update(AGENT_ID, PROJECT_ID, task.id, dto, telemetryContext);
			expect(await patch({ name: 'New' })).toMatchObject({
				name: 'New',
				runAt: '2001-01-01T12:00:00.000Z',
			});
			await expect(patch({ runAt: '2002-01-01T00:00:00Z' })).rejects.toThrow('future');
			expect(await patch({ cronExpression: '0 9 * * *' })).toMatchObject({
				runAt: null,
				cronExpression: '0 9 * * *',
			});
			await expect(patch({ cronExpression: null })).rejects.toThrow('exactly one');
			expect(await patch({ runAt: '2099-02-01T12:00:00Z' })).toMatchObject({
				runAt: '2099-02-01T12:00:00.000Z',
				cronExpression: null,
			});
		});

		it('updates body fields without registering a cron (publish-driven)', async () => {
			const task = arrangeUpdate({ timezone: 'Asia/Tokyo' });

			const dto = await service.update(
				AGENT_ID,
				PROJECT_ID,
				'task-1',
				{ cronExpression: '0 10 * * *' },
				telemetryContext,
			);

			expect(dto.cronExpression).toBe('0 10 * * *');
			expect(task.cronExpression).toBe('0 10 * * *');
			// An omitted timezone keeps the current one, so old clients stay safe.
			expect(task.timezone).toBe('Asia/Tokyo');
			expect(taskRepository.saveDefinitions).toHaveBeenCalled();
			expect(agentTaskScheduler.register).not.toHaveBeenCalled();
		});

		it('reports whether a task body changed', async () => {
			arrangeUpdate();

			const first = await service.updateWithChange(
				AGENT_ID,
				PROJECT_ID,
				'task-1',
				{ name: 'Renamed task' },
				telemetryContext,
			);
			const second = await service.updateWithChange(
				AGENT_ID,
				PROJECT_ID,
				'task-1',
				{ name: 'Renamed task' },
				telemetryContext,
			);

			expect(first).toMatchObject({ task: { name: 'Renamed task' }, changed: true });
			expect(second).toMatchObject({ task: { name: 'Renamed task' }, changed: false });
		});

		it('gives the draft a new version when a task changes', async () => {
			// The go live card shows task names and is re-asked when the draft version changes.
			const task = makeTask();
			const agent = makeAgent();
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(task);
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(agent);

			await service.updateWithChange(
				AGENT_ID,
				PROJECT_ID,
				'task-1',
				{ name: 'Renamed task' },
				telemetryContext,
			);

			expect(agent.versionId).not.toBe('ver-1');
		});

		it('moves the schedule to another timezone', async () => {
			const task = arrangeUpdate();

			const dto = await service.update(
				AGENT_ID,
				PROJECT_ID,
				'task-1',
				{ timezone: 'Asia/Tokyo' },
				telemetryContext,
			);

			expect(dto.timezone).toBe('Asia/Tokyo');
			expect(task.timezone).toBe('Asia/Tokyo');
			expect(taskRepository.saveDefinitions).toHaveBeenCalled();
		});

		it('resets to the instance timezone when passed null', async () => {
			const task = arrangeUpdate({ timezone: 'Asia/Tokyo' });

			const dto = await service.update(
				AGENT_ID,
				PROJECT_ID,
				'task-1',
				{ timezone: null },
				telemetryContext,
			);

			expect(dto.timezone).toBeNull();
			expect(task.timezone).toBeNull();
		});

		it('rejects an unknown timezone without writing', async () => {
			const task = arrangeUpdate({ timezone: 'Asia/Tokyo' });

			await expect(
				service.update(
					AGENT_ID,
					PROJECT_ID,
					'task-1',
					{ timezone: 'Mars/Olympus_Mons' },
					telemetryContext,
				),
			).rejects.toThrow(BadRequestError);
			expect(task.timezone).toBe('Asia/Tokyo');
			expect(taskRepository.saveDefinitions).not.toHaveBeenCalled();
		});

		it('is a no-op when no field changes (skips the agent write)', async () => {
			const task = arrangeUpdate();

			const dto = await service.update(
				AGENT_ID,
				PROJECT_ID,
				'task-1',
				{
					name: task.name,
					objective: task.objective,
					cronExpression: task.cronExpression,
				},
				telemetryContext,
			);

			expect(dto.cronExpression).toBe(task.cronExpression);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			expect(taskRepository.saveDefinitions).not.toHaveBeenCalled();
		});

		it('throws NotFoundError when updating a missing task', async () => {
			arrangeUpdate();
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(null);
			await expect(
				service.update(AGENT_ID, PROJECT_ID, 'missing', { name: 'x' }, telemetryContext),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('delete', () => {
		it('throws NotFoundError when the task is missing', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(null);
			await expect(
				service.delete(AGENT_ID, PROJECT_ID, 'missing', telemetryContext),
			).rejects.toThrow(NotFoundError);
			expect(taskRepository.deleteForAgent).not.toHaveBeenCalled();
		});

		it('removes the body and drops its config ref', async () => {
			const task = makeTask();
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(task);
			const agent = makeAgent({
				schema: {
					name: 'a',
					model: 'm',
					instructions: 'i',
					tasks: [{ type: 'task', id: 'task-1', enabled: true }],
				},
			} as Partial<Agent>);
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(agent);

			await service.delete(AGENT_ID, PROJECT_ID, 'task-1', telemetryContext);

			expect(taskRepository.deleteForAgent).toHaveBeenCalledWith(AGENT_ID, [task.id], ctx);
			expect(agent.schema?.tasks).toEqual([]);
		});

		it('does not stop a live cron job until the next publish reconcile', async () => {
			const task = makeTask();
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(task);
			(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(makeAgent());

			await service.delete(AGENT_ID, PROJECT_ID, 'task-1', telemetryContext);

			expect(agentTaskScheduler.deregisterTarget).not.toHaveBeenCalled();
		});
	});

	it('reports task body changes through lifecycle telemetry and stays silent on a no-op', async () => {
		const task = makeTask();
		(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(task);
		(agentRepository.findByIdAndProjectId as Mock).mockResolvedValue(
			makeAgent({ integrations: [] }),
		);

		await service.update(
			AGENT_ID,
			PROJECT_ID,
			'task-1',
			{ objective: 'Updated objective' },
			telemetryContext,
		);

		expect(modificationTelemetry.record).toHaveBeenCalledWith(
			expect.objectContaining({
				by: 'user',
				changedParts: ['tasks'],
			}),
		);

		vi.clearAllMocks();
		(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(task);
		await service.update(
			AGENT_ID,
			PROJECT_ID,
			'task-1',
			{ objective: task.objective },
			telemetryContext,
		);
		expect(modificationTelemetry.record).not.toHaveBeenCalled();
	});

	describe('registerEnabledForAgent', () => {
		it('replaces a one-time timer on publish and cancels it on disable', async () => {
			agentRepository.findOne.mockResolvedValue(publishedAgentWithTask());
			const runAt = '2099-01-01T00:00:00.000Z';
			taskSnapshotRepository.findEnabledByVersionId
				.mockResolvedValueOnce([makeSnapshot({ cronExpression: null, runAt: new Date(runAt) })])
				.mockResolvedValueOnce([]);
			agentTaskScheduler.hasTarget.mockReturnValue(true);
			agentTaskScheduler.getTargetIds.mockReturnValue(['task-1']);
			await service.requestReconcile(AGENT_ID);
			expect(agentTaskScheduler.deregisterTarget).toHaveBeenCalledWith(agentTaskGroup(), 'task-1');
			expect(agentTaskScheduler.registerOnce).toHaveBeenCalledWith(
				agentTaskGroup(),
				'task-1',
				new Date(runAt),
				expect.any(Function),
			);
			await service.requestReconcile(AGENT_ID);
			expect(agentTaskScheduler.deregisterTarget).toHaveBeenCalledTimes(2);
			expect(agentTaskScheduler.registerOnce).toHaveBeenCalledTimes(1);
		});

		it('registers a cron job for each enabled published task snapshot', async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([makeSnapshot()]);

			await service.registerEnabledForAgent(AGENT_ID);

			expect(agentTaskScheduler.register).toHaveBeenCalledWith(
				{
					group: agentTaskGroup(),
					targetId: 'task-1',
					expression: '0 9 * * *',
					timezone: 'UTC',
				},
				expect.any(Function),
			);
		});

		it("registers the cron in the snapshot's own timezone", async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([
				makeSnapshot({ cronExpression: '0 8 * * 5', timezone: 'Europe/London' }),
			]);

			await service.registerEnabledForAgent(AGENT_ID);

			expect(agentTaskScheduler.register).toHaveBeenCalledWith(
				{
					group: agentTaskGroup(),
					targetId: 'task-1',
					expression: '0 8 * * 5',
					timezone: 'Europe/London',
				},
				expect.any(Function),
			);
		});

		it('falls back to the instance timezone when the stored timezone is unknown', async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([
				makeSnapshot({ timezone: 'Mars/Olympus_Mons' }),
			]);

			await service.registerEnabledForAgent(AGENT_ID);

			expect(agentTaskScheduler.register).toHaveBeenCalledWith(
				expect.objectContaining({ timezone: 'UTC' }),
				expect.any(Function),
			);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('unknown timezone'),
				expect.objectContaining({ timezone: 'Mars/Olympus_Mons' }),
			);
		});

		it('does not register tasks disabled in the published config', async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(
				makePublishedAgent([{ id: 'task-1', enabled: false }]),
			);
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([]);

			await service.registerEnabledForAgent(AGENT_ID);

			expect(agentTaskScheduler.register).not.toHaveBeenCalled();
		});

		it('registers nothing when the agent is unpublished', async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(makeAgent({ activeVersionId: null }));

			await service.registerEnabledForAgent(AGENT_ID);

			expect(agentTaskScheduler.register).not.toHaveBeenCalled();
		});

		it('does not register cron jobs on a follower (leader owns the cron)', async () => {
			const follower = buildService(false);
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([makeSnapshot()]);

			await follower.registerEnabledForAgent(AGENT_ID);

			expect(agentTaskScheduler.register).not.toHaveBeenCalled();
		});

		it('deregisters tasks missing from the enabled published snapshots', async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([makeSnapshot()]);
			agentTaskScheduler.getTargetIds.mockReturnValue(['task-1', 'stale-task']);
			agentTaskScheduler.hasTarget.mockImplementation((_group, taskId) => taskId === 'stale-task');

			await service.registerEnabledForAgent(AGENT_ID);

			expect(agentTaskScheduler.deregisterTarget).toHaveBeenCalledWith(
				agentTaskGroup(),
				'stale-task',
			);
			expect(agentTaskScheduler.deregisterTarget).not.toHaveBeenCalledWith(
				agentTaskGroup(),
				'task-1',
			);
		});

		it('skips a cron tick while the same task is already running', async () => {
			let finishRun!: () => void;
			// eslint-disable-next-line require-yield
			async function* blockingStream(): AsyncGenerator<never> {
				await new Promise<void>((resolve) => {
					finishRun = resolve;
				});
			}
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([makeSnapshot()]);
			(taskSnapshotRepository.findByVersionAndTaskId as Mock).mockResolvedValue(makeSnapshot());
			taskRunLockRepository.acquire
				.mockResolvedValueOnce(makeRunLock())
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce(makeRunLock({ holderId: 'holder-2' }));
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock)
				.mockReturnValueOnce(blockingStream())
				.mockReturnValueOnce(emptyStream());

			await service.registerEnabledForAgent(AGENT_ID);
			const onTick = agentTaskScheduler.register.mock.calls[0][1] as () => void;

			onTick();
			await flushAsyncWork();
			onTick();
			await flushAsyncWork();

			expect(agentExecutionOrchestratorService.executeForTaskPublished).toHaveBeenCalledTimes(1);
			expect(logger.info).toHaveBeenCalledWith(
				'[AgentTaskService] Skipping task because previous run is still active',
				expect.objectContaining({ taskId: 'task-1', agentId: AGENT_ID }),
			);

			finishRun();
			await flushAsyncWork();
			onTick();
			await flushAsyncWork();

			expect(agentExecutionOrchestratorService.executeForTaskPublished).toHaveBeenCalledTimes(2);
			expect(taskRunLockRepository.release).toHaveBeenCalledTimes(2);
		});

		it('uses the shared lock to skip a tick after leader handoff while a previous leader run is active', async () => {
			let finishRun!: () => void;
			// eslint-disable-next-line require-yield
			async function* blockingStream(): AsyncGenerator<never> {
				await new Promise<void>((resolve) => {
					finishRun = resolve;
				});
			}
			const previousLeader = service;
			const nextLeader = buildService(true);
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([makeSnapshot()]);
			(taskSnapshotRepository.findByVersionAndTaskId as Mock).mockResolvedValue(makeSnapshot());
			taskRunLockRepository.acquire
				.mockResolvedValueOnce(makeRunLock({ holderId: 'old-leader' }))
				.mockResolvedValueOnce(null);
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValueOnce(
				blockingStream(),
			);

			await previousLeader.registerEnabledForAgent(AGENT_ID);
			const previousLeaderTick = agentTaskScheduler.register.mock.calls[0][1] as () => void;
			previousLeaderTick();
			await flushAsyncWork();

			await nextLeader.registerEnabledForAgent(AGENT_ID);
			const nextLeaderTick = agentTaskScheduler.register.mock.calls[1][1] as () => void;
			nextLeaderTick();
			await flushAsyncWork();

			expect(agentExecutionOrchestratorService.executeForTaskPublished).toHaveBeenCalledTimes(1);
			expect(logger.info).toHaveBeenCalledWith(
				'[AgentTaskService] Skipping task because previous run is still active',
				expect.objectContaining({ taskId: 'task-1', agentId: AGENT_ID }),
			);

			finishRun();
			await flushAsyncWork();
		});
	});

	describe('requestReconcile', () => {
		it('broadcasts a task reconcile in multi-main mode', async () => {
			setMultiMain(true);
			(agentRepository.findOne as Mock).mockResolvedValue(makeAgent({ activeVersionId: null }));

			await service.requestReconcile(AGENT_ID);

			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'agent-tasks-changed',
				payload: { agentId: AGENT_ID },
			});
		});

		it('does not broadcast in single-main mode', async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(makeAgent({ activeVersionId: null }));

			await service.requestReconcile(AGENT_ID);

			expect(publisher.publishCommand).not.toHaveBeenCalled();
		});

		it('routes to the durable registrar when durable scheduling is on, skipping crons and pubsub', async () => {
			setMultiMain(true);
			durableJobRegistrar.isEnabled.mockReturnValue(true);

			await service.requestReconcile(AGENT_ID);

			expect(durableJobRegistrar.reconcile).toHaveBeenCalledWith(AGENT_ID);
			expect(agentTaskScheduler.register).not.toHaveBeenCalled();
			expect(publisher.publishCommand).not.toHaveBeenCalled();
			expect(agentRepository.findOne).not.toHaveBeenCalled();
		});
	});

	describe('handleTasksChanged', () => {
		it('reconciles the agent so the leader registers its enabled tasks', async () => {
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findEnabledByVersionId as Mock).mockResolvedValue([makeSnapshot()]);

			await service.handleTasksChanged({ agentId: AGENT_ID });

			expect(agentTaskScheduler.register).toHaveBeenCalledWith(
				{
					group: agentTaskGroup(),
					targetId: 'task-1',
					expression: '0 9 * * *',
					timezone: 'UTC',
				},
				expect.any(Function),
			);
		});

		it.each([
			['leader', true],
			['follower', false],
		])(
			'reconciles durable jobs without registering crons on a %s when durable scheduling is on',
			async (_role, isLeader) => {
				const peer = buildService(isLeader);
				durableJobRegistrar.isEnabled.mockReturnValue(true);

				await peer.handleTasksChanged({ agentId: AGENT_ID });

				expect(durableJobRegistrar.reconcile).toHaveBeenCalledWith(AGENT_ID);
				expect(agentTaskScheduler.register).not.toHaveBeenCalled();
				expect(agentRepository.findOne).not.toHaveBeenCalled();
			},
		);
	});

	describe('deregisterAgentTasks', () => {
		it("stops only the matching agent's jobs", async () => {
			agentTaskScheduler.getTargetIds
				.mockReturnValueOnce([])
				.mockReturnValueOnce([])
				.mockReturnValueOnce(['a-task']);
			agentTaskScheduler.deregisterGroup.mockReturnValue(true);
			(agentRepository.findOne as Mock)
				.mockResolvedValueOnce(
					makePublishedAgent([{ id: 'a-task', enabled: true }], { id: 'agent-a' }),
				)
				.mockResolvedValueOnce(
					makePublishedAgent([{ id: 'b-task', enabled: true }], { id: 'agent-b' }),
				);
			(taskSnapshotRepository.findEnabledByVersionId as Mock)
				.mockResolvedValueOnce([makeSnapshot({ taskId: 'a-task' })])
				.mockResolvedValueOnce([makeSnapshot({ taskId: 'b-task' })]);

			await service.registerEnabledForAgent('agent-a');
			await service.registerEnabledForAgent('agent-b');

			service.deregisterAgentTasks('agent-a');

			expect(agentTaskScheduler.deregisterGroup).toHaveBeenCalledWith(agentTaskGroup('agent-a'));
			expect(agentTaskScheduler.deregisterGroup).not.toHaveBeenCalledWith(
				agentTaskGroup('agent-b'),
			);
		});
	});

	describe('startScheduledRun', () => {
		/** The fire-time reads: a published agent whose `task-1` snapshot is enabled. */
		const arrangePublishedTask = (snapshot = makeSnapshot()) => {
			(agentRepository.findOne as Mock).mockResolvedValue(publishedAgentWithTask());
			(taskSnapshotRepository.findByVersionAndTaskId as Mock).mockResolvedValue(snapshot);
		};

		it('rejects stale occurrences and starts only the winning one-time claim', async () => {
			const runAt = new Date(Date.now() - 1000).toISOString();
			arrangePublishedTask(makeSnapshot({ runAt: new Date(runAt), cronExpression: null }));
			taskRepository.claimOneTime.mockResolvedValueOnce(true).mockResolvedValue(false);
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
				emptyStream(),
			);
			await service.startScheduledRun(AGENT_ID, 'task-1');
			await service.startScheduledRun(AGENT_ID, 'task-1', '2001-01-01T12:00:00.000Z');
			expect(agentExecutionOrchestratorService.executeForTaskPublished).not.toHaveBeenCalled();
			await service.startScheduledRun(AGENT_ID, 'task-1', runAt);
			await service.startScheduledRun(AGENT_ID, 'task-1', runAt);
			expect(
				agentExecutionOrchestratorService.executeForTaskPublished,
			).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					memory: expect.objectContaining({ threadId: expect.stringMatching(/^task-task-1-/) }),
				}),
			);
		});

		it('skips disabled ticks and runs the next enabled tick with the published objective', async () => {
			arrangePublishedTask();
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
				emptyStream(),
			);
			settingsService.getEnabled.mockResolvedValue(false);

			await expect(service.startScheduledRun(AGENT_ID, 'task-1')).resolves.toBe('skipped-disabled');
			expect(taskRunLockRepository.acquire).not.toHaveBeenCalled();
			expect(agentExecutionOrchestratorService.executeForTaskPublished).not.toHaveBeenCalled();
			expect(agentTaskScheduler.deregisterTarget).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();

			settingsService.getEnabled.mockResolvedValue(true);

			await expect(service.startScheduledRun(AGENT_ID, 'task-1')).resolves.toBe('started');
			await flushAsyncWork();

			expect(agentExecutionOrchestratorService.executeForTaskPublished).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId: AGENT_ID,
					projectId: 'project-1',
					taskId: 'task-1',
					taskVersionId: 'ver-1',
					message: expect.stringContaining('Summarize messages'),
					memory: expect.objectContaining({ resourceId: 'task:task-1' }),
				}),
			);
			expect(taskRepository.update).not.toHaveBeenCalled();
		});

		it('uses the published snapshot body, not the live draft row', async () => {
			arrangePublishedTask(makeSnapshot({ objective: 'Published objective' }));
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
				emptyStream(),
			);

			await service.startScheduledRun(AGENT_ID, 'task-1');
			await flushAsyncWork();

			expect(agentExecutionOrchestratorService.executeForTaskPublished).toHaveBeenCalledWith(
				expect.objectContaining({ message: expect.stringContaining('Published objective') }),
			);
			// The scheduled path never reads the live draft body.
			expect(taskRepository.findOne).not.toHaveBeenCalled();
		});

		it('names the schedule timezone without moving the timestamp off the instance zone', async () => {
			arrangePublishedTask(makeSnapshot({ timezone: 'Asia/Tokyo' }));
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
				emptyStream(),
			);

			await service.startScheduledRun(AGENT_ID, 'task-1');
			await flushAsyncWork();

			// The timestamp has to agree with the `get_environment` tool, which reports
			// the instance zone, so the schedule's zone is named instead of substituted.
			const { message } = (agentExecutionOrchestratorService.executeForTaskPublished as Mock).mock
				.calls[0][0] as { message: string };
			expect(message).toContain('(timezone: UTC)');
			expect(message).toContain('This task is scheduled in Asia/Tokyo.');
		});

		it.each([
			['the agent is gone', () => (agentRepository.findOne as Mock).mockResolvedValue(null)],
			[
				'the agent is unpublished',
				() =>
					(agentRepository.findOne as Mock).mockResolvedValue(makeAgent({ activeVersionId: null })),
			],
			[
				'the published task snapshot is not enabled',
				() => arrangePublishedTask(makeSnapshot({ enabled: false })),
			],
		])("returns 'stale' without taking the lock when %s", async (_, arrange) => {
			arrange();
			agentTaskScheduler.hasTarget.mockReturnValue(true);

			await expect(service.startScheduledRun(AGENT_ID, 'task-1')).resolves.toBe('stale');

			expect(taskRunLockRepository.acquire).not.toHaveBeenCalled();
			expect(agentExecutionOrchestratorService.executeForTaskPublished).not.toHaveBeenCalled();
			// The in-memory cron of a stale task goes with it.
			expect(agentTaskScheduler.deregisterTarget).toHaveBeenCalledWith(agentTaskGroup(), 'task-1');
		});

		it('logs when execution throws', async () => {
			arrangePublishedTask();
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
				throwingStream(),
			);

			await service.startScheduledRun(AGENT_ID, 'task-1');
			await flushAsyncWork();

			expect(taskRepository.update).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(
				'[AgentTaskService] Task run failed',
				expect.objectContaining({ taskId: 'task-1' }),
			);
		});

		it('allows a later scheduled run after a failed execution completes', async () => {
			arrangePublishedTask();
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock)
				.mockReturnValueOnce(throwingStream())
				.mockReturnValueOnce(emptyStream());

			await service.startScheduledRun(AGENT_ID, 'task-1');
			await flushAsyncWork();
			await service.startScheduledRun(AGENT_ID, 'task-1');
			await flushAsyncWork();

			expect(agentExecutionOrchestratorService.executeForTaskPublished).toHaveBeenCalledTimes(2);
			expect(taskRunLockRepository.release).toHaveBeenCalledTimes(2);
		});

		it('renews the task run lock while a scheduled run is active', async () => {
			vi.useFakeTimers();
			try {
				let finishRun!: () => void;
				// eslint-disable-next-line require-yield
				async function* blockingStream(): AsyncGenerator<never> {
					await new Promise<void>((resolve) => {
						finishRun = resolve;
					});
				}
				arrangePublishedTask();
				(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
					blockingStream(),
				);

				await service.startScheduledRun(AGENT_ID, 'task-1');
				await vi.advanceTimersByTimeAsync(60_000);

				expect(taskRunLockRepository.renew).toHaveBeenCalledWith(
					expect.objectContaining({ agentId: AGENT_ID, taskId: 'task-1' }),
					expect.any(Number),
				);

				finishRun();
			} finally {
				vi.useRealTimers();
			}
		});

		it('propagates a lock-acquisition error without starting a run', async () => {
			arrangePublishedTask();
			taskRunLockRepository.acquire.mockRejectedValue(new Error('db down'));

			await expect(service.startScheduledRun(AGENT_ID, 'task-1')).rejects.toThrow('db down');

			expect(agentExecutionOrchestratorService.executeForTaskPublished).not.toHaveBeenCalled();
			expect(taskRunLockRepository.release).not.toHaveBeenCalled();
		});

		it("returns 'skipped-active' without running when the lock is held", async () => {
			arrangePublishedTask();
			taskRunLockRepository.acquire.mockResolvedValue(null);

			await expect(service.startScheduledRun(AGENT_ID, 'task-1')).resolves.toBe('skipped-active');

			expect(agentExecutionOrchestratorService.executeForTaskPublished).not.toHaveBeenCalled();
			expect(taskRunLockRepository.release).not.toHaveBeenCalled();
		});

		it("returns 'started' before the run resolves, then releases the lock after it", async () => {
			let finishRun!: () => void;
			// eslint-disable-next-line require-yield
			async function* blockingStream(): AsyncGenerator<never> {
				await new Promise<void>((resolve) => {
					finishRun = resolve;
				});
			}
			arrangePublishedTask();
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
				blockingStream(),
			);

			await expect(service.startScheduledRun(AGENT_ID, 'task-1')).resolves.toBe('started');
			await flushAsyncWork();
			expect(taskRunLockRepository.release).not.toHaveBeenCalled();

			finishRun();
			await flushAsyncWork();
			expect(taskRunLockRepository.release).toHaveBeenCalledTimes(1);
		});

		it('releases the lock when the run fails', async () => {
			arrangePublishedTask();
			(agentExecutionOrchestratorService.executeForTaskPublished as Mock).mockReturnValue(
				throwingStream(),
			);

			await expect(service.startScheduledRun(AGENT_ID, 'task-1')).resolves.toBe('started');
			await flushAsyncWork();

			expect(taskRunLockRepository.release).toHaveBeenCalledTimes(1);
		});
	});

	describe('reconnectAll', () => {
		it('rebuilds no crons on leader takeover when durable scheduling is on', async () => {
			durableJobRegistrar.isEnabled.mockReturnValue(true);

			await service.reconnectAll();

			expect(agentRepository.find).not.toHaveBeenCalled();
			expect(agentTaskScheduler.register).not.toHaveBeenCalled();
		});
	});

	describe('stopAll', () => {
		it('stops local cron jobs without touching distributed run locks', async () => {
			service.stopAll();

			expect(agentTaskScheduler.deregisterGroups).toHaveBeenCalledWith('agent-task');
			expect(taskRunLockRepository.release).not.toHaveBeenCalled();
		});
	});

	describe('runNow', () => {
		const requestingUser = mock<User>({ id: 'user-9' });

		it('runs the task immediately as the requesting user even when unpublished', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(makeTask());
			(agentRepository.findOne as Mock).mockResolvedValue(makeAgent({ activeVersionId: null }));
			(agentExecutionOrchestratorService.executeForTaskNow as Mock).mockReturnValue(emptyStream());

			await service.runNow(AGENT_ID, 'task-1', requestingUser);

			expect(agentExecutionOrchestratorService.executeForTaskNow).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId: AGENT_ID,
					projectId: 'project-1',
					user: requestingUser,
					taskId: 'task-1',
					message: expect.stringContaining('Summarize messages'),
					memory: expect.objectContaining({ resourceId: 'task:task-1' }),
				}),
			);
		});

		it('rejects an archived agent before the run starts', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(makeTask());
			(agentRepository.findOne as Mock).mockResolvedValue(makeAgent({ isArchived: true }));

			await expect(service.runNow(AGENT_ID, 'task-1', requestingUser)).rejects.toThrow(
				'Agent is archived. Restore the agent before running it.',
			);
			expect(agentExecutionOrchestratorService.executeForTaskNow).not.toHaveBeenCalled();
		});

		it('throws NotFoundError when the task does not exist', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(null);

			await expect(service.runNow(AGENT_ID, 'missing', requestingUser)).rejects.toThrow(
				NotFoundError,
			);
			expect(agentExecutionOrchestratorService.executeForTaskNow).not.toHaveBeenCalled();
		});

		it('does not write the task row after a manual run', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(makeTask());
			(agentRepository.findOne as Mock).mockResolvedValue(makeAgent());
			(agentExecutionOrchestratorService.executeForTaskNow as Mock).mockReturnValue(emptyStream());

			await service.runNow(AGENT_ID, 'task-1', requestingUser);
			await new Promise((resolve) => setImmediate(resolve));

			expect(taskRepository.update).not.toHaveBeenCalled();
		});
	});

	describe('buildTaskTestMessage', () => {
		it('formats the given objective like a scheduled run, with the task timezone', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(
				makeTask({ timezone: 'Europe/London' }),
			);

			const message = await service.buildTaskTestMessage(AGENT_ID, 'task-1', 'Summarize');

			expect(taskRepository.findByIdAndAgentId).toHaveBeenCalledWith('task-1', AGENT_ID);
			expect(message).toMatch(
				/^Summarize\n\nCurrent date and time: .+ \(timezone: UTC\)\nThis task is scheduled in Europe\/London\.$/,
			);
		});

		it('names no schedule timezone for a task that follows the instance timezone', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(makeTask({ timezone: null }));

			const message = await service.buildTaskTestMessage(AGENT_ID, 'task-1', 'Summarize');

			expect(message).not.toContain('This task is scheduled in');
		});

		it('throws NotFoundError for a task that is not on the agent', async () => {
			(taskRepository.findByIdAndAgentId as Mock).mockResolvedValue(null);

			await expect(service.buildTaskTestMessage(AGENT_ID, 'other', 'Objective')).rejects.toThrow(
				NotFoundError,
			);
		});
	});
});
