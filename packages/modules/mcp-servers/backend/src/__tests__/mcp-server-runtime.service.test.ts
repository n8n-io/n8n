import { InMemoryTransport, type JSONRPCResponse } from '@modelcontextprotocol/server';
import type { EventService } from '@n8n/backend-services';
import type { ResourceAdmission } from '@n8n/inbound-auth';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import type { McpServerRunCap } from '../services/mcp-server-run-cap.service';
import {
	McpServerRuntimeService,
	type McpServerCaller,
} from '../services/mcp-server-runtime.service';
import { mockMcpServerPorts } from './test-utils/ports';

const SERVER = mock<McpServer>({
	id: 'server-1',
	projectId: 'project-1',
	name: 'Team tools',
	description: undefined,
});

const WORKFLOW_TOOL = mock<McpServerTool>({
	id: 'tool-1',
	serverId: SERVER.id,
	kind: 'workflow',
	targetId: 'workflow-1',
	toolName: 'who_called',
	toolData: null,
});

const CALLER: McpServerCaller = {
	userId: 'user-1',
	email: 'maya@example.com',
	firstName: 'Maya',
	lastName: 'Lind',
	clientId: 'claude-code-client',
};

function setup() {
	const resources = mock<McpServerProtectedResource>();
	const admission = mock<ResourceAdmission>();
	const tools = mock<McpServerToolRepository>();
	const { workflows, clients, agents } = mockMcpServerPorts();
	const runCap = mock<McpServerRunCap>();
	const events = mock<EventService>();

	tools.findByName.mockResolvedValue(WORKFLOW_TOOL);
	runCap.tryAcquire.mockReturnValue(vi.fn());

	const service = new McpServerRuntimeService(
		resources,
		admission,
		tools,
		workflows,
		clients,
		runCap,
		events,
		agents,
	);

	return { service, workflows, clients, events };
}

async function sendCallTool(
	service: McpServerRuntimeService,
	caller: McpServerCaller,
	args: Record<string, unknown> = {},
): Promise<JSONRPCResponse> {
	const mcp = await service.createServer(SERVER, caller);
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await mcp.connect(serverTransport);

	const responsePromise = new Promise<JSONRPCResponse>((resolve, reject) => {
		clientTransport.onmessage = (message) => {
			if ('id' in message && message.id === 1) {
				resolve(message as JSONRPCResponse);
			}
		};
		clientTransport.onerror = reject;
	});

	await clientTransport.start();
	await clientTransport.send({
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: { name: WORKFLOW_TOOL.toolName, arguments: args },
	});

	try {
		return await responsePromise;
	} finally {
		await mcp.close();
		await clientTransport.close();
	}
}

describe('McpServerRuntimeService', () => {
	it('extracts user identity and client id from the security context', () => {
		const { service } = setup();
		const context = mock<SecurityContext>({
			subject: {
				id: 'user-1',
				email: 'maya@example.com',
				firstName: 'Maya',
				lastName: 'Lind',
			},
			clientId: 'claude-code-client',
		});

		expect(service.callerOf(context)).toEqual(CALLER);
	});

	it('passes the resolved caller to the workflow tool port', async () => {
		const { service, workflows, clients, events } = setup();
		clients.getName.mockResolvedValue('Claude Code');
		workflows.run.mockResolvedValue({
			executionId: 'exec-1',
			finished: Promise.resolve(),
			status: 'success',
			output: [{ ok: true }],
		});

		await sendCallTool(service, CALLER, { note: 'hello' });

		expect(workflows.run).toHaveBeenCalledWith(
			SERVER.projectId,
			WORKFLOW_TOOL.targetId,
			{ note: 'hello' },
			{
				waitMs: 50_000,
				caller: {
					user: {
						id: 'user-1',
						email: 'maya@example.com',
						firstName: 'Maya',
						lastName: 'Lind',
					},
					client: {
						id: 'claude-code-client',
						name: 'Claude Code',
					},
				},
			},
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({
				serverId: SERVER.id,
				userId: 'user-1',
				clientName: 'Claude Code',
				toolKind: 'workflow',
				status: 'success',
			}),
		);
	});

	it('continues with a null client name when the OAuth client name lookup fails', async () => {
		const { service, workflows, clients, events } = setup();
		clients.getName.mockRejectedValue(new Error('lookup failed'));
		workflows.run.mockResolvedValue({
			executionId: 'exec-1',
			finished: Promise.resolve(),
			status: 'success',
			output: [{ ok: true }],
		});

		await sendCallTool(service, CALLER);

		expect(workflows.run).toHaveBeenCalledWith(
			SERVER.projectId,
			WORKFLOW_TOOL.targetId,
			{},
			expect.objectContaining({
				caller: expect.objectContaining({
					client: { id: 'claude-code-client', name: null },
				}),
			}),
		);
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ clientName: 'unknown', status: 'success' }),
		);
	});

	it('excludes OAuth client name lookup time from durationMs', async () => {
		const { service, workflows, clients, events } = setup();
		let now = 1_000;
		const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
		clients.getName.mockImplementation(async () => {
			now += 500;
			return 'Claude Code';
		});
		workflows.run.mockImplementation(async () => {
			now += 120;
			return {
				executionId: 'exec-1',
				finished: Promise.resolve(),
				status: 'success',
				output: [{ ok: true }],
			};
		});

		try {
			await sendCallTool(service, CALLER);
		} finally {
			dateNowSpy.mockRestore();
		}

		expect(events.emit).toHaveBeenCalledWith(
			'mcp-server-tool-called',
			expect.objectContaining({ durationMs: 120 }),
		);
	});
});
