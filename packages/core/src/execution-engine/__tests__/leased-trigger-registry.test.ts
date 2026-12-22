import { Logger } from '@n8n/backend-common';
import { CronLoggingConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type {
	CronExpression,
	INode,
	ITriggerFunctions,
	ITriggerResponse,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ErrorReporter } from '@/errors/error-reporter';
import { InstanceSettings } from '@/instance-settings';

import { ActiveWorkflowTriggers } from '../active-workflow-triggers';
import type { IGetExecuteTriggerFunctions } from '../interfaces';
import { LeasedTriggerRegistry } from '../leased-trigger-registry';
import { getSchedulingFunctions } from '../node-execution-context/utils/scheduling-helper-functions';
import { PollTriggerExecutor } from '../poll-trigger-executor';
import { ScheduledTaskManager } from '../scheduled-task-manager';
import { TriggersAndPollers } from '../triggers-and-pollers';

const WORKFLOW_ID = 'workflow-1';
const LEASED_NODE_ID = 'leased-node';
const LEADER_NODE_ID = 'leader-node';
const HOURLY = '0 * * * *' as CronExpression;
const LEADER_SCHEDULE_GROUP = { type: 'workflow', id: WORKFLOW_ID };

describe('LeasedTriggerRegistry', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const triggersAndPollers = mock<TriggersAndPollers>();
	const leasedNode = mock<INode>({ id: LEASED_NODE_ID });
	const workflow = mock<Workflow>({ id: WORKFLOW_ID, timezone: 'GMT' });
	const additionalData = mock<IWorkflowExecuteAdditionalData>();

	const triggerFunctionsWithRealScheduling: IGetExecuteTriggerFunctions = (wf, node) =>
		({ helpers: { ...getSchedulingFunctions(wf.id, wf.timezone, node.id) } }) as ITriggerFunctions;

	let scheduledTaskManager: ScheduledTaskManager;
	let leased: LeasedTriggerRegistry;
	let leader: ActiveWorkflowTriggers;

	const armLeasedNode = async (): Promise<void> =>
		await leased.addTriggers(
			WORKFLOW_ID,
			workflow,
			[LEASED_NODE_ID],
			additionalData,
			'trigger',
			'init',
			triggerFunctionsWithRealScheduling,
			vi.fn(),
		);

	const registerLeaderCron = (): void => {
		scheduledTaskManager.register(
			{
				group: LEADER_SCHEDULE_GROUP,
				targetId: LEADER_NODE_ID,
				timezone: 'GMT',
				expression: HOURLY,
			},
			vi.fn(),
		);
	};

	beforeEach(() => {
		vi.useFakeTimers();
		Container.reset();
		triggersAndPollers.runTriggerFunction.mockReset();
		const instanceSettings = mock<InstanceSettings>({ isLeader: true });
		const cronLoggingConfig = mock<CronLoggingConfig>({ activeInterval: 0 });
		scheduledTaskManager = new ScheduledTaskManager(instanceSettings, logger, cronLoggingConfig);
		Container.set(Logger, logger);
		Container.set(InstanceSettings, instanceSettings);
		Container.set(CronLoggingConfig, cronLoggingConfig);
		Container.set(ScheduledTaskManager, scheduledTaskManager);
		Container.set(TriggersAndPollers, triggersAndPollers);
		Container.set(ErrorReporter, mock<ErrorReporter>());
		Container.set(PollTriggerExecutor, mock<PollTriggerExecutor>());
		leased = Container.get(LeasedTriggerRegistry);
		leader = Container.get(ActiveWorkflowTriggers);
		workflow.getTriggerNodes.mockReturnValue([leasedNode]);
		workflow.getPollNodes.mockReturnValue([]);
	});

	afterEach(() => {
		scheduledTaskManager.deregisterGroups('workflow');
		vi.useRealTimers();
	});

	it('keeps an armed node out of the leader registry', async () => {
		triggersAndPollers.runTriggerFunction.mockResolvedValue(mock<ITriggerResponse>());

		await armLeasedNode();

		expect(leased.isActive(WORKFLOW_ID)).toBe(true);
		expect(leader.isActive(WORKFLOW_ID)).toBe(false);
	});

	it('closes only the leased node when the leader has a cron in the same workflow', async () => {
		const closeFunction = vi.fn();
		triggersAndPollers.runTriggerFunction.mockResolvedValue({ closeFunction });
		registerLeaderCron();
		await armLeasedNode();

		await leased.removeTriggers(WORKFLOW_ID, new Set([LEASED_NODE_ID]));

		expect(closeFunction).toHaveBeenCalledTimes(1);
		expect(leased.isActive(WORKFLOW_ID)).toBe(false);
	});

	it('refuses a node that registers an in-memory cron', async () => {
		triggersAndPollers.runTriggerFunction.mockImplementation(
			async (wf, node, getTriggerFunctions, data, mode, activation) => {
				const triggerFunctions = getTriggerFunctions(wf, node, data, mode, activation);
				triggerFunctions.helpers.registerCron({ expression: HOURLY }, vi.fn());
				return undefined;
			},
		);

		await expect(armLeasedNode()).rejects.toThrow(/cannot run under a lease/);
	});

	it('refuses a node that registers an in-memory cron when armed through addAllTriggers', async () => {
		triggersAndPollers.runTriggerFunction.mockImplementation(
			async (wf, node, getTriggerFunctions, data, mode, activation) => {
				const triggerFunctions = getTriggerFunctions(wf, node, data, mode, activation);
				triggerFunctions.helpers.registerCron({ expression: HOURLY }, vi.fn());
				return undefined;
			},
		);

		await expect(
			leased.addAllTriggers(
				WORKFLOW_ID,
				workflow,
				additionalData,
				'trigger',
				'init',
				triggerFunctionsWithRealScheduling,
				vi.fn(),
			),
		).rejects.toThrow(/cannot run under a lease/);
	});

	it('refuses a poll node', async () => {
		workflow.getTriggerNodes.mockReturnValue([]);
		workflow.getPollNodes.mockReturnValue([leasedNode]);

		await expect(armLeasedNode()).rejects.toThrow(/cannot run under a lease/);
	});
});
