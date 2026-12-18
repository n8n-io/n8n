import {
	testDb,
	createActiveWorkflow,
	createWorkflowWithHistory,
	deleteWorkflowAndWebhooks,
} from '@n8n/backend-test-utils';
import {
	type IWorkflowDb,
	type User,
	type WorkflowEntity,
	WorkflowPublicationOutboxRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { NoOp } from 'n8n-nodes-base/nodes/NoOp/NoOp.node';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import {
	type INode,
	type MultiPartFormData,
	NodeConnectionTypes,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
} from 'n8n-workflow';
import { agent as testAgent } from 'supertest';

import { createUser } from './shared/db/users';
import type { SuperAgentTest } from './shared/types';
import {
	buildDefaultNodes,
	initActiveWorkflowManager,
	initBinaryDataService,
	initNodeTypes,
} from './shared/utils';

import { WebhookServer } from '@/webhooks/webhook-server';
import { WorkflowPublicationNotifier } from '@/workflows/publication/workflow-publication-notifier';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowService } from '@/workflows/workflow.service';

vi.unmock('node:fs');

const uploadedFilePaths: string[] = [];
const uploadedFileContents: string[] = [];
let multipartBehavior:
	| 'respond'
	| 'returnEarly'
	| 'throw'
	| 'removeFirst'
	| 'stream'
	| 'streamAfterClose' = 'respond';

const expectUploadedFilesRemoved = async () => {
	await vi.waitFor(() => {
		expect(uploadedFilePaths.every((filePath) => !existsSync(filePath))).toBe(true);
	});
};

class WebhookTestingNode implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Webhook Testing Node',
		name: 'webhook-testing-node',
		group: ['trigger'],
		version: 1,
		description: '',
		defaults: {},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		webhooks: [
			{
				name: 'default',
				isFullPath: true,
				httpMethod: '={{$parameter["httpMethod"]}}',
				path: '={{$parameter["path"]}}',
			},
		],
		properties: [
			{
				name: 'httpMethod',
				type: 'string',
				displayName: 'Method',
				default: 'GET',
			},
			{
				displayName: 'Path',
				name: 'path',
				type: 'string',
				default: 'xyz',
			},
		],
	};

	async webhook(this: IWebhookFunctions) {
		const { contentType, body, params, query } = this.getRequestObject();
		const webhookResponse: Record<string, any> = { contentType, body };
		if (contentType === 'multipart/form-data') {
			const files = Object.values((body as MultiPartFormData.Request['body']).files).flat();
			uploadedFilePaths.push(...files.map((file) => file.filepath));
			uploadedFileContents.push(...files.map((file) => readFileSync(file.filepath, 'utf-8')));

			if (multipartBehavior === 'returnEarly') return {};
			if (multipartBehavior === 'throw') throw new Error('Test webhook processing failed');
			if (multipartBehavior === 'streamAfterClose') {
				const response = this.getResponseObject();
				const responseClosed = new Promise<void>((resolve) => response.once('close', resolve));
				response.destroy();
				await responseClosed;
			}
			if (multipartBehavior === 'stream' || multipartBehavior === 'streamAfterClose') {
				const [filePath] = uploadedFilePaths;
				return {
					webhookResponse: Readable.from(
						(async function* () {
							yield await readFile(filePath);
						})(),
					),
				};
			}
			if (multipartBehavior === 'removeFirst') {
				const [firstFilePath] = uploadedFilePaths;
				if (firstFilePath) await rm(firstFilePath, { force: true });
			}
		}
		if (Object.keys(params).length) webhookResponse.params = params;
		if (Object.keys(query).length) webhookResponse.query = query;
		return { webhookResponse };
	}
}

describe('Webhook API', () => {
	const nodeInstance = new WebhookTestingNode();
	const testingNodeType = `n8n-nodes-base.${nodeInstance.description.name}`;
	const node: INode = {
		id: 'webhook-node-1',
		name: 'Webhook',
		type: testingNodeType,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		webhookId: '5ccef736-be16-4d10-b7fb-feed7a61ff22',
	};
	const workflowData = { active: true, nodes: [node] } as Partial<IWorkflowDb>;

	let user: User;
	let agent: SuperAgentTest;
	let workflow: WorkflowEntity | undefined;
	let activeWorkflowManager: Awaited<ReturnType<typeof initActiveWorkflowManager>> | undefined;

	beforeAll(async () => {
		await testDb.init();
		user = await createUser();

		await initNodeTypes({
			...buildDefaultNodes(),
			[testingNodeType]: {
				type: nodeInstance,
				sourcePath: '',
			},
			'n8n-nodes-base.noOp': {
				type: new NoOp(),
				sourcePath: '',
			},
		});
		await initBinaryDataService();

		const server = new WebhookServer();
		await server.start();
		agent = testAgent(server.app);
	});

	beforeEach(async () => {
		uploadedFilePaths.length = 0;
		uploadedFileContents.length = 0;
		multipartBehavior = 'respond';
		await testDb.truncate([
			'ExecutionEntity',
			'WorkflowPublishedVersion',
			'WorkflowPublicationOutbox',
			'WorkflowPublicationTriggerStatus',
			'WorkflowPublicationRetryState',
			'WorkflowPublishHistory',
			'WorkflowEntity',
			'WorkflowHistory',
		]);
		workflow = await createActiveWorkflow(workflowData, user);
		activeWorkflowManager = await initActiveWorkflowManager();
	});

	afterEach(async () => {
		// The manager is re-inited per test, so without this each run leaves its
		// registrations live for the rest of the worker.
		await activeWorkflowManager?.removeAll();
		if (workflow) {
			await deleteWorkflowAndWebhooks(workflow.id);
		}
		workflow = undefined;
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('Content-Type support', () => {
		beforeAll(async () => {
			node.parameters = { httpMethod: 'POST', path: 'abcd' };
		});

		test('should handle JSON', async () => {
			const response = await agent.post('/webhook/abcd').send({ test: true });
			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				contentType: 'application/json',
				body: { test: true },
			});
		});

		test('should handle XML', async () => {
			const response = await agent
				.post('/webhook/abcd')
				.set('content-type', 'application/xml')
				.send(
					'<?xml version="1.0" encoding="UTF-8"?><Outer attr="test"><Inner>value</Inner></Outer>',
				);
			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				contentType: 'application/xml',
				body: {
					outer: {
						$: {
							attr: 'test',
						},
						inner: 'value',
					},
				},
			});
		});

		test('should handle form-urlencoded', async () => {
			const response = await agent
				.post('/webhook/abcd')
				.set('content-type', 'application/x-www-form-urlencoded')
				.send('x=5&y=str&z=false');
			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				contentType: 'application/x-www-form-urlencoded',
				body: { x: '5', y: 'str', z: 'false' },
			});
		});

		test('should handle form-urlencoded in a legacy charset', async () => {
			const response = await agent
				.post('/webhook/abcd')
				.set('content-type', 'application/x-www-form-urlencoded; charset=ISO-8859-1')
				.send('text=Gr%FC%DFe');
			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				contentType: 'application/x-www-form-urlencoded',
				body: { text: 'Grüße' },
			});
		});

		test('should handle plain text', async () => {
			const response = await agent
				.post('/webhook/abcd')
				.set('content-type', 'text/plain')
				.send('{"key": "value"}');
			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				contentType: 'text/plain',
				body: '{"key": "value"}',
			});
		});

		test('should handle multipart/form-data', async () => {
			const response = await agent
				.post('/webhook/abcd')
				.field('field1', 'value1')
				.field('field2', 'value2')
				.field('field2', 'value3')
				.attach('file1', Buffer.from('random-text'))
				.attach('file2', Buffer.from('random-text'))
				.attach('file2', Buffer.from('random-text'))
				.set('content-type', 'multipart/form-data');

			expect(response.statusCode).toEqual(200);
			expect(response.body.contentType).toEqual('multipart/form-data');
			const { data, files } = response.body.body;
			expect(data).toEqual({ field1: 'value1', field2: ['value2', 'value3'] });

			expect(files.file1).not.toBeInstanceOf(Array);
			expect(files.file1.mimetype).toEqual('application/octet-stream');
			expect(uploadedFileContents).toEqual(['random-text', 'random-text', 'random-text']);
			expect(files.file2).toBeInstanceOf(Array);
			expect(files.file2.length).toEqual(2);
			expect(uploadedFilePaths).toHaveLength(3);
			await expectUploadedFilesRemoved();
		});

		test('should remove temporary files when the node declines execution', async () => {
			multipartBehavior = 'returnEarly';

			const response = await agent.post('/webhook/abcd').attach('file', Buffer.from('random-text'));

			expect(response.statusCode).toEqual(200);
			expect(uploadedFilePaths).toHaveLength(1);
			await expectUploadedFilesRemoved();
		});

		test('should remove temporary files when node processing fails', async () => {
			multipartBehavior = 'throw';

			const response = await agent.post('/webhook/abcd').attach('file', Buffer.from('random-text'));

			expect(response.statusCode).toEqual(500);
			expect(uploadedFilePaths).toHaveLength(1);
			await expectUploadedFilesRemoved();
		});

		test('should remove every temporary file when one was already removed', async () => {
			multipartBehavior = 'removeFirst';

			const response = await agent
				.post('/webhook/abcd')
				.attach('file', Buffer.from('random-text'))
				.attach('file', Buffer.from('more-random-text'));

			expect(response.statusCode).toEqual(200);
			expect(uploadedFilePaths).toHaveLength(2);
			await expectUploadedFilesRemoved();
		});

		test('should keep temporary files until a streamed response finishes', async () => {
			multipartBehavior = 'stream';

			const response = await agent.post('/webhook/abcd').attach('file', Buffer.from('random-text'));

			expect(response.statusCode).toEqual(200);
			expect(response.text).toEqual('random-text');
			expect(uploadedFilePaths).toHaveLength(1);
			await expectUploadedFilesRemoved();
		});

		test('should remove temporary files when the response closes before a stream is returned', async () => {
			multipartBehavior = 'streamAfterClose';

			const request = agent.post('/webhook/abcd').attach('file', Buffer.from('random-text'));

			await expect(request).rejects.toThrow();
			expect(uploadedFilePaths).toHaveLength(1);
			await expectUploadedFilesRemoved();
		});
	});

	describe('Route-parameters support', () => {
		beforeAll(async () => {
			node.parameters = { httpMethod: 'PATCH', path: ':variable' };
		});

		test('should handle params', async () => {
			const response = await agent
				.patch('/webhook/5ccef736-be16-4d10-b7fb-feed7a61ff22/test')
				.send({ test: true });
			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				contentType: 'application/json',
				body: { test: true },
				params: {
					variable: 'test',
				},
			});

			await agent.post('/webhook/abcd').send({ test: true }).expect(404);
		});
	});

	describe('Query-parameters support', () => {
		beforeAll(async () => {
			node.parameters = { httpMethod: 'GET', path: 'testing' };
		});

		test('should use the extended query parser', async () => {
			const response = await agent.get('/webhook/testing?filter[field]=value');
			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				query: {
					filter: {
						field: 'value',
					},
				},
			});
		});
	});

	describe('Pin data handling', () => {
		test('should ignore pin data in production webhook executions', async () => {
			const webhookPath = 'b0d79ddb-df2d-49b1-8555-9fa2b482608f';
			const pinnedWorkflow = await createWorkflowWithHistory(
				{
					name: 'PinData Test',
					active: false,
					nodes: [
						{
							id: '0a60e507-7f34-41c0-a0f9-697d852033b6',
							name: 'When clicking ‘Execute workflow’',
							type: 'n8n-nodes-base.manualTrigger',
							typeVersion: 1,
							position: [780, 320],
							parameters: {},
						},
						{
							id: '66425ce3-450d-4aa6-a53b-a701ab89c2de',
							name: 'Webhook',
							type: 'n8n-nodes-base.webhook',
							typeVersion: 1.1,
							position: [780, 540],
							webhookId: webhookPath,
							parameters: {
								path: webhookPath,
								responseMode: 'lastNode',
								options: {},
							},
						},
						{
							id: '3211b3c5-49e9-4694-8f86-7a5783bc653a',
							name: 'Init Data',
							type: 'n8n-nodes-base.set',
							typeVersion: 3.2,
							position: [1000, 320],
							parameters: {
								fields: {
									values: [{ name: 'nodeData', stringValue: 'init' }],
								},
								include: 'none',
								options: {},
							},
						},
						{
							id: '97b31120-4720-4632-9d35-356f345119f7',
							name: 'Pin Data',
							type: 'n8n-nodes-base.set',
							typeVersion: 3.2,
							position: [1240, 320],
							parameters: {
								fields: {
									values: [{ name: 'nodeData', stringValue: 'pin' }],
								},
								options: {},
							},
						},
						{
							id: '1ee7be4f-7006-43bf-bb0c-29db3058a399',
							name: 'End',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							position: [1460, 320],
							parameters: {},
						},
					],
					connections: {
						'When clicking ‘Execute workflow’': {
							main: [[{ node: 'Init Data', type: NodeConnectionTypes.Main, index: 0 }]],
						},
						Webhook: {
							main: [[{ node: 'Init Data', type: NodeConnectionTypes.Main, index: 0 }]],
						},
						'Init Data': {
							main: [[{ node: 'Pin Data', type: NodeConnectionTypes.Main, index: 0 }]],
						},
						'Pin Data': {
							main: [[{ node: 'End', type: NodeConnectionTypes.Main, index: 0 }]],
						},
					},
					pinData: {
						'Pin Data': [{ json: { nodeData: 'pin-overwritten' } }],
					},
					settings: {
						executionOrder: 'v1',
					},
				},
				user,
			);

			// Drain the publication outbox deterministically instead of starting a background poll loop.
			const requestDrainSpy = vi
				.spyOn(Container.get(WorkflowPublicationNotifier), 'requestDrain')
				.mockImplementation(() => {});

			try {
				await Container.get(WorkflowService).activateWorkflow(user, pinnedWorkflow.id, {
					versionId: pinnedWorkflow.versionId,
				});
				const outboxRecord = await Container.get(
					WorkflowPublicationOutboxRepository,
				).claimNextPendingRecord();
				if (!outboxRecord) {
					throw new Error('Expected workflow publication outbox record to be enqueued');
				}
				await Container.get(WorkflowPublicationOutboxConsumer).processRecord(
					outboxRecord,
					new AbortController().signal,
				);

				const response = await agent.get(`/webhook/${webhookPath}`);

				expect(response.statusCode).toBe(200);
				expect(response.body).toEqual({ nodeData: 'pin' });
			} finally {
				requestDrainSpy.mockRestore();
				await activeWorkflowManager?.remove(pinnedWorkflow.id);
				await deleteWorkflowAndWebhooks(pinnedWorkflow.id);
			}
		});
	});
});
