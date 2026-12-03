import { executeTool } from '../../__tests__/tool-test-utils';
import { createSuggestAgentHandoffTool } from '../suggest-agent-handoff.tool';

function setup(agents: unknown[]) {
	const reader = { lookup: vi.fn().mockResolvedValue({ agents }) };
	return { reader, tool: createSuggestAgentHandoffTool({ reader }) };
}

describe('suggest-agent-handoff tool', () => {
	it('names the Agent from the project list, not from the model', async () => {
		const { reader, tool } = setup([{ agentId: 'agent-1', name: 'Support Agent' }]);

		const output = await executeTool(tool, { agentId: 'agent-1', message: 'Reply to the ticket' });

		expect(reader.lookup).toHaveBeenCalledWith({ type: 'agents' });
		expect(output).toEqual({
			suggested: true,
			agentId: 'agent-1',
			agentName: 'Support Agent',
			message: 'Reply to the ticket',
		});
	});

	it('refuses an Agent the user cannot read in this project', async () => {
		const { tool } = setup([{ agentId: 'agent-1', name: 'Support Agent' }]);

		const output = await executeTool<{ suggested: boolean; error?: string }>(tool, {
			agentId: 'made-up',
			message: 'Reply to the ticket',
		});

		expect(output.suggested).toBe(false);
		expect(output.error).toContain('No Agent');
	});
});
