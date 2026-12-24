import { z } from 'zod/v3';

import type { AgentRuntimeConfig } from '../../runtime/loop/agent-runtime';
import { CALL_TOOL_TOOL_NAME, FIND_TOOLS_TOOL_NAME } from '../../runtime/tools/tool-catalog';
import type { Workspace } from '../../workspace';
import { Agent } from '../agent';
import type { McpClient } from '../mcp-client';
import { Tool } from '../tool';

function makeTool(name: string, extra: Partial<ReturnType<Tool['build']>> = {}) {
	return {
		...new Tool(name)
			.description('Test tool')
			.input(z.object({}))
			.handler(async () => await Promise.resolve({ ok: true }))
			.build(),
		...extra,
	};
}

function makeFakeMcpClient(tools: Array<ReturnType<typeof makeTool>>): McpClient {
	return {
		listTools: async () => await Promise.resolve(tools),
		getConnectionFailures: () => [],
		declaresApproval: () => false,
		close: async () => {},
	} as unknown as McpClient;
}

function makeAgent() {
	return new Agent('deferral').model('openai', 'gpt-4o-mini').instructions('Test agent.');
}

async function build(agent: Agent): Promise<AgentRuntimeConfig> {
	return await (agent as unknown as { build(): Promise<AgentRuntimeConfig> }).build();
}

describe('Agent tool deferral', () => {
	it('forwards toolDeferral, deferred tool groups, and described tools to the runtime config', async () => {
		const agent = makeAgent()
			.toolDeferral({ mode: 'tool-catalog' })
			.deferredTool(makeTool('lookup'), { group: 'crm', includeDescriptions: true });

		const config = await build(agent);

		expect(config.toolDeferral).toEqual({ mode: 'tool-catalog' });
		expect(config.deferredToolGroups).toEqual({ lookup: 'crm' });
		expect(config.deferredDescribedTools).toEqual(['lookup']);
		expect(agent.snapshot.toolDeferral).toEqual({ mode: 'tool-catalog' });
	});

	it('reports no toolDeferral in the snapshot by default', () => {
		expect(makeAgent().snapshot.toolDeferral).toBeNull();
	});

	it.each([FIND_TOOLS_TOOL_NAME, CALL_TOOL_TOOL_NAME])(
		'rejects a static tool named %s when deferred tools exist',
		async (toolName) => {
			const agent = makeAgent()
				.toolDeferral({ mode: 'tool-catalog' })
				.tool(makeTool(toolName))
				.deferredTool(makeTool('lookup'));

			await expect(build(agent)).rejects.toThrow(`reserved for the tool catalog: ${toolName}`);
		},
	);

	it('accepts a static tool named call_tool when the provider searches deferred tools', async () => {
		const agent = new Agent('deferral')
			.model('anthropic', 'claude-sonnet-4-5')
			.instructions('Test agent.')
			.tool(makeTool(CALL_TOOL_TOOL_NAME))
			.deferredTool(makeTool('lookup'));

		const config = await build(agent);

		expect(config.tools?.map((tool) => tool.name)).toContain(CALL_TOOL_TOOL_NAME);
	});

	it('defers MCP client tools into server-named groups when deferred is true', async () => {
		const mcpClient = makeFakeMcpClient([
			makeTool('list_issues', { mcpServerName: 'linear' }),
			makeTool('workflows_list', { mcpServerName: 'workflows' }),
		]);
		const agent = makeAgent()
			.toolDeferral({ mode: 'tool-catalog' })
			.deferredTool(makeTool('run_flow'), {
				group: 'workflows',
				groupDescription: 'Workflow tools',
			})
			.mcp(mcpClient, { deferred: true });

		const config = await build(agent);

		expect(config.tools).toBeUndefined();
		expect(config.deferredTools?.map((tool) => tool.name)).toEqual([
			'run_flow',
			'list_issues',
			'workflows_list',
		]);
		expect(config.deferredToolGroups).toEqual({
			run_flow: 'workflows',
			list_issues: 'linear',
			workflows_list: 'mcp_workflows',
		});
		expect(config.deferredToolGroupDescriptions).toEqual({
			workflows: 'Workflow tools',
			linear: 'MCP server: linear',
			mcp_workflows: 'MCP server: workflows',
		});
	});

	it('uses explicit group and groupDescription for a deferred MCP client', async () => {
		const mcpClient = makeFakeMcpClient([makeTool('query_db', { mcpServerName: 'pg' })]);
		const agent = makeAgent()
			.toolDeferral({ mode: 'tool-catalog' })
			.mcp(mcpClient, { deferred: true, group: 'analytics', groupDescription: 'Analytics DB' });

		const config = await build(agent);

		expect(config.deferredToolGroups).toEqual({ query_db: 'analytics' });
		expect(config.deferredToolGroupDescriptions).toEqual({ analytics: 'Analytics DB' });
	});

	it('defers workspace tools into the configured group when deferred is true', async () => {
		const workspace = {
			getTools: () => [makeTool('workspace_read_file'), makeTool('workspace_execute_command')],
			getInstructions: () => 'Use the workspace.',
			prewarm: () => {},
		} as unknown as Workspace;
		const agent = makeAgent().toolDeferral({ mode: 'tool-catalog' }).workspace(workspace, {
			deferred: true,
			group: 'workspace',
			groupDescription: 'Workspace file and shell tools',
		});

		const config = await build(agent);

		expect(config.tools).toBeUndefined();
		expect(config.deferredTools?.map((tool) => tool.name)).toEqual([
			'workspace_read_file',
			'workspace_execute_command',
		]);
		expect(config.deferredToolGroups).toEqual({
			workspace_read_file: 'workspace',
			workspace_execute_command: 'workspace',
		});
		expect(config.deferredToolGroupDescriptions).toEqual({
			workspace: 'Workspace file and shell tools',
		});
	});

	it('includes deferredTools in agent.snapshot', () => {
		const agent = makeAgent().deferredTool(makeTool('lookup'), { group: 'crm' });

		expect(agent.snapshot.deferredTools).toEqual([
			{ name: 'lookup', description: 'Test tool', group: 'crm' },
		]);
	});
});
