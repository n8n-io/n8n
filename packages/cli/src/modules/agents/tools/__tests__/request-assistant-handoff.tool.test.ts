import {
	createRequestAssistantHandoffTool,
	REQUEST_ASSISTANT_HANDOFF_TOOL_NAME,
} from '../request-assistant-handoff.tool';

describe('createRequestAssistantHandoffTool', () => {
	it('builds a tool with the correct name', () => {
		const tool = createRequestAssistantHandoffTool().build();
		expect(tool.name).toBe(REQUEST_ASSISTANT_HANDOFF_TOOL_NAME);
	});

	it('acknowledges the offer without side effects', async () => {
		const tool = createRequestAssistantHandoffTool().build();
		const result = await tool.handler!(
			{ reason: 'The user wants a new workflow' },
			{ parentTelemetry: undefined },
		);
		expect(result).toEqual({ offered: true });
	});
});
