import type { ApiKeyScope } from '@n8n/permissions';
import { isRecord } from '@n8n/utils/is-record';
import type { ProxyServer } from 'n8n-containers/services/proxy';
import type { IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { expect, test } from '../../../fixtures/base';
import { PublicFormPage } from '../../../pages/PublicFormPage';
import type { ApiHelpers } from '../../../services/api-helper';
import type { ExecutionLimitsApiHelper } from '../../../services/execution-limits-api-helper';
import { TestError } from '../../../Types';
import { deliveredEvents, makeSink } from '../../../utils/log-streaming-sink';
import { makeScheduleTriggerWorkflow } from '../scheduling/schedule-trigger-workflow';

const EXECUTION_LIMIT_SCOPES: ApiKeyScope[] = ['executionLimit:read', 'executionLimit:update'];

const POLL = { timeout: 30_000 };

const UNREACHED_MAX_EXECUTIONS = 1_000_000;

const PROJECT_LIMIT_MESSAGE = 'The execution limit of this project is reached';
const INSTANCE_LIMIT_MESSAGE = 'The execution limit of this instance is reached';

test.use({
	capability: {
		services: ['proxy'],
		env: {
			TEST_ISOLATION: 'execution-limit-enforcement',
		},
	},
});

type WebhookWorkflow = { workflowId: string; path: string };

async function webhookWorkflow(api: ApiHelpers, projectId: string): Promise<WebhookWorkflow> {
	const { workflowId, createdWorkflow, webhookPath } =
		await api.workflows.createWorkflowFromDefinition(
			{
				name: `Execution limit webhook ${nanoid()}`,
				nodes: [
					{
						id: nanoid(),
						name: 'Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2,
						position: [0, 0],
						parameters: { httpMethod: 'GET', path: '' },
					},
					{
						id: nanoid(),
						name: 'Manual',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 200],
						parameters: {},
					},
					{
						id: nanoid(),
						name: 'NoOp',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [200, 100],
						parameters: {},
					},
				],
				connections: {
					Webhook: { main: [[{ node: 'NoOp', type: 'main', index: 0 }]] },
					Manual: { main: [[{ node: 'NoOp', type: 'main', index: 0 }]] },
				},
			},
			{ projectId },
		);
	if (!webhookPath || !createdWorkflow.versionId) {
		throw new TestError('The webhook workflow has no webhook path or version');
	}
	await api.workflows.activateAndWaitForPublication(workflowId, createdWorkflow.versionId);
	return { workflowId, path: `/webhook/${webhookPath}` };
}

// The status has no execution count, and `remaining` is null with no maximum.
// Thus the count comes from a high maximum.
async function countInstanceExecutions(limits: ExecutionLimitsApiHelper): Promise<number> {
	await limits.setInstanceLimit({
		periodUnit: 'month',
		maxExecutions: UNREACHED_MAX_EXECUTIONS,
	});
	const { remaining } = await limits.getInstanceStatus();
	if (remaining === null) {
		throw new TestError('The instance status has no remaining executions');
	}
	return UNREACHED_MAX_EXECUTIONS - remaining;
}

async function callWebhook(api: ApiHelpers, path: string) {
	const response = await api.webhooks.trigger(path);
	const body: unknown = await response.json().catch(() => null);
	return {
		status: response.status(),
		retryAfter: Number(response.headers()['retry-after']),
		body,
	};
}

function refusal(message: string) {
	return {
		status: 429,
		body: { message: expect.stringContaining(message), meta: { code: 'policy_refusal' } },
	};
}

async function auditSink(api: ApiHelpers, proxy: ProxyServer): Promise<string> {
	const { path, url } = await makeSink(proxy);
	await api.createWebhookDestination({ url, subscribedEvents: ['n8n.audit'] });
	return path;
}

async function blockedEvents(proxy: ProxyServer, path: string) {
	const events = await deliveredEvents(proxy, path);
	return events
		.filter((event) => event.eventName === 'n8n.audit.policy.decision.blocked')
		.map((event) => event.payload)
		.filter(isRecord);
}

test.describe(
	'Execution limit enforcement @licensed',
	{ annotation: [{ type: 'owner', description: 'Lifecycle & Governance' }] },
	() => {
		test.describe.configure({ mode: 'default' });

		let mains: ApiHelpers[];
		let limits: ExecutionLimitsApiHelper;

		test.beforeEach(async ({ createApiForMain, mainUrls, services }) => {
			mains = await Promise.all(mainUrls.map(async (_, index) => await createApiForMain(index)));
			for (const main of mains) {
				await main.applyDefaultFeatures();
				await main.enableFeature('executionLimits');
				await main.enableFeature('logStreaming');
				expect(await main.getActiveModules()).toEqual(
					expect.arrayContaining(['execution-limits', 'log-streaming']),
				);
			}
			const [mainZero] = mains;
			const { rawApiKey } = await mainZero.publicApi.createApiKey(
				`Execution limits ${nanoid()}`,
				EXECUTION_LIMIT_SCOPES,
			);
			limits = mainZero.executionLimits.viaPublicApi(rawApiKey);
			await limits.setInstanceLimit({ periodUnit: 'month', maxExecutions: null });
			await mainZero.deleteAllLogStreamingDestinations();
			await services.proxy.clearAllExpectations();
		});

		test('limits one project and leaves the other projects running', async ({ services }) => {
			const [mainZero] = mains;
			const projectA = await mainZero.projects.createProject(`Limited ${nanoid()}`);
			const projectB = await mainZero.projects.createProject(`Free ${nanoid()}`);
			const workflowA = await webhookWorkflow(mainZero, projectA.id);
			const workflowB = await webhookWorkflow(mainZero, projectB.id);
			const sinkPath = await auditSink(mainZero, services.proxy);

			await limits.setProjectLimit(projectA.id, {
				source: 'project',
				periodUnit: 'month',
				maxExecutions: 2,
			});

			await expect
				.poll(async () => await callWebhook(mainZero, workflowA.path), POLL)
				.toMatchObject(refusal(PROJECT_LIMIT_MESSAGE));
			const refused = await callWebhook(mainZero, workflowA.path);
			expect(refused).toMatchObject(refusal(PROJECT_LIMIT_MESSAGE));
			expect(refused.retryAfter).toBeGreaterThan(0);

			const { executionId } = await mainZero.workflows.runManually(workflowA.workflowId, 'Manual');
			expect((await mainZero.workflows.waitForExecutionById(executionId)).status).toBe('success');

			expect((await callWebhook(mainZero, workflowB.path)).status).toBe(200);

			await limits.setProjectLimit(projectA.id, {
				source: 'project',
				periodUnit: 'month',
				maxExecutions: 1000,
			});
			await expect
				.poll(async () => (await callWebhook(mainZero, workflowA.path)).status, POLL)
				.toBe(200);

			await limits.setProjectLimit(projectA.id, {
				source: 'project',
				periodUnit: 'month',
				maxExecutions: 1,
			});
			await expect
				.poll(async () => (await callWebhook(mainZero, workflowA.path)).status, POLL)
				.toBe(429);
			for (const main of mains) {
				await main.disableFeature('executionLimits');
			}
			await expect
				.poll(async () => (await callWebhook(mainZero, workflowA.path)).status, POLL)
				.toBe(200);

			await expect
				.poll(async () => await blockedEvents(services.proxy, sinkPath), POLL)
				.toEqual(
					expect.arrayContaining([
						expect.objectContaining({
							workflowId: workflowA.workflowId,
							projectId: projectA.id,
							point: 'executionAdmission',
							actorType: 'system',
							systemReason: 'execution',
							violations: expect.arrayContaining([
								expect.objectContaining({ kind: 'execution-limit', scope: 'project' }),
							]),
						}),
					]),
				);
		});

		test('holds the project limit across two mains', async ({ mainUrls }) => {
			// eslint-disable-next-line playwright/no-skipped-test -- runtime topology guard, not a disabled test
			test.skip(mainUrls.length < 2, 'requires a multi-main cluster (2+ mains)');

			const [mainZero] = mains;
			const project = await mainZero.projects.createProject(`Multi-main ${nanoid()}`);
			const { path } = await webhookWorkflow(mainZero, project.id);
			await limits.setProjectLimit(project.id, {
				source: 'project',
				periodUnit: 'month',
				maxExecutions: 30,
			});

			let accepted = 0;
			for (let index = 0; index < 30; index++) {
				expect((await callWebhook(mains[index % 2], path)).status).toBe(200);
				accepted++;
			}

			const limitReachedAt = Date.now();
			for (const main of mains) {
				await expect
					.poll(async () => {
						const { status } = await callWebhook(main, path);
						if (status === 200) accepted++;
						return status;
					}, POLL)
					.toBe(429);
			}
			expect(Date.now() - limitReachedAt).toBeLessThanOrEqual(12_000);

			// `remaining` is 0 at the limit. A higher maximum shows how many executions were counted.
			await limits.setProjectLimit(project.id, {
				source: 'project',
				periodUnit: 'month',
				maxExecutions: UNREACHED_MAX_EXECUTIONS,
			});
			await expect
				.poll(async () => (await limits.getProjectStatus(project.id)).policy?.remaining, POLL)
				.toBe(UNREACHED_MAX_EXECUTIONS - accepted);
		});

		test('blocks every team project when the instance is at its limit', async () => {
			const [mainZero] = mains;
			const projectC = await mainZero.projects.createProject(`No policy ${nanoid()}`);
			const projectD = await mainZero.projects.createProject(`No policy ${nanoid()}`);
			const workflowC = await webhookWorkflow(mainZero, projectC.id);
			const workflowD = await webhookWorkflow(mainZero, projectD.id);

			const executions = await countInstanceExecutions(limits);
			await limits.setInstanceLimit({
				periodUnit: 'month',
				maxExecutions: executions + 2,
			});

			await expect
				.poll(async () => await callWebhook(mainZero, workflowC.path), POLL)
				.toMatchObject(refusal(INSTANCE_LIMIT_MESSAGE));
			await expect
				.poll(async () => await callWebhook(mainZero, workflowD.path), POLL)
				.toMatchObject(refusal(INSTANCE_LIMIT_MESSAGE));
		});

		test('refuses each entry point of a project at its limit', async ({
			n8n,
			mainUrls,
			services,
		}) => {
			const [mainZero] = mains;
			const project = await mainZero.projects.createProject(`Entry points ${nanoid()}`);
			const webhook = await webhookWorkflow(mainZero, project.id);

			const formWebhookId = nanoid();
			const form = await mainZero.workflows.createWorkflowFromDefinition(
				{
					name: `Execution limit form ${nanoid()}`,
					nodes: [
						{
							id: nanoid(),
							name: 'On form submission',
							type: 'n8n-nodes-base.formTrigger',
							typeVersion: 2.5,
							position: [0, 0],
							webhookId: formWebhookId,
							parameters: {
								formTitle: 'Order',
								formFields: { values: [{ fieldLabel: 'Name' }] },
								options: {},
							},
						},
					],
					connections: {},
				},
				{ projectId: project.id },
			);

			const chatWebhookId = nanoid();
			const chat = await mainZero.workflows.createWorkflowFromDefinition(
				{
					name: `Execution limit chat ${nanoid()}`,
					nodes: [
						{
							id: nanoid(),
							name: 'When chat message received',
							type: '@n8n/n8n-nodes-langchain.chatTrigger',
							typeVersion: 1.5,
							position: [0, 0],
							webhookId: chatWebhookId,
							parameters: { public: true, mode: 'hostedChat', options: {} },
						},
					],
					connections: {},
				},
				{ projectId: project.id },
			);

			const mcp = await mainZero.workflows.importWorkflowFromFile(
				'mcp-trigger/mcp-trigger-basic.json',
				{ projectId: project.id },
			);
			const mcpNode = mcp.createdWorkflow.nodes?.find((node) => node.type.includes('mcpTrigger'));
			const mcpPath = `mcp/${mcpNode?.parameters.path as string}`;

			const schedule = await mainZero.workflows.createWorkflowFromDefinition(
				makeScheduleTriggerWorkflow(2).toJSON() as IWorkflowBase,
				{ projectId: project.id },
			);

			for (const { workflowId, createdWorkflow } of [form, chat, mcp]) {
				await mainZero.workflows.activateAndWaitForPublication(
					workflowId,
					createdWorkflow.versionId!,
				);
			}
			const sinkPath = await auditSink(mainZero, services.proxy);

			await limits.setProjectLimit(project.id, {
				source: 'project',
				periodUnit: 'month',
				maxExecutions: 1,
			});
			for (const main of mains) {
				await expect
					.poll(async () => await callWebhook(main, webhook.path), POLL)
					.toMatchObject(refusal(PROJECT_LIMIT_MESSAGE));
			}

			await test.step('form', async () => {
				const formPage = await PublicFormPage.fromNewTab(
					n8n.page.context(),
					`${mainUrls[0]}/form/${formWebhookId}`,
				);
				await formPage.fillField('Name', 'Ada');
				await formPage.submit();
				await expect(formPage.submittedCard).toContainText('Problem submitting response');
				await expect(formPage.submittedCard).toContainText(PROJECT_LIMIT_MESSAGE);
				expect(await mainZero.workflows.getExecutions(form.workflowId)).toHaveLength(0);
			});

			await test.step('chat', async () => {
				const response = await mainZero.webhooks.trigger(`/webhook/${chatWebhookId}/chat`, {
					method: 'POST',
					data: { action: 'sendMessage', sessionId: nanoid(), chatInput: 'hi' },
				});
				expect(response.status()).toBe(429);
				expect(await response.json()).toMatchObject({
					message: expect.stringContaining(PROJECT_LIMIT_MESSAGE),
				});
				expect(await mainZero.workflows.getExecutions(chat.workflowId)).toHaveLength(0);
			});

			await test.step('mcp', async () => {
				const session = await mainZero.mcp.streamableHttpInitialize(mcpPath);
				const tools = await mainZero.mcp.listTools(session, mcpPath);
				expect(tools.map((tool) => tool.name)).toEqual(['echo']);

				const result = await mainZero.mcp.callTool(session, mcpPath, 'echo', {
					message: 'blocked',
				});
				expect(result.isError).toBe(true);
				expect(result.content[0].text).toContain(PROJECT_LIMIT_MESSAGE);
				expect(result.content[0].text).not.toContain('Echo: blocked');
				expect(await mainZero.workflows.getExecutions(mcp.workflowId)).toHaveLength(0);

				await expect
					.poll(async () => await blockedEvents(services.proxy, sinkPath), POLL)
					.toEqual(
						expect.arrayContaining([
							expect.objectContaining({ workflowId: mcp.workflowId, projectId: project.id }),
						]),
					);
			});

			await test.step('schedule', async () => {
				await mainZero.workflows.activate(schedule.workflowId, schedule.createdWorkflow.versionId!);
				try {
					await expect
						.poll(async () => await blockedEvents(services.proxy, sinkPath), POLL)
						.toEqual(
							expect.arrayContaining([
								expect.objectContaining({
									workflowId: schedule.workflowId,
									actorType: 'system',
									systemReason: 'execution',
								}),
							]),
						);
				} finally {
					await mainZero.workflows.deactivate(schedule.workflowId);
				}
				expect(await mainZero.workflows.getExecutions(schedule.workflowId)).toHaveLength(0);
			});
		});
	},
);
