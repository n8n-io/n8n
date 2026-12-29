import type {
	AgentTestWorldLookupResponse,
	AgentTestWorldOptionsRequestDto,
	AgentTestWorldResourceLocatorRequestDto,
	AgentTestWorldResourceMapperFieldsRequestDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import type {
	INodeListSearchResult,
	INodePropertyOptions,
	IWorkflowExecuteAdditionalData,
	ResourceMapperFields,
} from 'n8n-workflow';

import { DynamicNodeParametersService } from '@/services/dynamic-node-parameters.service';
import { getBase } from '@/workflow-execute-additional-data';

import { nodeSimulationGap } from './non-http-node-types';
import { SimulationSessionService } from './simulation-session.service';

export interface TestWorldLookupOwner {
	user: User;
	projectId: string;
	agentId: string;
}

type LookupPayload = Pick<
	AgentTestWorldOptionsRequestDto,
	| 'testChatId'
	| 'projectId'
	| 'workflowId'
	| 'credentials'
	| 'currentNodeParameters'
	| 'nodeTypeAndVersion'
>;

export const NO_TEST_WORLD_HINT =
	'Send a message in the test chat first. The lists then come from its test world.';

const CANNOT_FILL = 'The test world cannot fill this list.';

/**
 * The lists of node settings of a node tool in a test chat: dropdowns, resource locators and
 * resource mappers. They come from the world of the chat, as the tool calls of the chat do. A
 * request that the world cannot answer gives an empty list with a hint. Nothing goes to the real
 * service, also not with a real credential.
 */
@Service()
export class TestWorldNodeParametersService {
	constructor(
		private readonly sessions: SimulationSessionService,
		private readonly parameters: DynamicNodeParametersService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	async getOptions(
		owner: TestWorldLookupOwner,
		payload: AgentTestWorldOptionsRequestDto,
	): Promise<AgentTestWorldLookupResponse<INodePropertyOptions[]>> {
		const { methodName, loadOptions, path, nodeTypeAndVersion, currentNodeParameters } = payload;
		return await this.lookUp(owner, payload, [], async (additionalData) => {
			const { credentials } = payload;
			if (methodName) {
				return await this.parameters.getOptionsViaMethodName(
					methodName,
					path,
					additionalData,
					nodeTypeAndVersion,
					currentNodeParameters,
					credentials,
				);
			}
			if (!loadOptions) return [];
			return await this.parameters.getOptionsViaLoadOptionsByPath(
				path,
				additionalData,
				nodeTypeAndVersion,
				currentNodeParameters,
				credentials,
			);
		});
	}

	async getResourceLocatorResults(
		owner: TestWorldLookupOwner,
		payload: AgentTestWorldResourceLocatorRequestDto,
	): Promise<AgentTestWorldLookupResponse<INodeListSearchResult>> {
		return await this.lookUp(
			owner,
			payload,
			{ results: [] },
			async (additionalData) =>
				await this.parameters.getResourceLocatorResults(
					payload.methodName,
					payload.path,
					additionalData,
					payload.nodeTypeAndVersion,
					payload.currentNodeParameters,
					payload.credentials,
					payload.filter,
					payload.paginationToken,
				),
		);
	}

	async getResourceMappingFields(
		owner: TestWorldLookupOwner,
		payload: AgentTestWorldResourceMapperFieldsRequestDto,
	): Promise<AgentTestWorldLookupResponse<ResourceMapperFields>> {
		return await this.lookUp(
			owner,
			payload,
			{ fields: [] },
			async (additionalData) =>
				await this.parameters.getResourceMappingFields(
					payload.methodName,
					payload.path,
					additionalData,
					payload.nodeTypeAndVersion,
					payload.currentNodeParameters,
					payload.credentials,
				),
		);
	}

	private async lookUp<T>(
		owner: TestWorldLookupOwner,
		payload: LookupPayload,
		empty: T,
		run: (additionalData: IWorkflowExecuteAdditionalData) => Promise<T>,
	): Promise<AgentTestWorldLookupResponse<T>> {
		const { user, projectId, agentId } = owner;
		// The same access checks as the lists outside a test chat.
		await this.parameters.refineResourceIds(user, payload);
		// The same check as a tool call of the chat. Such a node, for example a database or a Data
		// Table node, reaches its service or the data of n8n without a request that the world sees.
		const gap = nodeSimulationGap(payload.nodeTypeAndVersion.name, payload.currentNodeParameters);
		if (gap) return { result: empty, hint: `${CANNOT_FILL} ${gap}` };
		const session = payload.testChatId
			? await this.sessions.getSession({ user, projectId, agentId, testChatId: payload.testChatId })
			: undefined;
		if (!session) return { result: empty, hint: NO_TEST_WORLD_HINT };

		const additionalData = await getBase({
			userId: user.id,
			projectId: payload.projectId,
			currentNodeParameters: payload.currentNodeParameters,
		});
		additionalData.dataTableProjectId = payload.projectId;
		const lookup = session.routeLookup(additionalData);
		const outcome = await run(additionalData).then(
			(result) => ({ result }),
			(error: unknown) => ({ error }),
		);
		// A node can catch a failed request and return what it has, so a failure always wins.
		const failure = lookup.failure();
		if (failure !== undefined) {
			this.logger.debug('The test world could not fill a node setting list', {
				agentId,
				nodeType: payload.nodeTypeAndVersion.name,
				failure,
			});
			return { result: empty, hint: `${CANNOT_FILL} ${failure}` };
		}
		if ('error' in outcome) throw outcome.error;
		// A node can have a list itself, for example time zones. Its values are real.
		return { result: outcome.result, ...(lookup.served() ? { fromTestWorld: true } : {}) };
	}
}
