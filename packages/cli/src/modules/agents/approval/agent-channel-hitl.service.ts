import type {
	AgentHitlChannelConfiguration,
	AgentHitlChannelDescriptor,
	AgentHitlOptionsQuery,
	AgentIntegrationConfig,
} from '@n8n/api-types';
import { AGENT_DECISION_TRIGGER_NODE_TYPE } from '@n8n/api-types';
import { OutboundHttp } from '@n8n/backend-network';
import { sleep } from '@n8n/utils/sleep';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { IWorkflowBase } from 'n8n-workflow';
import { NotFoundError, UserError } from '@n8n/errors';
import {
	InstanceSettings,
	parseHitlCallbackReference,
	verifyHitlCallbackReference,
} from 'n8n-core';
import type { ActionEvent } from 'chat';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionAlreadyResumingError } from '@/errors/execution-already-resuming.error';
import { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import { hasApprovalExpired } from './approval-expiry';
import { AgentHitlWorkflowRepository } from '../repositories/agent-hitl-workflow.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import {
	channelApprovalNode,
	channelApprovalDelegate,
	type ChannelHitlAdapter,
} from '../integrations/channel-hitl';
import { AgentCredentialLookupService } from '../integrations/agent-credential-lookup.service';

/** Waits between job reads. A fast response can arrive before the job row is saved. */
export const APPROVAL_JOB_LOOKUP_DELAYS_MS = [250, 500, 1250];

@Service()
export class AgentChannelHitlService {
	constructor(
		private readonly agents: AgentRepository,
		private readonly registry: ChatIntegrationRegistry,
		private readonly credentials: AgentCredentialLookupService,
		private readonly outboundHttp: OutboundHttp,
		private readonly executions: ExecutionPersistence,
		private readonly jobs: AgentBackgroundJobRepository,
		private readonly instanceSettings: InstanceSettings,
	) {}

	async respond(
		agentId: string,
		projectId: string,
		integration: AgentIntegrationConfig,
		event: ActionEvent,
	): Promise<boolean | 'unavailable'> {
		const reference = parseHitlCallbackReference(event.actionId);
		if (!reference || reference.kind !== 'execution') return 'unavailable';
		const execution = await this.executions.findSingleExecution(reference.executionId, {
			includeData: true,
			unflattenData: true,
		});
		const waiting = execution?.data.executionData?.nodeExecutionStack[0];
		const waitId = waiting?.metadata?.approvalWaitId;
		if (
			!waitId ||
			!verifyHitlCallbackReference(reference, waitId, this.instanceSettings.hmacSignatureSecret)
		)
			return 'unavailable';
		const node = waiting?.node;
		const delegate = node && channelApprovalDelegate(node);
		const parent = execution?.data.parentAgentRun;
		const platform = this.registry.get(integration.type);
		if (
			!execution ||
			execution.status !== 'waiting' ||
			execution.data.waitReason === 'suspended' ||
			parent?.agentId !== agentId ||
			parent.projectId !== projectId ||
			!node ||
			!delegate ||
			!platform?.hitl.supported ||
			delegate.type !== platform.hitl.nodeType ||
			!('credentialId' in integration) ||
			node.credentials?.[platform.hitl.credentialType]?.id !== integration.credentialId
		)
			return 'unavailable';
		const job = await this.findApprovalJob(reference.executionId);
		if (
			!job ||
			job.kind !== 'approval' ||
			job.parentAgentId !== agentId ||
			job.parentRunId !== parent.runId ||
			job.parentThreadId !== parent.threadId ||
			job.workflowId !== execution.workflowId ||
			job.status !== 'running' ||
			hasApprovalExpired(job)
		)
			return 'unavailable';
		if (!platform.hitl.matchesResponse(delegate, event)) return 'unavailable';

		const approved = reference.decision === 'a';
		const { ResponseWaitTracker } = await import('@/executions/response-wait-tracker.service.js');
		let resumed: boolean;
		try {
			resumed = await Container.get(ResponseWaitTracker).respond(reference.executionId, {
				nodeId: node.id,
				data: [
					{
						json: {
							data: {
								approved,
								respondedAt: new Date().toISOString(),
								responder: {
									id: event.user.userId,
									source: integration.type,
								},
							},
						},
					},
				],
			});
		} catch (error) {
			if (error instanceof ExecutionAlreadyResumingError) return 'unavailable';
			throw error;
		}
		// The resume-attempt limit can refuse the resume. Then the tool does not run.
		if (!resumed) return 'unavailable';
		return approved;
	}

	private async findApprovalJob(executionId: string) {
		let job = await this.jobs.findWorkflowJobByExecutionId(executionId, {});
		for (const delay of APPROVAL_JOB_LOOKUP_DELAYS_MS) {
			if (job) break;
			await sleep(delay);
			job = await this.jobs.findWorkflowJobByExecutionId(executionId, {});
		}
		return job;
	}

	async listChannels(
		user: User,
		projectId: string,
		agentId: string,
	): Promise<AgentHitlChannelDescriptor[]> {
		const agent = await this.agents.findByIdAndProjectId(agentId, projectId);
		if (!agent) throw new NotFoundError('Agent not found');
		const channels: AgentHitlChannelDescriptor[] = [];
		for (const integration of agent.integrations ?? []) {
			const platform = this.registry.get(integration.type);
			if (
				!platform?.hitl.supported ||
				!('credentialId' in integration) ||
				!integration.credentialId
			)
				continue;
			if (
				!(await this.credentials.decryptForUser(
					user,
					projectId,
					integration.credentialId,
					platform.hitl.credentialType,
				))
			)
				continue;
			channels.push({
				channel: platform.hitl.channel,
				credentialId: integration.credentialId,
				label: platform.displayLabel,
				fields: platform.hitl.fields,
			});
		}
		return channels;
	}

	async listOptions(
		user: User,
		projectId: string,
		agentId: string,
		query: AgentHitlOptionsQuery,
		purpose: 'approval' | 'chat-access' = 'approval',
	) {
		const agent = await this.agents.findByIdAndProjectId(agentId, projectId);
		if (!agent) throw new NotFoundError('Agent not found');
		const hitl = this.requireConnection(
			query.channel,
			query.credentialId,
			agent.integrations ?? [],
		);
		const credential = await this.credentials.decryptForUser(
			user,
			projectId,
			query.credentialId,
			hitl.credentialType,
		);
		if (!credential) throw new UserError('The channel credential is unavailable');
		return await hitl.listOptions({
			credential,
			query,
			purpose,
			httpClient: this.outboundHttp.requests(),
		});
	}

	async prepareWorkflow(
		configuration: AgentHitlChannelConfiguration,
		integrations: AgentIntegrationConfig[],
		projectId: string,
		agentId: string,
	): Promise<IWorkflowBase> {
		this.requireConnection(configuration.channel, configuration.credentialId, integrations);
		const ownerId = await Container.get(AgentHitlWorkflowRepository).ensureExecutionOwner(
			projectId,
			agentId,
		);
		return this.buildWorkflow(configuration, integrations, ownerId);
	}

	buildWorkflow(
		configuration: AgentHitlChannelConfiguration,
		integrations: AgentIntegrationConfig[],
		ownerId: string,
	): IWorkflowBase {
		const hitl = this.requireConnection(
			configuration.channel,
			configuration.credentialId,
			integrations,
		);
		const node = channelApprovalNode(hitl.createNode(configuration), configuration.channel);
		const now = new Date();
		// The execution stores the generated graph. Its private owner has no editable graph.
		return {
			id: ownerId,
			name: configuration.name,
			active: false,
			activeVersionId: null,
			isArchived: false,
			createdAt: now,
			updatedAt: now,
			nodes: [
				{
					id: 'agent-decision-trigger',
					name: 'Request from agent',
					type: AGENT_DECISION_TRIGGER_NODE_TYPE,
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				node,
			],
			connections: {
				'Request from agent': { main: [[{ node: node.name, type: 'main', index: 0 }]] },
			},
			settings: {
				callerPolicy: 'any',
				saveDataSuccessExecution: 'all',
				saveDataErrorExecution: 'all',
			},
		};
	}

	private requireConnection(
		channel: string,
		credentialId: string,
		integrations: AgentIntegrationConfig[],
	): ChannelHitlAdapter {
		if (
			!integrations.some(
				(integration) => integration.type === channel && integration.credentialId === credentialId,
			)
		)
			throw new UserError('The approval channel is no longer connected to this Agent');
		const { hitl } = this.registry.require(channel);
		if (!hitl.supported) throw new UserError('This channel does not support approval requests');
		return hitl;
	}
}
