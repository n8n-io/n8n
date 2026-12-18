import {
	DeleteExecutionsDto,
	ExecutionRedactionQueryDtoSchema,
	type ExecutionProgressResponse,
} from '@n8n/api-types';
import type { AuthenticatedRequest, User, ExecutionSummaries } from '@n8n/db';
import { Body, Get, Patch, Post, RestController } from '@n8n/decorators';
import type { Scope } from '@n8n/permissions';
import type { Response } from 'express';

import { BadRequestError, NotFoundError, NotImplementedError } from '@n8n/errors';
import type { IExecutionFlattedResponse } from '@/interfaces';
import { License } from '@/license';
import { isPositiveInteger } from '@/utils';
import { WorkflowSharingService } from '@n8n/backend-services';

import { EngineV2ExecutionReader } from './engine-v2-execution-reader.service';
import { isExecutionIdHp, isExecutionIdV2 } from './execution-id';
import { ExecutionListService } from './execution-list.service';
import { ExecutionService } from './execution.service';
import { EnterpriseExecutionsService } from './execution.service.ee';
import { ExecutionRequest } from './execution.types';
import { parseRangeQuery } from './parse-range-query.middleware';
import { validateExecutionUpdatePayload } from './validation';

@RestController('/executions')
export class ExecutionsController {
	constructor(
		private readonly executionService: ExecutionService,
		private readonly enterpriseExecutionService: EnterpriseExecutionsService,
		private readonly workflowSharingService: WorkflowSharingService,
		private readonly license: License,
		private readonly executionListService: ExecutionListService,
		private readonly engineV2ExecutionReader: EngineV2ExecutionReader,
	) {}

	private async getAccessibleWorkflowIds(user: User, scopes: Scope[]) {
		return await this.workflowSharingService.getSharedWorkflowIds(user, { scopes });
	}

	@Get('/', { middlewares: [parseRangeQuery] })
	async getMany(req: ExecutionRequest.GetMany) {
		const { rangeQuery: query, cursor } = req;

		query.user = req.user;
		query.sharingOptions = await this.executionListService.buildSharingOptions('execution:read');

		// oxlint-disable-next-line typescript/no-deprecated
		if (!this.license.isAdvancedExecutionFiltersEnabled()) {
			delete query.metadata;
			delete query.annotationTags;
		}

		const [executions, concurrentExecutionsCount] = await Promise.all([
			this.executionListService.listExecutionsForUI(query, cursor),
			this.executionService.getConcurrentExecutionsCount(),
		]);
		await Promise.all([
			this.executionListService.addScopes(
				req.user,
				executions.results as ExecutionSummaries.ExecutionSummaryWithScopes[],
			),
			this.executionListService.addRunBy(req.user, executions.results),
		]);
		return {
			...executions,
			concurrentExecutionsCount,
		};
	}

	@Get('/versions/:workflowId')
	async getVersions(req: ExecutionRequest.GetVersions) {
		const accessibleWorkflowIds = await this.getAccessibleWorkflowIds(req.user, ['execution:read']);

		if (!accessibleWorkflowIds.includes(req.params.workflowId)) {
			return [];
		}

		return await this.executionService.getExecutedVersions(req.params.workflowId);
	}

	@Get('/:id')
	async getOne(req: ExecutionRequest.GetOne) {
		this.assertKnownExecutionId(req.params.id);

		const workflowIds = await this.getAccessibleWorkflowIds(req.user, ['execution:read']);

		if (workflowIds.length === 0) throw new NotFoundError('Execution not found');

		// oxlint-disable-next-line typescript/no-deprecated
		const execution = this.license.isSharingEnabled()
			? await this.enterpriseExecutionService.findOne(req, workflowIds)
			: await this.executionService.findOne(req, workflowIds);
		return await this.withRunBy(req.user, execution);
	}

	/**
	 * Names who started the execution, as the execution lists do. Sends `null` when no
	 * account started it, so the editor can tell "no account" from "not loaded".
	 */
	private async withRunBy<T extends IExecutionFlattedResponse | undefined>(
		user: User,
		execution: T,
	): Promise<T> {
		if (!execution) return execution;
		await this.executionListService.addRunBy(user, [execution]);
		execution.runBy ??= null;
		return execution;
	}

	/**
	 * Where an engine v2 execution and its nodes stand. A light read for the
	 * editor: it returns no workflow and no data of a node.
	 */
	@Get('/:id/progress')
	async getProgress(req: ExecutionRequest.GetOne): Promise<ExecutionProgressResponse> {
		const executionId = req.params.id;
		this.assertKnownExecutionId(executionId);
		// Engine v1 reports the progress of a run through the push connection only.
		if (!isExecutionIdV2(executionId)) {
			throw new NotImplementedError(
				'Reading the progress of engine v1 executions is not supported',
			);
		}

		const workflowIds = await this.getAccessibleWorkflowIds(req.user, ['execution:read']);

		if (workflowIds.length === 0) throw new NotFoundError('Execution not found');

		const progress = await this.engineV2ExecutionReader.findProgress(executionId, workflowIds);
		if (!progress) throw new NotFoundError('Execution not found');

		return progress;
	}

	@Post('/:id/stop')
	async stop(req: ExecutionRequest.Stop) {
		const workflowIds = await this.getAccessibleWorkflowIds(req.user, ['workflow:execute']);

		if (workflowIds.length === 0) throw new NotFoundError('Execution not found');

		const executionId = req.params.id;

		return await this.executionService.stop(executionId, workflowIds);
	}

	/**
	 * Stops executions based on the provided filter
	 *
	 * @returns { stopped: number } - The amount of actually stopped executions, potentially lower if some executions finished naturally.
	 */
	@Post('/stopMany')
	async stopMany(req: ExecutionRequest.StopMany) {
		const accessibleWorkflowIds = await this.getAccessibleWorkflowIds(req.user, [
			'workflow:execute',
		]);

		// Return early to avoid expensive db query
		if (accessibleWorkflowIds.length === 0) return { stopped: 0 };

		const stopped = await this.executionService.stopMany(req.body.filter, accessibleWorkflowIds);
		return { stopped };
	}

	@Post('/:id/retry')
	async retry(req: ExecutionRequest.Retry) {
		const workflowIds = await this.getAccessibleWorkflowIds(req.user, ['workflow:execute']);

		if (workflowIds.length === 0) throw new NotFoundError('Execution not found');

		const redactQuery = ExecutionRedactionQueryDtoSchema.safeParse(req.query);

		return await this.executionService.retry({
			executionId: req.params.id,
			options: {
				loadWorkflow: req.body.loadWorkflow,
				redactExecutionData: redactQuery.success ? redactQuery.data.redactExecutionData : undefined,
			},
			sharedWorkflowIds: workflowIds,
			user: req.user,
		});
	}

	@Post('/delete')
	async delete(req: AuthenticatedRequest, _res: Response, @Body payload: DeleteExecutionsDto) {
		// Deleting is its own permission: a role can run and view workflows without
		// being able to remove their execution history.
		const workflowIds = await this.getAccessibleWorkflowIds(req.user, ['execution:delete']);

		if (workflowIds.length === 0) throw new NotFoundError('Execution not found');

		return await this.executionService.delete(req.user, payload, workflowIds);
	}

	@Patch('/:id')
	async update(req: ExecutionRequest.Update) {
		this.assertKnownExecutionId(req.params.id);

		const workflowIds = await this.getAccessibleWorkflowIds(req.user, ['execution:read']);

		// Fail fast if no workflows are accessible
		if (workflowIds.length === 0) throw new NotFoundError('Execution not found');

		// The data plane stores no annotations.
		if (isExecutionIdV2(req.params.id)) {
			throw new NotImplementedError('Annotating engine v2 executions is not supported yet');
		}

		const { body: payload } = req;
		const validatedPayload = validateExecutionUpdatePayload(payload);

		await this.executionService.annotate(req.params.id, validatedPayload, workflowIds);

		return await this.withRunBy(req.user, await this.executionService.findOne(req, workflowIds));
	}

	private assertKnownExecutionId(id: string) {
		if (!isPositiveInteger(id) && !isExecutionIdV2(id) && !isExecutionIdHp(id)) {
			throw new BadRequestError('Execution ID is not valid');
		}
	}
}
