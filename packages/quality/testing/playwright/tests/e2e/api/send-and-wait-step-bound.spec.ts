import flatted from 'flatted';
import type { ProxyServer } from 'n8n-containers/services/proxy';
import type { IWorkflowBase } from 'n8n-workflow';

import { test, expect } from '../../../fixtures/base';
import type { ApiHelpers } from '../../../services/api-helper';
import { parseBody } from '../../../utils/log-streaming-sink';

// Manual -> Capture Resume URL -> Slack (send and wait for approval) -> After
const WORKFLOW_FILE = 'send-and-wait-step-bound.json';

// Manual -> Capture Resume URL -> AI Agent -> After. The agent uses the Calculator
// through the Slack approval tool.
const AGENT_WORKFLOW_FILE = 'send-and-wait-step-bound-agent.json';

const FINAL_ANSWER = 'The agent is done.';

// An approval link answers a bot with an empty 200 and does not resume.
const BROWSER = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0 Safari/537.36' };

interface SlackButton {
	type: string;
	url?: string;
}

interface AnthropicMessagesRequest {
	messages?: Array<{ content?: string | Array<{ type?: string; content?: unknown }> }>;
}

test.use({ capability: 'proxy' });

async function start(
	api: ApiHelpers,
	proxy: ProxyServer,
	{
		workflowFile = WORKFLOW_FILE,
		slackDelayMs = 0,
		transform = (workflow) => workflow,
	}: {
		workflowFile?: string;
		slackDelayMs?: number;
		transform?: (workflow: Partial<IWorkflowBase>) => Partial<IWorkflowBase>;
	} = {},
) {
	await proxy.createExpectation({
		httpRequest: { method: 'POST', path: '/api/chat.postMessage' },
		httpResponse: {
			statusCode: 200,
			headers: { 'Content-Type': ['application/json'] },
			body: JSON.stringify({ ok: true, channel: 'C12345678', ts: '1234567890.123456' }),
			delay: { timeUnit: 'MILLISECONDS', value: slackDelayMs },
		},
	});
	const credential = await api.credentials.createCredential({
		name: `Slack ${crypto.randomUUID().slice(0, 8)}`,
		type: 'slackApi',
		data: { accessToken: 'xoxb-fake-token-for-testing' },
	});
	const { workflowId } = await api.workflows.importWorkflowFromFile(workflowFile, {
		transform: (workflow) => {
			const slack = workflow.nodes?.find((node) => node.name === 'Slack');
			slack!.credentials = { slackApi: { id: credential.id, name: credential.name } };
			return transform(workflow);
		},
	});
	const { executionId } = await api.workflows.runManually(workflowId, 'Manual');
	return { workflowId, executionId };
}

/** Returns the paths of the buttons in the Slack message as soon as the node sends it. */
async function readButtons(proxy: ProxyServer) {
	let urls: string[] = [];
	await expect
		.poll(
			async () => {
				const [message] = await proxy.getReceivedRequests('/api/chat.postMessage');
				const body = message?.body as { blocks: Array<{ elements?: SlackButton[] }> };
				urls = (body?.blocks ?? []).flatMap((b) => b.elements ?? []).flatMap((e) => e.url ?? []);
				return urls.length;
			},
			{ intervals: [50] },
		)
		.toBeGreaterThan(0);

	const pathOf = (approved: boolean) => {
		const url = new URL(urls.find((u) => u.includes(`approved=${approved}`))!);
		return `${url.pathname}${url.search}`;
	};
	return { approvePath: pathOf(true), rejectPath: urls.length > 1 ? pathOf(false) : undefined };
}

async function startAndReadButtons(...args: Parameters<typeof start>) {
	const { workflowId, executionId } = await start(...args);
	await args[0].workflows.waitForWorkflowStatus(workflowId, 'waiting');
	return { workflowId, executionId, ...(await readButtons(args[1])) };
}

async function request(api: ApiHelpers, path: string) {
	const response = await api.webhooks.trigger(path, { headers: BROWSER, maxNotFoundRetries: 0 });
	return response.status();
}

async function submit(api: ApiHelpers, path: string, value: string) {
	const response = await api.webhooks.trigger(path, {
		method: 'POST',
		headers: BROWSER,
		multipart: { 'field-0': value },
		maxNotFoundRetries: 0,
	});
	return response.status();
}

async function expectNoActionPage(api: ApiHelpers, path: string, answer?: string) {
	const response = await api.webhooks.trigger(path, {
		headers: BROWSER,
		maxNotFoundRetries: 0,
		...(answer !== undefined && { method: 'POST', multipart: { 'field-0': answer } }),
	});
	expect(response.status()).toBe(200);
	expect(await response.text()).toContain('No action required');
}

async function statusAndAfterRuns(api: ApiHelpers, executionId: string) {
	const { status, data } = await api.workflows.getExecution(executionId);
	return { status, afterRuns: flatted.parse(data).resultData.runData.After?.length };
}

async function responseAfterResume(api: ApiHelpers, executionId: string) {
	const execution = await api.workflows.waitForExecutionById(executionId);
	expect(execution.status).toBe('success');
	const { runData } = flatted.parse(execution.data).resultData;
	expect(runData.After).toHaveLength(1);
	return runData.Slack[0].data.main[0][0].json.data;
}

async function approvedAfterResume(api: ApiHelpers, executionId: string) {
	return (await responseAfterResume(api, executionId)).approved;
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

async function startAgentAndReadButtons(api: ApiHelpers, proxy: ProxyServer) {
	await mockModel(proxy);
	const credential = await api.credentials.createCredential({
		name: `Anthropic ${crypto.randomUUID().slice(0, 8)}`,
		type: 'anthropicApi',
		data: { apiKey: 'test-key' },
	});
	return await startAndReadButtons(api, proxy, {
		workflowFile: AGENT_WORKFLOW_FILE,
		transform: (workflow) => {
			const model = workflow.nodes?.find((node) => node.name === 'Anthropic Chat Model');
			model!.credentials = { anthropicApi: { id: credential.id, name: credential.name } };
			return workflow;
		},
	});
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

/** Changes one character in the middle of the token. */
function forge(path: string) {
	const url = new URL(path, 'http://n8n');
	const token = url.searchParams.get('signature')!;
	const at = Math.floor(token.length / 2);
	const swapped = token[at] === 'A' ? 'B' : 'A';
	url.searchParams.set('signature', `${token.slice(0, at)}${swapped}${token.slice(at + 1)}`);
	return `${url.pathname}${url.search}`;
}

test.describe(
	'Send and wait resume links',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	() => {
		test.beforeEach(async ({ services }) => {
			await services.proxy.clearAllExpectations();
		});

		test('should resume on the link of a single approve button @engine:v2', async ({
			api,
			services,
		}) => {
			const { executionId, approvePath, rejectPath } = await startAndReadButtons(
				api,
				services.proxy,
				{
					transform: (workflow) => {
						const slack = workflow.nodes?.find((node) => node.name === 'Slack');
						slack!.parameters.approvalOptions = { values: { approvalType: 'single' } };
						return workflow;
					},
				},
			);
			expect(rejectPath).toBeUndefined();

			expect(await request(api, approvePath)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
		});

		test('should resume on the reject link and ignore the approve link after it @engine:v2', async ({
			api,
			services,
		}) => {
			const { executionId, approvePath, rejectPath } = await startAndReadButtons(
				api,
				services.proxy,
			);

			expect(await request(api, rejectPath!)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(false);

			await expectNoActionPage(api, approvePath);
			expect(await approvedAfterResume(api, executionId)).toBe(false);
		});

		test('should show the no-action page for a spent link while the run waits further on @engine:v2', async ({
			api,
			services,
		}) => {
			const { executionId, approvePath, rejectPath } = await startAndReadButtons(
				api,
				services.proxy,
				{
					transform: (workflow) => {
						workflow.nodes!.push({
							id: 'wait',
							name: 'Wait',
							type: 'n8n-nodes-base.wait',
							typeVersion: 1.1,
							position: [800, 0],
							parameters: { resume: 'webhook', options: {} },
							webhookId: crypto.randomUUID(),
						});
						workflow.connections!.After = { main: [[{ node: 'Wait', type: 'main', index: 0 }]] };
						return workflow;
					},
				},
			);

			expect(await request(api, rejectPath!)).toBe(200);
			await expect
				.poll(async () => await statusAndAfterRuns(api, executionId))
				.toEqual({ status: 'waiting', afterRuns: 1 });

			await expectNoActionPage(api, approvePath);
			expect(await statusAndAfterRuns(api, executionId)).toEqual({
				status: 'waiting',
				afterRuns: 1,
			});
		});

		test('should refuse a changed link, then resume once on the sent link @engine:v2', async ({
			api,
			services,
		}) => {
			const { workflowId, executionId, approvePath, rejectPath } = await startAndReadButtons(
				api,
				services.proxy,
			);
			const rejectToken = new URL(rejectPath!, 'http://n8n').searchParams.get('signature')!;
			const [pathOnly, query] = approvePath.split('?');

			expect(await request(api, pathOnly)).toBe(401);
			expect(await request(api, approvePath.replace('approved=true', 'approved=false'))).toBe(401);
			expect(await request(api, `${pathOnly}?extra=1&${query}`)).toBe(401);
			expect(await request(api, forge(approvePath))).toBe(401);
			expect(await request(api, `${pathOnly}?approved=true&signature=${rejectToken}`)).toBe(401);
			await api.workflows.waitForWorkflowStatus(workflowId, 'waiting');

			expect(await request(api, approvePath)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
			await expectNoActionPage(api, approvePath);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
		});

		test('should refuse the execution resume URL while a send-and-wait step waits @engine:v2-only', async ({
			api,
			services,
		}) => {
			const { executionId, approvePath } = await startAndReadButtons(api, services.proxy);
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
			expect(await approvedAfterResume(api, executionId)).toBe(true);
		});

		test('should hold a link that arrives before Slack confirms the message, then resume @engine:v2-only', async ({
			api,
			services,
		}) => {
			// Passes only while DEFAULT_RESUME_HOLD in @n8n/engine (about 1 s) outlasts this delay.
			const { executionId } = await start(api, services.proxy, { slackDelayMs: 600 });
			const { approvePath } = await readButtons(services.proxy);
			expect((await api.workflows.getExecution(executionId)).status).toBe('running');

			expect(await request(api, approvePath)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
		});

		for (const { responseType, field, form, value, response } of [
			{
				responseType: 'freeText',
				field: '<textarea',
				form: {},
				value: 'hello world',
				response: { text: 'hello world' },
			},
			{
				responseType: 'customForm',
				field: 'Answer',
				form: { defineForm: 'fields', formFields: { values: [{ fieldLabel: 'Answer' }] } },
				value: 'forty-two',
				response: { Answer: 'forty-two' },
			},
		]) {
			test(`should show the ${responseType} form on the link and resume on its answer @engine:v2`, async ({
				api,
				services,
			}) => {
				const { executionId, approvePath } = await startAndReadButtons(api, services.proxy, {
					transform: (workflow) => {
						const slack = workflow.nodes?.find((node) => node.name === 'Slack');
						Object.assign(slack!.parameters, { responseType, ...form });
						return workflow;
					},
				});
				const [pathOnly, query] = approvePath.split('?');

				const page = await api.webhooks.trigger(approvePath, {
					headers: BROWSER,
					maxNotFoundRetries: 0,
				});
				expect(page.status()).toBe(200);
				expect(await page.text()).toContain(field);
				expect(await request(api, approvePath.replace('approved=true', 'approved=false'))).toBe(
					401,
				);
				expect(await request(api, `${pathOnly}?extra=1&${query}`)).toBe(401);
				expect((await api.workflows.getExecution(executionId)).status).toBe('waiting');

				expect(await submit(api, approvePath, value)).toBe(200);
				expect(await responseAfterResume(api, executionId)).toMatchObject(response);

				await expectNoActionPage(api, approvePath, 'again');
				await expectNoActionPage(api, approvePath);
				expect(await responseAfterResume(api, executionId)).toMatchObject(response);
			});
		}
	},
);

test.describe(
	'Send and wait approval for an agent tool',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	() => {
		test.beforeEach(async ({ services }) => {
			await services.proxy.clearAllExpectations();
		});

		test('should run the gated tool and give its result to the agent after the approve link @engine:v2', async ({
			api,
			services,
		}) => {
			const { executionId, approvePath } = await startAgentAndReadButtons(api, services.proxy);

			expect(await request(api, approvePath)).toBe(200);
			expect((await agentRunAfterResume(api, executionId)).output).toContain(FINAL_ANSWER);
			const results = await toolResults(services.proxy);
			expect(results).toContain('42');
			expect(results).not.toContain('User rejected');

			await expectNoActionPage(api, approvePath);
			expect((await agentRunAfterResume(api, executionId)).output).toContain(FINAL_ANSWER);
		});

		test('should not run the gated tool and tell the agent after the reject link @engine:v2', async ({
			api,
			services,
		}) => {
			const { executionId, approvePath, rejectPath } = await startAgentAndReadButtons(
				api,
				services.proxy,
			);

			expect(await request(api, rejectPath!)).toBe(200);
			const { output, calculatorRuns } = await agentRunAfterResume(api, executionId);
			expect(output).toContain(FINAL_ANSWER);
			expect(calculatorRuns).toBe(0);
			const results = await toolResults(services.proxy);
			expect(results).toContain('User rejected the tool call to Calculator');
			expect(results).not.toContain('42');

			await expectNoActionPage(api, approvePath);
		});

		test('should refuse the execution resume URL while the approval step of an agent waits @engine:v2-only', async ({
			api,
			services,
		}) => {
			const { executionId, approvePath } = await startAgentAndReadButtons(api, services.proxy);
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
