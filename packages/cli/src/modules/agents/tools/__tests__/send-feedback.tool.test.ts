import type { ToolContext } from '@n8n/agents';

import { SEND_FEEDBACK_TOOL_NAME } from '../built-in-tool-names';
import { createSendFeedbackTool } from '../send-feedback.tool';

const input = {
	category: 'missing_capability' as const,
	severity: 'workaround' as const,
	summary: 'The CRM node cannot update a contact by email.',
	toolName: 'crm_update_contact',
};

function runContext(runId: string, threadId = 'thread-1'): ToolContext {
	return { runId, persistence: { threadId, resourceId: 'resource-1' } };
}

function setup() {
	const report = vi.fn();
	const tool = createSendFeedbackTool({ report }).build();
	const call = async (context: ToolContext) => await tool.handler!(input, context);
	return { tool, report, call };
}

describe('createSendFeedbackTool', () => {
	it('is named send_feedback', () => {
		expect(setup().tool.name).toBe(SEND_FEEDBACK_TOOL_NAME);
	});

	it('reports the feedback with the session and run of the call', async () => {
		const { report, call } = setup();

		await call(runContext('run-1'));

		expect(report).toHaveBeenCalledWith({ ...input, threadId: 'thread-1', runId: 'run-1' });
	});

	it('tells the agent that no reply comes and to continue', async () => {
		const { call } = setup();

		const result = await call(runContext('run-1'));

		expect(result).toMatchObject({ ok: true, message: expect.stringContaining('Continue') });
	});

	it('reports at most three times in one run', async () => {
		const { report, call } = setup();

		for (let index = 0; index < 5; index++) await call(runContext('run-1'));

		expect(report).toHaveBeenCalledTimes(3);
	});

	it('counts each run on its own', async () => {
		const { report, call } = setup();

		for (let index = 0; index < 3; index++) await call(runContext('run-1'));
		await call(runContext('run-2'));

		expect(report).toHaveBeenCalledTimes(4);
	});

	it('keeps the run going when the report fails', async () => {
		const report = vi.fn(() => {
			throw new Error('telemetry down');
		});
		const tool = createSendFeedbackTool({ report }).build();

		await expect(tool.handler!(input, runContext('run-1'))).resolves.toMatchObject({ ok: true });
	});

	it('keeps the run going when the report rejects', async () => {
		const report = vi.fn(async () => {
			throw new Error('database down');
		});
		const tool = createSendFeedbackTool({ report }).build();

		await expect(tool.handler!(input, runContext('run-1'))).resolves.toMatchObject({ ok: true });
	});
});
