import { consumeAgentPreviewHandoff, stashAgentPreviewHandoff } from '../agentPreviewHandoff';

describe('agentPreviewHandoff', () => {
	beforeEach(() => {
		sessionStorage.clear();
	});

	it('hands the message over once', () => {
		stashAgentPreviewHandoff('project-1', 'agent-1', 'Reply to the ticket');

		expect(consumeAgentPreviewHandoff('project-1', 'agent-1')).toBe('Reply to the ticket');
		expect(consumeAgentPreviewHandoff('project-1', 'agent-1')).toBeUndefined();
	});

	it('keeps a message for the agent it was meant for', () => {
		stashAgentPreviewHandoff('project-1', 'agent-1', 'Reply to the ticket');

		expect(consumeAgentPreviewHandoff('project-1', 'agent-2')).toBeUndefined();
		expect(consumeAgentPreviewHandoff('project-1', 'agent-1')).toBe('Reply to the ticket');
	});

	it('ignores a blank message', () => {
		stashAgentPreviewHandoff('project-1', 'agent-1', '   ');

		expect(consumeAgentPreviewHandoff('project-1', 'agent-1')).toBeUndefined();
	});
});
