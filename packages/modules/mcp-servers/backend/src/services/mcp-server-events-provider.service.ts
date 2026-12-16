import { mcpServerEventPayloadSchema, mcpServerSchema } from '@n8n/api-types';
import { WorkflowProjectService } from '@n8n/backend-services';
import { PersonRepository, UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type {
	McpEventSendInput,
	McpEventSendResult,
	McpEventServerOption,
	McpEventsProvider,
	McpEventTypeOption,
	Workflow,
} from 'n8n-workflow';

import { McpServerEventTypeRepository } from '../database/repositories/mcp-server-event-type.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { CustomMcpServersGate } from './custom-mcp-servers-gate';
import { McpServerEventSender } from './mcp-server-event-sender.service';

const isUuid = (id: string) => mcpServerSchema.shape.id.safeParse(id).success;

/**
 * What the "Send MCP Event" node gets from this module. Every method acts in the project of the
 * workflow, so a workflow sends events only to the servers of its own project.
 */
@Service()
export class McpServerEventsProvider implements McpEventsProvider {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly servers: McpServerRepository,
		private readonly eventTypes: McpServerEventTypeRepository,
		private readonly sender: McpServerEventSender,
		private readonly workflowProjects: WorkflowProjectService,
		private readonly users: UserRepository,
		private readonly people: PersonRepository,
	) {}

	async listServers(workflow: Workflow, projectId?: string): Promise<McpEventServerOption[]> {
		if (!(await this.gate.isEnabled())) return [];
		const servers = await this.servers.listInProjects([await this.projectOf(workflow, projectId)]);
		return servers.map(({ id, name }) => ({ id, name }));
	}

	async listEventTypes(
		workflow: Workflow,
		serverId: string,
		projectId?: string,
	): Promise<McpEventTypeOption[]> {
		if (!(await this.gate.isEnabled()) || !isUuid(serverId)) return [];
		const server = await this.servers.findInProject(
			await this.projectOf(workflow, projectId),
			serverId,
		);
		if (!server) return [];
		const types = await this.eventTypes.listByServer(server.id);
		// n8n sends the built-in events itself.
		return types
			.filter((type) => type.source !== 'builtin')
			.map(({ name, description }) => ({ name, description }));
	}

	async send(
		workflow: Workflow,
		input: McpEventSendInput,
		context: { projectId?: string; executionId?: string },
	): Promise<McpEventSendResult> {
		if (!(await this.gate.isEnabled())) {
			throw new Error('Custom MCP servers are turned off on this n8n instance.');
		}
		const projectId = await this.projectOf(workflow, context.projectId);
		const server = isUuid(input.serverId)
			? await this.servers.findInProject(projectId, input.serverId)
			: null;
		if (!server) {
			throw new Error(
				'The MCP server was not found in the project of this workflow. Choose a server in the node.',
			);
		}
		const eventType = await this.eventTypes.findByName(server.id, input.eventName);
		if (!eventType || eventType.source === 'builtin') {
			throw new Error(
				`The MCP server "${server.name}" has no event "${input.eventName}". Add the event to the server, or choose a different event in the node.`,
			);
		}
		const data = mcpServerEventPayloadSchema.safeParse(input.data);
		if (!data.success) {
			throw new Error('The payload of an MCP event must be a JSON object.');
		}
		const sent = await this.sender.send(eventType, {
			data: data.data,
			eventId: input.eventId,
			recipientUserIds: await this.recipientIds(input.recipients ?? []),
			source: 'workflow',
			// A node tool of an agent or a server runs without a saved workflow.
			workflowId: workflow.id && workflow.id !== '__EMPTY__' ? workflow.id : undefined,
			executionId: context.executionId,
		});
		return {
			occurrenceId: sent.id,
			eventId: sent.eventId,
			eventName: sent.name,
			serverId: server.id,
		};
	}

	private async projectOf(workflow: Workflow, projectId?: string): Promise<string> {
		if (projectId) return projectId;
		return (await this.workflowProjects.getWorkflowProjectCached(workflow.id)).id;
	}

	/**
	 * The user IDs for the emails and IDs that the node names. A recipient that matches no user
	 * fails the send, so an event with a recipient never goes to every subscriber by mistake.
	 */
	private async recipientIds(recipients: string[]): Promise<string[] | undefined> {
		const wanted = [...new Set(recipients.map((value) => value.trim()).filter(Boolean))];
		if (wanted.length === 0) return undefined;
		const ids = wanted.filter(isUuid);
		const emails = wanted.filter((value) => !isUuid(value)).map((email) => email.toLowerCase());
		const [byId, byEmail] = await Promise.all([
			ids.length > 0 ? this.users.findManyByIds(ids) : [],
			emails.length > 0 ? this.people.findManyByEmail(emails) : [],
		]);
		const found = new Set([...byId, ...byEmail].map((user) => user.id));
		const knownEmails = new Set(byEmail.map((user) => user.email?.toLowerCase()));
		const missing = [
			...ids.filter((id) => !found.has(id)),
			...emails.filter((email) => !knownEmails.has(email)),
		];
		if (missing.length > 0) {
			throw new Error(
				`No user of this n8n instance matches the recipient ${missing.map((value) => `"${value}"`).join(', ')}.`,
			);
		}
		return [...found];
	}
}
