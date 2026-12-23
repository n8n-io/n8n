import { executeTool } from '../../__tests__/tool-test-utils';
import type { InstanceAiContext } from '../../types';
import { READ_OPERATION_NAMES } from '../read-node-operations';
import { listGmailItem, listSlackMessage, slimSlackMessage } from '../read-node-slim';
import { checkReadOnlyNodeRun, createReadNodeTool } from '../read-node.tool';

const SLACK = 'n8n-nodes-base.slack';
const GMAIL = 'n8n-nodes-base.gmail';
const NOTION = 'n8n-nodes-base.notion';
const GOOGLE_DRIVE = 'n8n-nodes-base.googleDrive';
const GOOGLE_DOCS = 'n8n-nodes-base.googleDocs';
const LINEAR = 'n8n-nodes-base.linear';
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
		[LINEAR, { resource: 'issue', operation: 'get' }],
		['n8n-nodes-base.googleSheets', { resource: 'sheet', operation: 'read' }],
		['n8n-nodes-base.jira', { resource: 'issue', operation: 'getAll' }],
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
		[LINEAR, { resource: 'issue', operation: 'create' }],
		[LINEAR, { resource: 'comment', operation: 'addComment' }],
	])('refuses the write %s %j', (nodeType, parameters) => {
		expect(checkReadOnlyNodeRun(nodeType, parameters)).toEqual(expect.any(String));
	});

	it('refuses a run that leaves resource or operation to the node default, which writes', () => {
		expect(checkReadOnlyNodeRun(SLACK, {})).toMatch(/operation/);
		expect(checkReadOnlyNodeRun(GMAIL, { resource: 'message' })).toMatch(/operation/);
	});

	it('treats no write name as a read', () => {
		const writes = [
			'send',
			'post',
			'create',
			'update',
			'delete',
			'deleteFile',
			'append',
			'archive',
			'markAsRead',
			'reply',
			'share',
			'upload',
			'move',
			'execute',
			'executeQuery',
			'addComment',
		];
		expect(writes.filter((name) => READ_OPERATION_NAMES.has(name))).toEqual([]);
	});

	it.each([['@n8n/n8n-nodes-langchain.agent'], ['n8n-nodes-community.something']])(
		'refuses a node outside n8n-nodes-base: %s',
		(nodeType) => {
			expect(checkReadOnlyNodeRun(nodeType, { operation: 'get' })).toMatch(/n8n-nodes-base/);
		},
	);

	it.each([
		['n8n-nodes-base.code'],
		['n8n-nodes-base.postgres'],
		['n8n-nodes-base.readWriteFile'],
		['n8n-nodes-base.jinaAi'],
		['n8n-nodes-base.executeWorkflow'],
	])('refuses the blocked node %s even with a read name', (nodeType) => {
		expect(checkReadOnlyNodeRun(nodeType, { operation: 'read' })).toMatch(/never runs/);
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
			slimItem: slimSlackMessage,
		});
	});

	it('keeps the items of a read that is not a Slack message read whole', async () => {
		const { context, execute } = contextWith();
		await executeTool(createReadNodeTool(context), {
			type: GMAIL,
			version: 2.1,
			config: { parameters: { resource: 'thread', operation: 'getAll' } },
		});

		expect(execute).toHaveBeenCalledWith(
			expect.not.objectContaining({ slimItem: expect.anything() }),
		);
	});

	it('counts a Slack channel without text when listOnly is set', async () => {
		const { context, execute } = contextWith();
		await executeTool(createReadNodeTool(context), { ...historyRead, listOnly: true });

		expect(execute).toHaveBeenCalledWith(expect.objectContaining({ slimItem: listSlackMessage }));
	});

	it('counts Gmail threads without text when listOnly is set', async () => {
		const { context, execute } = contextWith();
		await executeTool(createReadNodeTool(context), {
			type: GMAIL,
			version: 2.1,
			config: { parameters: { resource: 'thread', operation: 'getAll' } },
			listOnly: true,
		});

		expect(execute).toHaveBeenCalledWith(expect.objectContaining({ slimItem: listGmailItem }));
	});

	it('refuses listOnly on a read that cannot count', async () => {
		const { context, execute } = contextWith();
		const result = await executeTool(createReadNodeTool(context), {
			type: GMAIL,
			version: 2.1,
			config: { parameters: { resource: 'thread', operation: 'get' } },
			listOnly: true,
		});

		expect(result).toMatchObject({ status: 'error', denied: true });
		expect(execute).not.toHaveBeenCalled();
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
