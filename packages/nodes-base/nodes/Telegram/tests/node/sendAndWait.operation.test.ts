import { buildHitlCallbackReference, parseHitlCallbackReference } from 'n8n-core';
import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';
import {
	type IDataObject,
	type INode,
	SEND_AND_WAIT_OPERATION,
	type IExecuteFunctions,
} from 'n8n-workflow';

import * as genericFunctions from '../../GenericFunctions';
import { Telegram } from '../../Telegram.node';
import type { Mock } from 'vitest';
import type * as _importType0 from '../../GenericFunctions';

vi.mock('../../GenericFunctions', async () => {
	const originalModule = await vi.importActual<typeof _importType0>('../../GenericFunctions');
	return {
		...originalModule,
		apiRequest: vi.fn(),
	};
});

describe('Test Telegram, message => sendAndWait', () => {
	const items = [{ json: { data: 'test' } }];
	let parameters: IDataObject;
	let telegram: Telegram;
	let mockExecuteFunctions: MockProxy<IExecuteFunctions>;

	beforeEach(() => {
		telegram = new Telegram();
		mockExecuteFunctions = mock<IExecuteFunctions>();
		parameters = {
			operation: SEND_AND_WAIT_OPERATION,
			resource: 'message',
			chatId: 'chatID',
			message: 'my message',
		};
		mockExecuteFunctions.getInputData.mockReturnValue(items);
		mockExecuteFunctions.getNode.mockReturnValue(mock<INode>());
		mockExecuteFunctions.getInstanceId.mockReturnValue('instanceId');
		mockExecuteFunctions.getSignedResumeUrl.mockReturnValue(
			'http://localhost/waiting-webhook/nodeID?approved=true&signature=abc',
		);
		mockExecuteFunctions.getNodeParameter.mockImplementation(
			(name, _index, fallback) => parameters[name] ?? fallback,
		);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it.each(['approval', 'freeText', 'customForm'])(
		'offers thread ID and parse mode for %s responses',
		(responseType) => {
			const options = telegram.description.properties.find(
				(field) =>
					field.name === 'options' &&
					field.displayOptions?.show?.operation?.includes(SEND_AND_WAIT_OPERATION) &&
					field.displayOptions?.show?.responseType?.includes(responseType),
			);
			expect(options?.options).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ name: 'message_thread_id', type: 'number' }),
					expect.objectContaining({ name: 'parse_mode', default: 'Markdown' }),
				]),
			);
		},
	);

	it('should send message and put execution to wait', async () => {
		parameters.message = '  my &lt;message&gt;\\nfirst<br>second  ';
		const result = await telegram.execute.call(mockExecuteFunctions);

		expect(result).toEqual([items]);
		expect(genericFunctions.apiRequest).toHaveBeenCalledTimes(1);
		expect(mockExecuteFunctions.putExecutionToWait).toHaveBeenCalledTimes(1);

		expect(genericFunctions.apiRequest).toHaveBeenCalledWith('POST', 'sendMessage', {
			chat_id: 'chatID',
			disable_web_page_preview: true,
			parse_mode: 'Markdown',
			reply_markup: {
				inline_keyboard: [
					[
						{
							text: 'Approve',
							url: 'http://localhost/waiting-webhook/nodeID?approved=true&signature=abc',
						},
					],
				],
			},
			text: 'my <message>\nfirst\nsecond\n\n_This message was sent automatically with _[n8n](https://n8n.io/?utm_source=n8n-internal&utm_medium=powered_by&utm_campaign=n8n-nodes-base.telegram_instanceId)',
		});
	});

	it('sends HTML markup and escaped entities to the selected forum topic', async () => {
		parameters.message = '<b>Approve &lt;release&gt;?</b>';
		parameters.options = { message_thread_id: 123, parse_mode: 'HTML' };

		await telegram.execute.call(mockExecuteFunctions);

		expect(genericFunctions.apiRequest).toHaveBeenCalledWith(
			'POST',
			'sendMessage',
			expect.objectContaining({
				message_thread_id: 123,
				parse_mode: 'HTML',
				text: '<b>Approve &lt;release&gt;?</b>\n\n<em>This message was sent automatically with </em><a href="https://n8n.io/?utm_source=n8n-internal&amp;utm_medium=powered_by&amp;utm_campaign=n8n-nodes-base.telegram_instanceId">n8n</a>',
			}),
		);
	});

	it('preserves MarkdownV2 text and escapes the attribution link destination', async () => {
		parameters.message = '*Release* \\(v2\\.0\\)';
		parameters.options = { parse_mode: 'MarkdownV2' };
		mockExecuteFunctions.getInstanceId.mockReturnValue('instance\\id)');

		await telegram.execute.call(mockExecuteFunctions);

		expect(genericFunctions.apiRequest).toHaveBeenCalledWith(
			'POST',
			'sendMessage',
			expect.objectContaining({
				parse_mode: 'MarkdownV2',
				text: '*Release* \\(v2\\.0\\)\n\n_This message was sent automatically with _[n8n](https://n8n.io/?utm_source=n8n-internal&utm_medium=powered_by&utm_campaign=n8n-nodes-base.telegram_instance%5Cid%29)',
			}),
		);
	});

	it('sends a free-text request without attribution when it is disabled', async () => {
		parameters.responseType = 'freeText';
		parameters.options = { appendAttribution: false, parse_mode: 'HTML', message_thread_id: 123 };
		parameters.message = '<i>Reply here</i>';

		await telegram.execute.call(mockExecuteFunctions);

		expect(genericFunctions.apiRequest).toHaveBeenCalledWith(
			'POST',
			'sendMessage',
			expect.objectContaining({
				message_thread_id: 123,
				text: '<i>Reply here</i>',
				reply_markup: {
					inline_keyboard: [
						[
							{
								text: 'Respond',
								url: 'http://localhost/waiting-webhook/nodeID?approved=true&signature=abc',
							},
						],
					],
				},
			}),
		);
	});

	it('should route API errors to error output when continueOnFail is true', async () => {
		mockExecuteFunctions.continueOnFail.mockReturnValue(true);

		(genericFunctions.apiRequest as Mock).mockRejectedValueOnce(new Error('chat_not_found'));

		const result = await telegram.execute.call(mockExecuteFunctions);

		expect(result).toEqual([[{ json: { error: 'chat_not_found' } }]]);
		expect(mockExecuteFunctions.putExecutionToWait).not.toHaveBeenCalled();
	});

	it('should rethrow API errors when continueOnFail is false', async () => {
		mockExecuteFunctions.continueOnFail.mockReturnValue(false);

		(genericFunctions.apiRequest as Mock).mockRejectedValueOnce(new Error('chat_not_found'));

		await expect(telegram.execute.call(mockExecuteFunctions)).rejects.toThrow('chat_not_found');
		expect(mockExecuteFunctions.putExecutionToWait).not.toHaveBeenCalled();
	});
});

describe('createSendAndWaitMessageBody - chat approval callback references', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('mints an approve callback with decision "a" and a decline callback with decision "d"', () => {
		const context = mock<IExecuteFunctions>();
		context.getApprovalCallbackReference.mockImplementation((decision) =>
			buildHitlCallbackReference('exec-42', decision === 'approve' ? 'a' : 'd', 'secret'),
		);
		context.getInstanceId.mockReturnValue('instanceId');
		context.getSignedResumeUrl.mockImplementation(
			(params) =>
				`http://localhost/waiting-webhook/nodeID?approved=${params?.approved}&signature=abc`,
		);
		context.getNodeParameter.mockImplementation((name: string) => {
			switch (name) {
				case 'chatId':
					return 'chatID';
				case 'options':
					return { message_thread_id: 123 };
				case 'message':
					return 'my message';
				case 'subject':
					return 'my subject';
				case 'approvalOptions.values':
					return {
						approvalType: 'double',
						approveLabel: 'Approve',
						disapproveLabel: 'Decline',
					};
				case 'responseType':
					return 'approval';
				default:
					return {};
			}
		});

		const body = genericFunctions.createSendAndWaitMessageBody(context, true);

		expect(body).toHaveProperty('message_thread_id', 123);

		const buttons = body.reply_markup.inline_keyboard[0] as Array<{
			text: string;
			callback_data: string;
		}>;
		const decisionForLabel = (label: string) => {
			const button = buttons.find((b) => b.text === label);
			return button && parseHitlCallbackReference(button.callback_data)?.decision;
		};

		expect(decisionForLabel('Approve')).toBe('a');
		expect(decisionForLabel('Decline')).toBe('d');
	});
});
