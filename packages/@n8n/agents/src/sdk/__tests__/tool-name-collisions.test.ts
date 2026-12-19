import type { LanguageModel } from 'ai';
import { z } from 'zod/v3';

import {
	createDelegateSubAgentTool,
	DELEGATE_SUB_AGENT_TOOL_NAME,
} from '../../runtime/tools/delegate-sub-agent-tool';
import { isSdkOwnedBuiltInTool } from '../../runtime/tools/sdk-owned-tool';
import { createWriteTodosTool, WRITE_TODOS_TOOL_NAME } from '../../runtime/tools/write-todos-tool';
import { Agent } from '../agent';
import { Tool } from '../tool';

function makeCustomTool(name: string) {
	return new Tool(name)
		.description('Custom tool')
		.input(z.object({}))
		.handler(async () => await Promise.resolve({ ok: true }))
		.build();
}

function makeAgent() {
	return new Agent('parent').model('openai', 'gpt-4o-mini').instructions('Test agent.');
}

describe('SDK reserved built-in tool names', () => {
	it.each([DELEGATE_SUB_AGENT_TOOL_NAME, WRITE_TODOS_TOOL_NAME])(
		'rejects a custom static tool named %s',
		(toolName) => {
			expect(() => makeAgent().tool(makeCustomTool(toolName))).toThrow(
				`Tool name "${toolName}" is reserved for SDK built-in tools`,
			);
		},
	);

	it.each([DELEGATE_SUB_AGENT_TOOL_NAME, WRITE_TODOS_TOOL_NAME])(
		'rejects a deferred tool named %s',
		(toolName) => {
			expect(() => makeAgent().deferredTool(makeCustomTool(toolName))).toThrow(
				`Tool name "${toolName}" is reserved for SDK built-in tools`,
			);
		},
	);

	it('allows official SDK built-in tools to be registered', () => {
		const agent = makeAgent().tool(createDelegateSubAgentTool()).tool(createWriteTodosTool());

		expect(agent.declaredTools.map((tool) => tool.name)).toEqual([
			DELEGATE_SUB_AGENT_TOOL_NAME,
			WRITE_TODOS_TOOL_NAME,
		]);
		expect(agent.declaredTools.every((tool) => isSdkOwnedBuiltInTool(tool))).toBe(true);
	});

	it('allows a delegate tool renamed to a non-reserved name', () => {
		const agent = makeAgent().tool(createDelegateSubAgentTool({ name: 'agent' }));

		expect(agent.declaredTools.map((tool) => tool.name)).toEqual(['agent']);
	});

	it('rejects a delegate tool renamed to another reserved built-in name', () => {
		expect(() =>
			makeAgent().tool(createDelegateSubAgentTool({ name: WRITE_TODOS_TOOL_NAME })),
		).toThrow(`Tool name "${WRITE_TODOS_TOOL_NAME}" is reserved for SDK built-in tools`);
	});
});

describe('static tool name collisions', () => {
	const fakeModel = { doGenerate: vi.fn() } as unknown as LanguageModel;

	// A host attaches its built-in tools next to the user's tools. Two tools with one name
	// never reach the model: the build refuses them, so neither can shadow the other.
	it('rejects two static tools with one name when the agent builds', async () => {
		const agent = new Agent('collision')
			.model(fakeModel)
			.instructions('Test agent.')
			.tool(makeCustomTool('find_file'))
			.tool(makeCustomTool('find_file'));

		await expect(agent.generate('test')).rejects.toThrow(
			'Static tool name collision — the following tool names resolve to duplicates: find_file',
		);
	});
});
