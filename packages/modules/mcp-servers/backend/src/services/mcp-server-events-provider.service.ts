import {
	describeMcpServerEventFilter,
	mcpServerSchema,
	normalizeMcpServerEventFilter,
	type McpServerEventDefinition,
} from '@n8n/api-types';
import { WorkflowProjectService } from '@n8n/backend-services';
import { DbLock, DbLockService } from '@n8n/db';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import {
	jsonParse,
	type McpEventSendInput,
	type McpEventSendResult,
	type McpEventServerOption,
	type McpEventsProvider,
	type McpEventTypeOption,
	type Workflow,
} from 'n8n-workflow';
import { z } from 'zod';

import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { CustomMcpServersGate } from './custom-mcp-servers-gate';

const MAX_PAYLOAD_BYTES = 64 * 1024;
const payloadSchema = z.record(z.string(), z.json());

function parsePayload(value: unknown) {
	let json: string;
	let data;
	try {
		// The log stores JSON. As in JSON, a field with no value is left out, for example when
		// an expression reads a field that the input item does not have.
		json = JSON.stringify(value);
		data = payloadSchema.parse(jsonParse(json));
	} catch {
		throw new UserError('The payload of an MCP event must be a JSON object.');
	}
	if (Buffer.byteLength(json) > MAX_PAYLOAD_BYTES) {
		throw new UserError('The payload of an MCP event cannot exceed 64 KiB.');
	}
	return data;
}

const isServerId = (id: string) => mcpServerSchema.shape.id.safeParse(id).success;

/** A subscriber that filters by a field gets the event only if the payload has a matching value. */
function filterWarnings({ filters }: McpServerEventDefinition, data: Record<string, unknown>) {
	return filters.map(normalizeMcpServerEventFilter).flatMap(({ name, type, allowedValues }) => {
		if (!Object.hasOwn(data, name)) return [`The payload has no "${name}" field.`];
		if (typeof data[name] !== type) return [`"${name}" must be a ${type}.`];
		if (allowedValues && !new Set<unknown>(allowedValues).has(data[name])) {
			return [`"${name}" must be one of: ${allowedValues.join(', ')}.`];
		}
		return [];
	});
}

/** The Send MCP Event node can only use published events in the workflow project. */
@Service()
export class McpServerEventsProvider implements McpEventsProvider {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly servers: McpServerRepository,
		private readonly events: McpServerEventRepository,
		private readonly workflowProjects: WorkflowProjectService,
		private readonly locks: DbLockService,
	) {}

	private async projectOf(workflow: Workflow, projectId?: string): Promise<string> {
		if (projectId) return projectId;
		return (await this.workflowProjects.getWorkflowProjectCached(workflow.id)).id;
	}

	async listServers(workflow: Workflow, projectId?: string): Promise<McpEventServerOption[]> {
		if (!(await this.gate.isEnabled())) return [];
		const project = await this.projectOf(workflow, projectId);
		const published = await this.servers.listInProjects([project], 'published');
		return published.flatMap((server) =>
			server.events?.length ? [{ id: server.id, name: server.name }] : [],
		);
	}

	async listEventTypes(
		workflow: Workflow,
		serverId: string,
		projectId?: string,
	): Promise<McpEventTypeOption[]> {
		if (!(await this.gate.isEnabled()) || !isServerId(serverId)) return [];
		const project = await this.projectOf(workflow, projectId);
		const server = await this.servers.findPublishedInProject(project, serverId);
		return (
			server?.events?.map(({ name, description, filters }) => ({
				name,
				description: filters.length
					? `${description} Filter fields: ${filters.map(describeMcpServerEventFilter).join(', ')}.`.trim()
					: description,
			})) ?? []
		);
	}

	async send(
		workflow: Workflow,
		input: McpEventSendInput,
		context: { projectId?: string; executionId?: string },
	): Promise<McpEventSendResult> {
		if (!(await this.gate.isEnabled())) {
			throw new UserError('Custom MCP servers are turned off on this n8n instance.');
		}
		const { serverId, eventName } = input;
		if (!isServerId(serverId)) throw new UserError('Choose a valid MCP server ID.');
		const data = parsePayload(input.data);
		const projectId = await this.projectOf(workflow, context.projectId);
		// Use the random end of the server UUID for a positive int32 lock key. Concurrent
		// sends wait for commit in cursor order, without taking the draft editor's lock.
		const subKey = Number.parseInt(serverId.slice(-7), 16);
		return await this.locks.withLockContext(
			DbLock.MCP_SERVER_EVENT,
			async (ctx) => {
				const server = await this.servers.findPublishedInProject(projectId, serverId, ctx);
				if (!server) {
					throw new UserError(
						'No published MCP server with this ID exists in the workflow project.',
					);
				}
				const event = server.events?.find(({ name }) => name === eventName);
				if (!event) {
					throw new UserError(
						'The MCP server does not publish this event. Choose a published event.',
					);
				}
				const id = await this.events.append(
					{
						serverId: server.id,
						eventTypeId: event.id,
						name: event.name,
						data,
						workflowId: workflow.id && workflow.id !== '__EMPTY__' ? workflow.id : null,
						executionId: context.executionId ?? null,
					},
					ctx,
				);
				const warnings = filterWarnings(event, data);
				return {
					eventId: String(id),
					eventName: event.name,
					serverId: server.id,
					...(warnings.length && { warnings }),
				};
			},
			{ subKey },
		);
	}
}
