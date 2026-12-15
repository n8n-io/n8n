import { createTeamProject, mockInstance, testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings, ScheduledTaskManager } from 'n8n-core';
import { randomUUID } from 'node:crypto';

import { createAgent } from '@test-integration/db/agents';
import { createOwner } from '@test-integration/db/users';

import { AgentExecutionOrchestratorService } from '@/modules/agents/agent-execution-orchestrator.service';
import { AgentPublishService } from '@/modules/agents/agent-publish.service';
import { AgentRuntimeCacheService } from '@/modules/agents/agent-runtime-cache.service';
import { AgentSaveCompletionService } from '@/modules/agents/agent-save-completion.service';
import { AgentTaskService } from '@/modules/agents/agent-task.service';
import { AgentValidationService } from '@/modules/agents/agent-validation.service';
import { AgentsSettingsService } from '@/modules/agents/agents-settings.service';
import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { Telemetry } from '@/telemetry';

describe('published one-time agent tasks', () => {
	const execution = mockInstance(AgentExecutionOrchestratorService);
	let tasks: AgentTaskService;
	let owner: User;
	let projectId: string;
	let agentId: string;
	const targets = () =>
		Container.get(ScheduledTaskManager).getTargetIds({ type: 'agent-task', id: agentId });
	const publish = async () => {
		const agent = await Container.get(AgentRepository).findOneByOrFail({ id: agentId });
		await Container.get(AgentPublishService).publishAgent(
			agentId,
			projectId,
			owner,
			{ by: 'user', trigger: 'explicit' },
			agent.versionId ?? undefined,
		);
	};

	beforeAll(async () => {
		mockInstance(Telemetry);
		mockInstance(AgentRuntimeCacheService);
		mockInstance(AgentSaveCompletionService);
		mockInstance(AgentsSettingsService).getEnabled.mockResolvedValue(true);
		mockInstance(AgentValidationService).validateAgentHistoryConfiguration.mockResolvedValue({
			status: 'valid',
			issues: [],
		});
		await testModules.loadModules(['skills', 'agents']);
		await testDb.init();
		registerSkillUsage();
		Container.get(GlobalConfig).scheduler.enabledForAgentTasks = false;
		owner = await createOwner();
		projectId = (await createTeamProject()).id;
		tasks = Container.get(AgentTaskService);
	});

	beforeEach(async () => {
		vi.spyOn(Container.get(InstanceSettings), 'isLeader', 'get').mockReturnValue(true);
		execution.executeForTaskPublished.mockImplementation(async function* () {});
		execution.executeForTaskNow.mockImplementation(async function* () {});
		agentId = (
			await createAgent({
				projectId,
				versionId: randomUUID(),
				schema: { name: 'Report', model: '', instructions: 'Help' },
				integrations: [],
				tools: {},
			})
		).id;
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		vi.setSystemTime('2026-12-25T12:59:58.000Z');
	});

	afterEach(() => {
		tasks.stopAll();
		vi.useRealTimers();
		vi.clearAllMocks();
	});
	afterAll(async () => await testDb.terminate());

	const create = async () =>
		await tasks.create(
			agentId,
			projectId,
			{
				name: 'Report',
				objective: 'Summarize',
				runAt: '2026-12-25T14:00:00+01:00',
				timezone: 'Europe/Berlin',
				enabled: true,
			},
			{ user: owner, modifiedBy: 'user' },
		);

	it('rehydrates a published timer and records one scheduled dispatch independently of manual runs', async () => {
		const { id } = await create();
		expect(targets()).toEqual([]);
		await publish();
		expect(targets()).toEqual([id]);
		tasks.stopAll();
		await tasks.reconnectAll();
		await tasks.runNow(agentId, id, owner);
		await vi.advanceTimersByTimeAsync(1999);
		expect(execution.executeForTaskPublished).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await vi.waitFor(() => expect(execution.executeForTaskPublished).toHaveBeenCalledTimes(1));
		await tasks.update(
			agentId,
			projectId,
			id,
			{ name: 'Done' },
			{ user: owner, modifiedBy: 'user' },
		);
		await publish();
		await tasks.reconnectAll();
		expect(targets()).toEqual([]);
		await tasks.runNow(agentId, id, owner);
		expect(execution.executeForTaskNow).toHaveBeenCalledTimes(2);
		expect(await tasks.list(agentId)).toMatchObject([
			{
				id,
				cronExpression: null,
				runAt: '2026-12-25T13:00:00.000Z',
				lastRunAt: expect.any(String),
			},
		]);
	});

	it('cancels on disable, schedules on re-enable, and skips a missed time after unpublish', async () => {
		const { id } = await create();
		await publish();
		const agents = Container.get(AgentRepository);
		for (const enabled of [false, true]) {
			const agent = await agents.findOneByOrFail({ id: agentId });
			agent.schema!.tasks = [{ type: 'task', id, enabled }];
			await agents.save(agent);
			// Capture a new version with the changed task reference.
			await tasks.update(
				agentId,
				projectId,
				id,
				{ name: enabled ? 'Enabled' : 'Disabled' },
				{ user: owner, modifiedBy: 'user' },
			);
			await publish();
			expect(targets()).toEqual(enabled ? [id] : []);
		}
		await Container.get(AgentPublishService).unpublishAgent(agentId, projectId, owner, 'user');
		expect(targets()).toEqual([]);
		await vi.advanceTimersByTimeAsync(3000);
		await publish();
		await tasks.reconnectAll();
		expect(targets()).toEqual([]);
		expect(await tasks.list(agentId)).toMatchObject([{ id, lastRunAt: null }]);
		expect(execution.executeForTaskPublished).not.toHaveBeenCalled();
	});

	it('switches to cron and back and cancels a published timer on deletion', async () => {
		const { id } = await create();
		const context = { user: owner, modifiedBy: 'user' as const };
		await publish();
		await tasks.update(agentId, projectId, id, { cronExpression: '0 9 * * *' }, context);
		expect(await tasks.list(agentId)).toMatchObject([
			{ id, runAt: null, cronExpression: '0 9 * * *' },
		]);
		await tasks.update(agentId, projectId, id, { runAt: '2026-12-25T15:00:00Z' }, context);
		await publish();
		await vi.advanceTimersByTimeAsync(3000);
		expect(targets()).toEqual([id]);
		await tasks.delete(agentId, projectId, id, context);
		expect(targets()).toEqual([]);
		expect(execution.executeForTaskPublished).not.toHaveBeenCalled();
	});
});
