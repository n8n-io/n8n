import {
	EventTriggerPort,
	type EventTriggerInput,
	type EventTriggerState,
} from '@n8n/backend-module-mcp-servers';
import { Logger } from '@n8n/backend-common';
import { UrlService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { SharedWorkflowRepository, type User, WorkflowEntity, WorkflowRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { In } from '@n8n/typeorm';
import { isRecord } from '@n8n/utils/is-record';
import {
	FORM_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	type IConnections,
	type INode,
	type INodeParameters,
} from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { NodeTypes } from '@/node-types';
import { resolveNodeWebhookIds } from '@/workflow-helpers';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowService } from '@/workflows/workflow.service';

/** The node that sends the output of the trigger to the server as an event. */
const SEND_MCP_EVENT_NODE_TYPE = 'n8n-nodes-base.sendMcpEvent';
const SEND_NODE_NAME = 'Send MCP Event';

function textOf(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * The workflows of the trigger events of custom MCP servers. Each one has the trigger node and
 * a "Send MCP Event" node, so the trigger runs through the same activation, credentials, and
 * executions as every other workflow.
 */
@Service()
export class EventTriggerAdapter extends EventTriggerPort {
	constructor(
		private readonly workflowCreationService: WorkflowCreationService,
		private readonly workflowService: WorkflowService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly nodeTypes: NodeTypes,
		private readonly urlService: UrlService,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
	) {
		super();
	}

	async create(
		user: User,
		projectId: string,
		input: EventTriggerInput,
	): Promise<{ workflowId: string }> {
		const triggerName = input.node.name === SEND_NODE_NAME ? 'Trigger' : input.node.name;
		const trigger: INode = {
			id: uuid(),
			name: triggerName,
			type: input.node.nodeType,
			typeVersion: input.node.nodeTypeVersion,
			position: [0, 0],
			parameters: input.node.nodeParameters as INodeParameters,
			...(input.node.credentials && {
				credentials: input.node.credentials,
			}),
		};
		const send: INode = {
			id: uuid(),
			name: SEND_NODE_NAME,
			type: SEND_MCP_EVENT_NODE_TYPE,
			typeVersion: 1,
			position: [280, 0],
			parameters: {
				server: {
					__rl: true,
					mode: 'list',
					value: input.serverId,
					cachedResultName: input.serverName,
				},
				event: input.eventName,
				...this.payloadOf(input.node.nodeType),
				options: {},
			},
		};
		const connections: IConnections = {
			[triggerName]: { main: [[{ node: SEND_NODE_NAME, type: 'main', index: 0 }]] },
		};

		const workflow = new WorkflowEntity();
		Object.assign(workflow, {
			name: input.workflowName,
			description: `Sends the MCP event "${input.eventName}" of the MCP server "${input.serverName}" when the trigger fires. The server made this workflow. Add nodes between the trigger and "${SEND_NODE_NAME}" to filter the events or to shape the payload.`,
			nodes: [trigger, send],
			connections,
			settings: { executionOrder: 'v1' },
		});
		resolveNodeWebhookIds(workflow, this.nodeTypes);

		const saved = await this.workflowCreationService.createWorkflow(user, workflow, {
			projectId,
			source: 'ui',
		});
		try {
			await this.workflowService.activateWorkflow(user, saved.id, {
				versionId: saved.versionId,
				source: 'ui',
			});
		} catch (error) {
			// A trigger that cannot listen is of no use, so the workflow does not stay.
			await this.remove(user, projectId, saved.id);
			throw error;
		}
		return { workflowId: saved.id };
	}

	async remove(user: User, projectId: string, workflowId: string): Promise<void> {
		if (!(await this.isOwnedBy(projectId, workflowId))) return;
		try {
			const workflow = await this.workflowRepository.findOneBy({ id: workflowId });
			if (!workflow || workflow.isArchived) return;
			if (workflow.activeVersionId) {
				await this.workflowService.deactivateWorkflow(user, workflowId, { source: 'ui' });
			}
			await this.workflowService.archive(user, workflowId, { skipArchived: true, source: 'ui' });
		} catch (error) {
			// The event type is gone. A workflow that stays sends to an event that no longer exists.
			this.logger.warn('Could not remove the workflow of an MCP trigger event', {
				workflowId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	async describe(
		projectId: string,
		workflowIds: string[],
	): Promise<Map<string, EventTriggerState>> {
		const states = new Map<string, EventTriggerState>();
		if (workflowIds.length === 0) return states;
		const owned = await this.sharedWorkflowRepository.find({
			select: { workflowId: true },
			where: { workflowId: In(workflowIds), projectId, role: 'workflow:owner' },
		});
		const ownedIds = owned.map((shared) => shared.workflowId);
		if (ownedIds.length === 0) return states;
		const workflows = await this.workflowRepository.find({
			select: { id: true, name: true, activeVersionId: true, isArchived: true, nodes: true },
			where: { id: In(ownedIds) },
		});
		for (const workflow of workflows) {
			states.set(workflow.id, {
				workflowName: workflow.name,
				active: !workflow.isArchived && workflow.activeVersionId !== null,
				triggerUrl: this.triggerUrlOf(workflow.nodes ?? []),
			});
		}
		return states;
	}

	async workflowNames(workflowIds: string[]): Promise<Map<string, string>> {
		if (workflowIds.length === 0) return new Map();
		const workflows = await this.workflowRepository.find({
			select: { id: true, name: true },
			where: { id: In(workflowIds) },
		});
		return new Map(workflows.map((workflow) => [workflow.id, workflow.name]));
	}

	/**
	 * The payload that the new workflow sends. A webhook item also has the headers and the query
	 * of the request, which can hold secrets, so only its body goes to the clients.
	 */
	private payloadOf(triggerNodeType: string): INodeParameters {
		if (triggerNodeType === WEBHOOK_NODE_TYPE) {
			return { payloadMode: 'json', payload: '={{ $json.body }}' };
		}
		return { payloadMode: 'item' };
	}

	private async isOwnedBy(projectId: string, workflowId: string): Promise<boolean> {
		return await this.sharedWorkflowRepository.existsBy({
			workflowId,
			projectId,
			role: 'workflow:owner',
		});
	}

	/** The production URL of a webhook or a form trigger. Other triggers have no URL. */
	private triggerUrlOf(nodes: INode[]): string | null {
		const base = this.urlService.getWebhookBaseUrl();
		const { endpoints } = this.globalConfig;
		for (const node of nodes) {
			const options: Record<string, unknown> = isRecord(node.parameters.options)
				? node.parameters.options
				: {};
			if (node.type === WEBHOOK_NODE_TYPE) {
				const path = textOf(node.parameters.path) ?? node.webhookId;
				if (path) return `${base}${endpoints.webhook}/${path}`;
			}
			if (node.type === FORM_TRIGGER_NODE_TYPE) {
				const path = textOf(node.parameters.path) ?? textOf(options.path) ?? node.webhookId;
				if (path) return `${base}${endpoints.form}/${path}`;
			}
		}
		return null;
	}
}
