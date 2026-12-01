import { EventService } from '@n8n/backend-services';
import { WorkflowRepository } from '@n8n/db';
import { Command } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { IWorkflowBase, IWorkflowExecutionDataProcess } from 'n8n-workflow';
import { ExecutionBaseError } from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import { z } from 'zod';

import { ActiveExecutions } from '@/active-executions';
import { isPolicyCheckFailure } from '@/modules/policy-infrastructure/policy-check-failed.error';
import { isPolicyRefusal } from '@/policy/policy-violation.error';
import { OwnershipService } from '@/services/ownership.service';
import { findCliWorkflowStart, isWorkflowIdValid } from '@/utils';
import { WorkflowRunner } from '@/workflow-runner';
import { getWorkflowProjectDetailsSafe } from '@/workflows/utils';

import { BaseCommand } from './base-command';

const flagsSchema = z.object({
	id: z.string().describe('id of the workflow to execute').optional(),
	rawOutput: z.boolean().describe('Outputs only JSON data, with no other text').optional(),
	/**@deprecated */
	// oxlint-disable-next-line typescript/no-deprecated -- Parse the removed flag so the command can explain how to replace it.
	file: z.string().describe('DEPRECATED: Please use --id instead').optional(),
});

@Command({
	name: 'execute',
	description: 'Executes a given workflow',
	examples: ['--id=5'],
	flagsSchema,
})
export class Execute extends BaseCommand<z.infer<typeof flagsSchema>> {
	override needsCommunityPackages = true;

	override needsExpressionEngine = true;

	override needsCodeExecution = true;

	async init() {
		await super.init();

		// After `super.init()`, so the run keeps the Redis lock of a queue-mode instance.
		// Before the policy modules, so no queue-mode connection opens that the run never uses.
		if (this.globalConfig.executions.mode === 'queue') {
			this.logger.warn(
				'CLI command `execute` does not support queue mode. Falling back to regular mode.',
			);
			this.globalConfig.executions.mode = 'regular';
		}

		await this.initLicense();
		await this.initPolicyEnforcement();
		await this.initExecutionLimits();
		await this.initExecutionLedger();
		await this.initCommunityPackages();
		await this.initBinaryDataService();
		await this.initDataDeduplicationService();
		await this.initExternalHooks();
	}

	async run() {
		const { flags } = this;

		if (!flags.id) {
			this.logger.info('"--id" has to be set!');
			return;
		}

		// oxlint-disable-next-line typescript/no-deprecated
		if (flags.file) {
			throw new UserError(
				'The --file flag is no longer supported. Please first import the workflow and then execute it using the --id flag.',
				{ level: 'warning' },
			);
		}

		let workflowId: string | undefined;
		let workflowData: IWorkflowBase | null = null;

		if (flags.id) {
			// Id of workflow is given
			workflowId = flags.id;
			workflowData = await Container.get(WorkflowRepository).findOneBy({ id: workflowId });
			if (workflowData === null) {
				this.logger.info(`The workflow with the id "${workflowId}" does not exist.`);
				process.exit(1);
			}
		}

		if (!workflowData) {
			throw new UnexpectedError('Failed to retrieve workflow data for requested workflow');
		}

		if (!isWorkflowIdValid(workflowId)) {
			workflowId = undefined;
		}

		const startingNode = findCliWorkflowStart(workflowData.nodes);

		const user = await Container.get(OwnershipService).getInstanceOwner();
		const { projectId, projectName } = await getWorkflowProjectDetailsSafe(
			Container.get(OwnershipService),
			workflowData.id,
		);
		const runData: IWorkflowExecutionDataProcess = {
			executionMode: 'cli',
			triggerToStartFrom: { name: startingNode.name },
			workflowData,
			userId: user.id,
		};

		const workflowRunner = Container.get(WorkflowRunner);

		const executionId = await workflowRunner.run(runData);

		Container.get(EventService).emit('workflow-executed', {
			user: { id: user.id },
			workflowId: workflowData.id,
			workflowName: workflowData.name,
			executionId,
			projectId,
			projectName,
			source: 'cli',
		});

		const activeExecutions = Container.get(ActiveExecutions);
		const data = await activeExecutions.getPostExecutePromise(executionId);

		if (data === undefined) {
			throw new UnexpectedError('Workflow did not return any data');
		}

		if (data.data.resultData.error) {
			const { error } = data.data.resultData;

			// For a refusal, `catch` and `finally` print the message, which is enough.
			if (!isPolicyRefusal(error) && !isPolicyCheckFailure(error)) {
				this.logger.info('Execution was NOT successful. See log message for details.');
				this.logger.info('Execution error:');
				this.logger.info('====================================');
				this.logger.info(JSON.stringify(data, null, 2));
			}

			// eslint-disable-next-line @typescript-eslint/only-throw-error
			throw {
				...error,
				// `message` and `stack` are not enumerable, so the spread drops them.
				message: error.message,
				stack: error.stack,
			};
		}
		if (flags.rawOutput === undefined) {
			this.log('Execution was successful:');
			this.log('====================================');
		}
		this.log(JSON.stringify(data, null, 2));
	}

	async catch(error: Error) {
		// A refusal is not a crash, so the message is enough. `finally` logs it and exits with code 1.
		if (isPolicyRefusal(error) || isPolicyCheckFailure(error)) return;

		this.logger.error('Error executing workflow. See log messages for details.');
		this.logger.error('\nExecution error:');
		this.logger.info('====================================');
		this.logger.error(error.message);
		if (error instanceof ExecutionBaseError) this.logger.error(error.description!);
		this.logger.error(error.stack!);
	}
}
