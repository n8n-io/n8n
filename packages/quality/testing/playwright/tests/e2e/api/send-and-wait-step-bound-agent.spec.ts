import flatted from 'flatted';
import type { ProxyServer } from 'n8n-containers/services/proxy';
import type { IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { test as base, expect } from '../../../fixtures/base';
import { setupSlack } from '../../../helpers/slack';
import type { ApiHelpers } from '../../../services/api-helper';
import type { CredentialResponse } from '../../../services/credential-api-helper';
import { parseBody } from '../../../utils/log-streaming-sink';
import {
	BROWSER,
	request,
	expectNoActionPage,
	startAndReadButtons,
} from './send-and-wait-step-bound';

// Manual -> Capture Resume URL -> AI Agent -> After. The agent uses the Calculator
// through the Slack approval tool.
const AGENT_WORKFLOW_FILE = 'send-and-wait-step-bound-agent.json';

const FINAL_ANSWER = 'The agent is done.';

interface AnthropicMessagesRequest {
	messages?: Array<{ content?: string | Array<{ type?: string; content?: unknown }> }>;
}

function anthropicMessage(content: object[], stopReason: string) {
	return {
		statusCode: 200,
		headers: { 'Content-Type': ['application/json'] },
		body: JSON.stringify({
			id: `msg_${crypto.randomUUID().slice(0, 8)}`,
			type: 'message',
			role: 'assistant',
			model: 'claude-sonnet-5-5',
			content,
			stop_reason: stopReason,
			stop_sequence: null,
			usage: { input_tokens: 10, output_tokens: 5 },
		}),
	};
}

/** Mocks the model. The request body tells the two rounds apart, not their order. */
async function mockModel(proxy: ProxyServer) {
	// Without a tool result, the model calls the Calculator through the approval tool.
	await proxy.createExpectation({
		httpRequest: {
			method: 'POST',
			path: '/v1/messages',
			// eslint-disable-next-line id-denylist -- `string` is MockServer's body matcher field name
			body: { type: 'STRING', string: '"tool_result"', subString: true, not: true },
		},
		httpResponse: anthropicMessage(
			[
				{
					type: 'tool_use',
					id: 'toolu_calculator',
					name: 'Calculator',
					input: { toolParameters: { input: '6*7' }, hitlParameters: {} },
				},
			],
			'tool_use',
		),
	});
	// With a tool result (the Calculator result or the denial), the model gives the final answer.
	await proxy.createExpectation({
		httpRequest: {
			method: 'POST',
			path: '/v1/messages',
			// eslint-disable-next-line id-denylist -- `string` is MockServer's body matcher field name
			body: { type: 'STRING', string: '"tool_result"', subString: true },
		},
		httpResponse: anthropicMessage([{ type: 'text', text: FINAL_ANSWER }], 'end_turn'),
	});
}

const test = base.extend<{ modelCredential: CredentialResponse }>({
	modelCredential: async ({ api, services }, use) => {
		const { client, internalUrl } = services.mockServer;
		await client.clearAllExpectations();
		await mockModel(client);
		const credential = await api.credentials.createCredential({
			name: `Anthropic ${nanoid()}`,
			type: 'anthropicApi',
			data: { apiKey: 'test-key', url: internalUrl },
		});
		try {
			await use(credential);
		} finally {
			await api.credentials.deleteCredential(credential.id);
		}
	},
});

function agentWorkflow(credential: CredentialResponse) {
	return {
		workflowFile: AGENT_WORKFLOW_FILE,
		transform: (workflow: Partial<IWorkflowBase>) => {
			const model = workflow.nodes?.find((node) => node.name === 'Anthropic Chat Model');
			model!.credentials = { anthropicApi: { id: credential.id, name: credential.name } };
			return workflow;
		},
	};
}

/**
 * Returns the text of the tool results that the agent sent to the model. Fails when there
 * are no tool results, so that the negative checks do not pass with nothing to compare.
 */
async function toolResults(proxy: ProxyServer) {
	const requests = (await proxy.getAllRequestsMade()).filter(
		(request) => request.httpRequest?.path === '/v1/messages',
	);
	const results = requests
		.flatMap(
			(request) =>
				(parseBody(request.httpRequest?.body) as AnthropicMessagesRequest | undefined)?.messages ??
				[],
		)
		.flatMap((message) => (Array.isArray(message.content) ? message.content : []))
		.filter((block) => block.type === 'tool_result')
		.map((block) =>
			typeof block.content === 'string' ? block.content : JSON.stringify(block.content),
		)
		.join('\n');
	expect(results).not.toBe('');
	return results;
}

async function agentRunAfterResume(api: ApiHelpers, executionId: string) {
	const execution = await api.workflows.waitForExecutionById(executionId);
	expect(execution.status).toBe('success');
	const { runData } = flatted.parse(execution.data).resultData;
	expect(runData.After).toHaveLength(1);
	return {
		output: runData.After[0].data.main[0][0].json.output,
		calculatorRuns: runData.Calculator?.length ?? 0,
	};
}

// Gym handles Slack. The model endpoint must expose tool_result request bodies.
test.use({ capability: 'gym-with-mock-server' });

test.describe(
	'Send and wait approval for an agent tool',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	() => {
		test('should run the gated tool and give its result to the agent after the approve link @engine:v2', async ({
			api,
			modelCredential,
			services,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { executionId, approvePath } = await startAndReadButtons(
				api,
				slack,
				agentWorkflow(modelCredential),
			);

			expect(await request(api, approvePath)).toBe(200);
			expect((await agentRunAfterResume(api, executionId)).output).toContain(FINAL_ANSWER);
			const results = await toolResults(services.mockServer.client);
			expect(results).toContain('42');
			expect(results).not.toContain('User rejected');

			await expectNoActionPage(api, approvePath);
			expect((await agentRunAfterResume(api, executionId)).output).toContain(FINAL_ANSWER);
		});

		test('should not run the gated tool and tell the agent after the reject link @engine:v2', async ({
			api,
			modelCredential,
			services,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { executionId, approvePath, rejectPath } = await startAndReadButtons(
				api,
				slack,
				agentWorkflow(modelCredential),
			);

			expect(await request(api, rejectPath!)).toBe(200);
			const { output, calculatorRuns } = await agentRunAfterResume(api, executionId);
			expect(output).toContain(FINAL_ANSWER);
			expect(calculatorRuns).toBe(0);
			const results = await toolResults(services.mockServer.client);
			expect(results).toContain('User rejected the tool call to Calculator');
			expect(results).not.toContain('42');

			await expectNoActionPage(api, approvePath);
		});

		test('should refuse the execution resume URL while the approval step of an agent waits @engine:v2-only', async ({
			api,
			services,
			modelCredential,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { executionId, approvePath } = await startAndReadButtons(
				api,
				slack,
				agentWorkflow(modelCredential),
			);
			const { data } = await api.workflows.getExecution(executionId);
			const resumeUrl = new URL(
				flatted.parse(data).resultData.runData['Capture Resume URL'][0].data.main[0][0].json
					.resumeUrl,
			);

			const refused = await api.webhooks.trigger(`${resumeUrl.pathname}${resumeUrl.search}`, {
				headers: BROWSER,
				maxNotFoundRetries: 0,
			});
			expect(refused.status()).toBe(409);
			expect(await refused.text()).toContain('step_bound_only');

			expect(await request(api, approvePath)).toBe(200);
			expect((await agentRunAfterResume(api, executionId)).output).toContain(FINAL_ANSWER);
		});
	},
);
