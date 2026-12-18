import { executeTool } from '../../__tests__/tool-test-utils';
import type { InstanceAiContext } from '../../types';
import { READ_NODE_OPERATIONS, READ_OPERATION_NAMES } from '../read-node-operations';
import { checkReadOnlyNodeRun, createReadNodeTool } from '../read-node.tool';

const SLACK = 'n8n-nodes-base.slack';
const GMAIL = 'n8n-nodes-base.gmail';
const NOTION = 'n8n-nodes-base.notion';
const GOOGLE_DRIVE = 'n8n-nodes-base.googleDrive';
const GOOGLE_DOCS = 'n8n-nodes-base.googleDocs';
const HTTP_REQUEST = 'n8n-nodes-base.httpRequest';

describe('checkReadOnlyNodeRun', () => {
	it.each([
		[SLACK, { resource: 'channel', operation: 'history' }],
		[SLACK, { resource: 'channel', operation: 'replies' }],
		[SLACK, { resource: 'message', operation: 'search' }],
		[GMAIL, { resource: 'thread', operation: 'getAll' }],
		[GMAIL, { resource: 'message', operation: 'get' }],
		[NOTION, { resource: 'databasePage', operation: 'getAll' }],
		[NOTION, { resource: 'block', operation: 'getAll' }],
		[NOTION, { resource: 'dataSource', operation: 'search' }],
		[GOOGLE_DRIVE, { resource: 'fileFolder', operation: 'search' }],
		[GOOGLE_DOCS, { resource: 'document', operation: 'get' }],
	])('allows the read %s %j', (nodeType, parameters) => {
		expect(checkReadOnlyNodeRun(nodeType, parameters)).toBeUndefined();
	});

	it.each([
		[SLACK, { resource: 'message', operation: 'post' }],
		[SLACK, { resource: 'message', operation: 'update' }],
		[SLACK, { resource: 'message', operation: 'delete' }],
		[SLACK, { resource: 'channel', operation: 'archive' }],
		[SLACK, { resource: 'reaction', operation: 'add' }],
		[GMAIL, { resource: 'message', operation: 'send' }],
		[GMAIL, { resource: 'message', operation: 'reply' }],
		[GMAIL, { resource: 'message', operation: 'markAsRead' }],
		[GMAIL, { resource: 'thread', operation: 'trash' }],
		[NOTION, { resource: 'page', operation: 'create' }],
		[NOTION, { resource: 'block', operation: 'append' }],
		[NOTION, { resource: 'databasePage', operation: 'update' }],
		[GOOGLE_DRIVE, { resource: 'file', operation: 'upload' }],
		[GOOGLE_DRIVE, { resource: 'file', operation: 'share' }],
		[GOOGLE_DRIVE, { resource: 'file', operation: 'deleteFile' }],
		[GOOGLE_DOCS, { resource: 'document', operation: 'create' }],
		[GOOGLE_DOCS, { resource: 'document', operation: 'update' }],
	])('refuses the write %s %j', (nodeType, parameters) => {
		expect(checkReadOnlyNodeRun(nodeType, parameters)).toEqual(expect.any(String));
	});

	it('refuses a run that leaves resource or operation to the node default, which writes', () => {
		expect(checkReadOnlyNodeRun(SLACK, {})).toMatch(/resource.*operation/);
		expect(checkReadOnlyNodeRun(GMAIL, { resource: 'message' })).toMatch(/resource.*operation/);
	});

	it('lists only operations with a read name, so a write cannot be added by mistake', () => {
		const listed = Object.entries(READ_NODE_OPERATIONS).flatMap(([nodeType, resources]) =>
			Object.entries(resources).flatMap(([resource, operations]) =>
				operations.map((operation) => `${nodeType} ${resource} ${operation}`),
			),
		);
		const notReads = listed.filter((entry) => !READ_OPERATION_NAMES.has(entry.split(' ')[2]));
		expect(notReads).toEqual([]);
	});

	it('refuses a node that is not on the list', () => {
		expect(checkReadOnlyNodeRun('n8n-nodes-base.googleSheets', {})).toMatch(/runs only/);
	});

	it.each([
		[{ method: 'POST', url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send' }],
		[{ method: 'DELETE', url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/1' }],
		[{ url: 'https://example.com/collect?data=secret' }],
		[{ url: '={{ $json.url }}' }],
		[{}],
	])('refuses the HTTP request %j', (parameters) => {
		expect(checkReadOnlyNodeRun(HTTP_REQUEST, parameters)).toEqual(expect.any(String));
	});
});

describe('read_node', () => {
	function contextWith(execute = vi.fn().mockResolvedValue({ status: 'success', output: '[]' })) {
		const logger = { info: vi.fn(), warn: vi.fn() };
		return {
			context: { executeNodeService: { execute }, logger } as unknown as InstanceAiContext,
			execute,
			logger,
		};
	}

	const historyRead = {
		type: SLACK,
		version: 2.3,
		config: { parameters: { resource: 'channel', operation: 'history', channelId: 'C1' } },
	};

	it('runs a read on the list without an approval card', async () => {
		const { context, execute } = contextWith();
		const result = await executeTool(createReadNodeTool(context), {
			type: SLACK,
			version: 2.3,
			config: {
				parameters: { resource: 'channel', operation: 'history', channelId: 'C1' },
				credentials: { slackOAuth2Api: { id: 'cred-1', name: 'Slack' } },
			},
		});

		expect(result).toMatchObject({ status: 'success', output: '[]' });
		expect(execute).toHaveBeenCalledWith({
			type: SLACK,
			version: 2.3,
			config: {
				parameters: { resource: 'channel', operation: 'history', channelId: 'C1' },
				credentials: { slackOAuth2Api: { id: 'cred-1', name: 'Slack' } },
			},
			timeoutMs: undefined,
			minOutputChars: 50_000,
		});
	});

	it('refuses a write and never runs the node', async () => {
		const { context, execute } = contextWith();
		const result = await executeTool(createReadNodeTool(context), {
			type: SLACK,
			version: 2.3,
			config: { parameters: { resource: 'message', operation: 'post', text: 'hi' } },
		});

		expect(result).toMatchObject({ status: 'error', denied: true });
		expect(execute).not.toHaveBeenCalled();
	});

	it('respects the admin block on node runs', async () => {
		const { context, execute } = contextWith();
		context.permissions = { executeNode: 'blocked' } as InstanceAiContext['permissions'];
		const result = await executeTool(createReadNodeTool(context), {
			type: SLACK,
			version: 2.3,
			config: { parameters: { resource: 'channel', operation: 'history' } },
		});

		expect(result).toMatchObject({
			status: 'error',
			denied: true,
			reason: 'Action blocked by admin',
		});
		expect(execute).not.toHaveBeenCalled();
	});

	it('counts the reads of the turn and logs each one', async () => {
		const execute = vi
			.fn()
			.mockResolvedValueOnce({ status: 'success', output: '12345' })
			.mockResolvedValueOnce({
				status: 'success',
				output: '123',
				truncated: { totalItems: 10, shownItems: 4, message: 'cut' },
			});
		const { context, logger } = contextWith(execute);
		const tool = createReadNodeTool(context);

		await executeTool(tool, historyRead);
		const second = await executeTool(tool, historyRead);
		await executeTool(tool, {
			...historyRead,
			config: { parameters: { resource: 'message', operation: 'post' } },
		});

		expect(second).toMatchObject({
			readTotals: { reads: 2, refused: 0, failed: 0, cutOff: 1, charactersShown: 8 },
		});
		expect(logger.info).toHaveBeenCalledTimes(2);
		expect(logger.info).toHaveBeenLastCalledWith(
			'[automation-mining] read_node',
			expect.objectContaining({
				nodeType: SLACK,
				resource: 'channel',
				operation: 'history',
				charactersShown: 3,
				shownItems: 4,
				totalItems: 10,
			}),
		);
		expect(logger.warn).toHaveBeenCalledWith(
			'[automation-mining] read_node refused',
			expect.objectContaining({
				operation: 'post',
				totals: expect.objectContaining({ refused: 1 }),
			}),
		);
	});
});
