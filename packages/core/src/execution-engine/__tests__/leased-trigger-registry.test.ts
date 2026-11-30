import type { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type {
	INode,
	ITriggerResponse,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ErrorReporter } from '@/errors/error-reporter';

import { ActiveWorkflowTriggers } from '../active-workflow-triggers';
import type { IGetExecuteTriggerFunctions } from '../interfaces';
import { LeasedTriggerRegistry } from '../leased-trigger-registry';
import { PollTriggerExecutor } from '../poll-trigger-executor';
import { ScheduledTaskManager } from '../scheduled-task-manager';
import { TriggersAndPollers } from '../triggers-and-pollers';

describe('LeasedTriggerRegistry', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const triggersAndPollers = mock<TriggersAndPollers>();
	const scheduledTaskManager = mock<ScheduledTaskManager>();

	beforeEach(() => {
		Container.reset();
		scheduledTaskManager.getGroupIds.mockReturnValue([]);
		Container.set(ScheduledTaskManager, scheduledTaskManager);
		Container.set(TriggersAndPollers, triggersAndPollers);
		Container.set(ErrorReporter, mock<ErrorReporter>());
		Container.set(PollTriggerExecutor, mock<PollTriggerExecutor>());
		Container.set(
			ActiveWorkflowTriggers,
			new ActiveWorkflowTriggers(
				logger,
				scheduledTaskManager,
				triggersAndPollers,
				mock<ErrorReporter>(),
				mock<PollTriggerExecutor>(),
			),
		);
	});

	it('is an ActiveWorkflowTriggers', () => {
		expect(Container.get(LeasedTriggerRegistry)).toBeInstanceOf(ActiveWorkflowTriggers);
	});

	it('resolves to its own singleton instance', () => {
		expect(Container.get(LeasedTriggerRegistry)).toBe(Container.get(LeasedTriggerRegistry));
	});

	it('is distinct from the ActiveWorkflowTriggers singleton', () => {
		expect(Container.get(LeasedTriggerRegistry)).not.toBe(Container.get(ActiveWorkflowTriggers));
	});

	it('does not expose its entries through the parent singleton', async () => {
		const leased = Container.get(LeasedTriggerRegistry);
		const parent = Container.get(ActiveWorkflowTriggers);
		const workflow = mock<Workflow>({ id: 'leased-workflow' });
		const node = mock<INode>({ id: 'leased-node' });
		workflow.getTriggerNodes.mockReturnValue([node]);
		workflow.getPollNodes.mockReturnValue([]);
		triggersAndPollers.runTriggerFunction.mockResolvedValue(mock<ITriggerResponse>());

		await leased.addAllTriggers(
			'leased-workflow',
			workflow,
			mock<IWorkflowExecuteAdditionalData>(),
			'trigger',
			'init',
			vi.fn() as IGetExecuteTriggerFunctions,
			vi.fn(),
		);

		expect(leased.isActive('leased-workflow')).toBe(true);
		expect(leased.getNonWebhookTriggerWorkflowIds()).toContain('leased-workflow');
		expect(parent.isActive('leased-workflow')).toBe(false);
		expect(parent.getNonWebhookTriggerWorkflowIds()).not.toContain('leased-workflow');
	});
});
