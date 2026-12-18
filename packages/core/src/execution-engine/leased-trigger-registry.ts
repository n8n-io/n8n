import { Logger } from '@n8n/backend-common';
import { CronLoggingConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type {
	IWorkflowExecuteAdditionalData,
	Workflow,
	WorkflowActivateMode,
	WorkflowExecuteMode,
} from 'n8n-workflow';

import { ErrorReporter } from '@/errors/error-reporter';
import { InstanceSettings } from '@/instance-settings';

import { ActiveWorkflowTriggers } from './active-workflow-triggers';
import type { IGetExecutePollFunctions, IGetExecuteTriggerFunctions } from './interfaces';
import { PollTriggerExecutor } from './poll-trigger-executor';
import { ScheduledTaskManager } from './scheduled-task-manager';
import { TriggersAndPollers } from './triggers-and-pollers';

const refuseInMemoryCrons =
	(getTriggerFunctions: IGetExecuteTriggerFunctions): IGetExecuteTriggerFunctions =>
	(workflow, node, additionalData, mode, activation) => {
		const triggerFunctions = getTriggerFunctions(workflow, node, additionalData, mode, activation);
		triggerFunctions.helpers.registerCron = () => {
			throw new UserError(
				`Node type "${node.type}" registers an in-memory cron, so it cannot run under a lease`,
			);
		};
		return triggerFunctions;
	};

const refusePollFunctions: IGetExecutePollFunctions = (_workflow, node) => {
	throw new UserError(`Poll node type "${node.type}" cannot run under a lease`);
};

/** Holds the triggers armed under a lease, apart from the ones the leader arms. */
@Service()
export class LeasedTriggerRegistry extends ActiveWorkflowTriggers {
	constructor(
		logger: Logger,
		instanceSettings: InstanceSettings,
		cronLoggingConfig: CronLoggingConfig,
		triggersAndPollers: TriggersAndPollers,
		errorReporter: ErrorReporter,
		pollTriggerExecutor: PollTriggerExecutor,
	) {
		// Private and always empty, so leader crons in the shared scheduler never count as leased state.
		super(
			logger,
			new ScheduledTaskManager(instanceSettings, logger, cronLoggingConfig),
			triggersAndPollers,
			errorReporter,
			pollTriggerExecutor,
		);
	}

	override async addTriggers(
		workflowId: string,
		workflow: Workflow,
		nodeIds: string[],
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		activation: WorkflowActivateMode,
		getTriggerFunctions: IGetExecuteTriggerFunctions,
		_getPollFunctions: IGetExecutePollFunctions,
	): Promise<void> {
		await super.addTriggers(
			workflowId,
			workflow,
			nodeIds,
			additionalData,
			mode,
			activation,
			refuseInMemoryCrons(getTriggerFunctions),
			refusePollFunctions,
		);
	}
}
