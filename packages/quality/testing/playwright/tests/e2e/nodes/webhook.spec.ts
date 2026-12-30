import type { INode, INodeParameters, IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';
import type { ApiHelpers } from '../../../services/api-helper';

const cowBase64 =
	'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';

type NextNode = Pick<INode, 'name' | 'type' | 'typeVersion' | 'parameters'>;

const EDIT_FIELDS: NextNode = {
	name: 'Edit Fields',
	type: 'n8n-nodes-base.set',
	typeVersion: 3.5,
	parameters: {
		assignments: {
			assignments: [{ id: nanoid(), name: 'MyValue', value: 1234, type: 'number' }],
		},
		options: {},
	},
};

const RESPOND_TO_WEBHOOK: NextNode = {
	name: 'Respond to Webhook',
	type: 'n8n-nodes-base.respondToWebhook',
	typeVersion: 1.5,
	parameters: { options: {} },
};

/** Creates a Webhook node followed by `nextNodes` in one chain. */
async function createWebhookWorkflow(
	api: ApiHelpers,
	parameters: INodeParameters,
	{
		nextNodes = [],
		unconnectedNodes = [],
		credentials,
	}: {
		nextNodes?: NextNode[];
		unconnectedNodes?: NextNode[];
		credentials?: INode['credentials'];
	} = {},
) {
	const chain: INode[] = [
		{
			id: nanoid(),
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2.3,
			position: [0, 0],
			parameters: { options: {}, ...parameters },
			credentials,
		},
		...nextNodes.map((node, index) => ({
			...node,
			id: nanoid(),
			position: [220 * (index + 1), 0] as [number, number],
		})),
	];
	const connections: IWorkflowBase['connections'] = {};
	for (const [index, node] of chain.slice(1).entries()) {
		connections[chain[index].name] = { main: [[{ node: node.name, type: 'main', index: 0 }]] };
	}
	const unconnected = unconnectedNodes.map((node, index) => ({
		...node,
		id: nanoid(),
		position: [220 * index, 300] as [number, number],
	}));

	const { workflowId, webhookPath } = await api.workflows.createWorkflowFromDefinition({
		name: 'Webhook test',
		nodes: [...chain, ...unconnected],
		connections,
	});
	return { workflowId, testPath: `/webhook-test/${webhookPath}` };
}

/** Starts a test run, as the Execute button does, and checks that it waits for the request. */
async function listenForTestEvent(api: ApiHelpers, workflowId: string) {
	const response = await api.workflows.runRaw(workflowId, { triggerNodeName: 'Webhook' });
	expect(response.ok()).toBe(true);
	expect(await response.json()).toMatchObject({ data: { waitingForWebhook: true } });
}

test.describe(
	'Webhook Trigger node test URL',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		for (const method of ['GET', 'POST', 'DELETE', 'HEAD', 'PATCH', 'PUT'] as const) {
			test(`should listen for a ${method} request @engine:v2`, async ({ api }) => {
				const { workflowId, testPath } = await createWebhookWorkflow(api, { httpMethod: method });
				await listenForTestEvent(api, workflowId);

				const response = await api.webhooks.trigger(testPath, { method });
				expect(response.ok()).toBe(true);

				const execution = await api.workflows.waitForExecution(workflowId, 10_000, 'manual');
				expect(execution.status).toBe('success');
			});
		}

		test('should respond with the Respond to Webhook node @engine:v2', async ({ api }) => {
			const { workflowId, testPath } = await createWebhookWorkflow(
				api,
				{ responseMode: 'responseNode' },
				{ nextNodes: [EDIT_FIELDS, RESPOND_TO_WEBHOOK] },
			);
			await listenForTestEvent(api, workflowId);

			const response = await api.webhooks.trigger(testPath);
			expect(response.ok()).toBe(true);
			expect(await response.json()).toEqual({ MyValue: 1234 });
			await api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should respond with the last node @engine:v2', async ({ api }) => {
			const { workflowId, testPath } = await createWebhookWorkflow(
				api,
				{ responseMode: 'lastNode' },
				{ nextNodes: [EDIT_FIELDS] },
			);
			await listenForTestEvent(api, workflowId);

			const response = await api.webhooks.trigger(testPath);
			expect(response.ok()).toBe(true);
			expect(await response.json()).toEqual({ MyValue: 1234 });
			await api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should respond with the binary data of the last node @engine:v2', async ({ api }) => {
			const { workflowId, testPath } = await createWebhookWorkflow(
				api,
				{ responseMode: 'lastNode', responseData: 'firstEntryBinary' },
				{
					nextNodes: [
						{
							...EDIT_FIELDS,
							parameters: {
								assignments: {
									assignments: [{ id: nanoid(), name: 'data', value: cowBase64, type: 'string' }],
								},
								options: {},
							},
						},
						{
							name: 'Convert to File',
							type: 'n8n-nodes-base.convertToFile',
							typeVersion: 1.2,
							parameters: { operation: 'toJson', mode: 'each', options: {} },
						},
					],
				},
			);
			await listenForTestEvent(api, workflowId);

			const response = await api.webhooks.trigger(testPath);
			expect(response.ok()).toBe(true);
			expect(await response.json()).toEqual({ data: cowBase64 });
			await api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should respond with an empty body @engine:v2', async ({ api }) => {
			const { workflowId, testPath } = await createWebhookWorkflow(api, {
				responseMode: 'lastNode',
				responseData: 'noData',
			});
			await listenForTestEvent(api, workflowId);

			const response = await api.webhooks.trigger(testPath);
			expect(response.ok()).toBe(true);
			expect(await response.text()).toBe('');
			await api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});

		test('should require the credentials of Basic Authentication @engine:v2', async ({ api }) => {
			const user = `test-${nanoid()}`;
			const password = `test-${nanoid()}`;
			const { id, name } = await api.credentials.createCredential({
				type: 'httpBasicAuth',
				name: `test-${nanoid()}`,
				data: { user, password },
			});
			const { workflowId, testPath } = await createWebhookWorkflow(
				api,
				{ authentication: 'basicAuth' },
				{ credentials: { httpBasicAuth: { id, name } } },
			);
			await listenForTestEvent(api, workflowId);

			const failResponse = await api.webhooks.trigger(testPath, {
				headers: { Authorization: 'Basic ' + Buffer.from('wrong:wrong').toString('base64') },
			});
			expect(failResponse.status()).toBe(401);

			const successResponse = await api.webhooks.trigger(testPath, {
				headers: {
					Authorization: 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64'),
				},
			});
			expect(successResponse.ok()).toBe(true);
			await api.workflows.assertLatestExecutionRoutedToEngine(workflowId);
		});
	},
);

test.describe(
	'Webhook Trigger node',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('should show the progress of a test run as it happens @engine:v2', async ({
			n8n,
			api,
		}) => {
			const { workflowId, testPath } = await createWebhookWorkflow(
				api,
				{},
				{ nextNodes: [EDIT_FIELDS] },
			);
			await n8n.start.fromExistingWorkflow(workflowId);
			await n8n.canvas.logsPanel.open();

			await n8n.canvas.clickExecuteWorkflowButton();
			await expect(n8n.canvas.waitingForTriggerEvent()).toBeVisible();
			const response = await n8n.api.webhooks.trigger(testPath);
			expect(response.ok()).toBe(true);

			const entries = n8n.canvas.logsPanel.getLogEntries();
			await expect(entries.nth(0)).toContainText('Webhook');
			await expect(entries.nth(1)).toContainText('Edit Fields');
			await expect(
				n8n.canvas.logsPanel.getOverviewStatus().filter({ hasText: /Success in [\d.]+m?s/ }),
			).toBeVisible();
		});

		test('should listen for a GET request and respond with custom status code 201 @engine:v2', async ({
			n8n,
		}) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode('Webhook');
			await n8n.ndv.setupHelper.webhook({ httpMethod: 'GET' });
			const webhookPath = await n8n.ndv.setupHelper.getWebhookPath();

			// Add the Response Code optional parameter
			await n8n.ndv.addParameterOptionByName('Response Code');
			// Select 201 from the dropdown
			await n8n.ndv.selectOptionInParameterDropdown('responseCode', '201');
			await n8n.ndv.execute();
			await expect(n8n.ndv.getWebhookTestEvent()).toBeVisible();

			const response = await n8n.api.webhooks.trigger(`/webhook-test/${webhookPath}`);
			expect(response.status()).toBe(201);
		});

		test('should require the header of the Header Authentication selected in the NDV @engine:v2', async ({
			n8n,
			api,
		}) => {
			const credentialName = `test-${nanoid()}`;
			// Proxies such as the Caddy load balancer drop a header with an underscore in its name.
			const headerName = `test-${nanoid().replaceAll('_', '-')}`;
			const value = `test-${nanoid()}`;
			await api.credentials.createCredential({
				type: 'httpHeaderAuth',
				name: credentialName,
				data: { name: headerName, value },
			});

			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addNode('Webhook');
			await n8n.ndv.setupHelper.webhook({ httpMethod: 'GET', authentication: 'Header Auth' });
			const testPath = `/webhook-test/${await n8n.ndv.setupHelper.getWebhookPath()}`;
			await n8n.ndv.credentials.selectByName(credentialName);

			await n8n.ndv.execute();
			await expect(n8n.ndv.getWebhookTestEvent()).toBeVisible();

			// The webhook can register after the panel shows that it listens. A request that fails
			// authentication does not use up the test webhook, so it is safe to repeat.
			await expect(async () => {
				const failResponse = await api.webhooks.trigger(testPath, {
					headers: { test: 'wrong' },
					maxNotFoundRetries: 0,
				});
				expect(failResponse.status()).toBe(403);
			}).toPass();

			const successResponse = await api.webhooks.trigger(testPath, {
				headers: { [headerName]: value },
			});
			expect(successResponse.ok()).toBe(true);
		});

		test('CAT-1253-bug-cant-run-workflow-when-unconnected-nodes-have-errors @engine:v2', async ({
			n8n,
			api,
		}) => {
			const { workflowId } = await createWebhookWorkflow(
				api,
				{},
				{
					nextNodes: [
						{
							name: 'No Operation, do nothing',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							parameters: {},
						},
					],
					// The node has no URL, so it has an issue.
					unconnectedNodes: [
						{
							name: 'HTTP Request',
							type: 'n8n-nodes-base.httpRequest',
							typeVersion: 4.6,
							parameters: { options: {} },
						},
					],
				},
			);
			await n8n.start.fromExistingWorkflow(workflowId);

			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);
			await expect(n8n.canvas.nodeConnections()).toHaveCount(1);
			await expect(n8n.canvas.nodeIssuesBadge('HTTP Request')).toBeVisible();

			await n8n.canvas.clickExecuteWorkflowButton();

			await expect(n8n.canvas.waitingForTriggerEvent()).toBeVisible();
			await expect(n8n.notifications.getErrorNotifications()).toHaveCount(0);
		});

		test.describe('test webhook called on a main without the editor session @mode:multi-main', () => {
			for (const { title, responseMode, nextNodes } of [
				{
					title: 'should respond with Respond to Webhook node body',
					responseMode: 'responseNode',
					nextNodes: [EDIT_FIELDS, RESPOND_TO_WEBHOOK],
				},
				{
					title: 'should respond with last node output',
					responseMode: 'lastNode',
					nextNodes: [EDIT_FIELDS],
				},
			]) {
				test(`${title}`, async ({ n8n, api, mainUrls, createApiForMain }) => {
					test.skip(mainUrls.length < 2, 'Requires at least 2 mains');

					const { workflowId, testPath } = await createWebhookWorkflow(
						api,
						{ responseMode },
						{ nextNodes },
					);
					await n8n.start.fromExistingWorkflow(workflowId);

					await n8n.canvas.clickExecuteWorkflowButton();
					await expect(n8n.canvas.waitingForTriggerEvent()).toBeVisible();

					const otherMain = await createApiForMain(1);
					const response = await otherMain.webhooks.trigger(testPath);
					expect(response.status()).toBe(200);

					const body = await response.text();
					expect(JSON.parse(body)).toEqual({ MyValue: 1234 });
				});
			}
		});
	},
);
