import { Container } from '@n8n/di';
import {
	buildHitlCallbackReference,
	HITL_CALLBACK_PREFIX_V2,
	InstanceSettings,
	markTelegramInteractionRequest,
} from 'n8n-core';
import type { IWebhookFunctions } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type * as _sendAndWaitUtils from '../../../../utils/sendAndWait/utils';

const TEST_HMAC_SECRET = 'test-hmac-secret';

const ACCESS_TOKEN = '123456:test-bot-token';

vi.mock('../../GenericFunctions', async () => {
	const originalModule = await vi.importActual<typeof genericFunctions>('../../GenericFunctions');
	return {
		...originalModule,
		apiRequest: vi.fn(),
	};
});

vi.mock('../../../../utils/sendAndWait/utils', async () => {
	const originalModule = await vi.importActual<typeof _sendAndWaitUtils>(
		'../../../../utils/sendAndWait/utils',
	);
	return {
		...originalModule,
		sendAndWaitWebhook: vi.fn(),
	};
});

// Imported after the mocks above so both bind to the mocked implementations.
import { sendAndWaitWebhook } from '../../../../utils/sendAndWait/utils';
import * as genericFunctions from '../../GenericFunctions';
import { deriveHitlSecretToken, deriveLegacyHitlSecretToken } from '../../hitl/tokens';
import { telegramSendAndWaitWebhook } from '../../hitl/webhook';

const VALID_SECRET_TOKEN = deriveHitlSecretToken(ACCESS_TOKEN);

function makeCallbackQueryBody(overrides: Record<string, unknown> = {}) {
	return {
		callback_query: {
			id: 'cbq-1',
			data: buildHitlCallbackReference('42', 'wait-1', 'a', TEST_HMAC_SECRET),
			from: { id: 777, username: 'ada', first_name: 'Ada', last_name: 'Lovelace' },
			message: { message_id: 55, chat: { id: 999 }, text: 'Approve this?' },
			...overrides,
		},
	};
}

describe('telegramSendAndWaitWebhook', () => {
	let webhookFns: ReturnType<typeof mock<IWebhookFunctions>>;

	beforeEach(() => {
		vi.clearAllMocks();
		webhookFns = mock<IWebhookFunctions>();
		webhookFns.getCredentials.mockResolvedValue({ accessToken: ACCESS_TOKEN });
		// A real webhook always has a request object; unflagged means "not the fixed HITL route".
		webhookFns.getRequestObject.mockReturnValue(mock());
	});

	it('delegates to the shared sendAndWaitWebhook when chatApproval is off', async () => {
		(sendAndWaitWebhook as Mock).mockResolvedValue({ noWebhookResponse: true });
		webhookFns.getBodyData.mockReturnValue({});
		webhookFns.getNodeParameter.mockReturnValue(false);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(sendAndWaitWebhook).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('delegates without crashing for a classic link-button GET click, whose body is undefined', async () => {
		// A GET request never populates req.body: getBodyData() returns undefined here,
		// not {} (regression: a bare `bodyData.callback_query` read would throw).
		(sendAndWaitWebhook as Mock).mockResolvedValue({ noWebhookResponse: true });
		webhookFns.getBodyData.mockReturnValue(undefined as never);
		webhookFns.getNodeParameter.mockReturnValue(false);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(sendAndWaitWebhook).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('responds 403 without delegating when a fixed-route request resumes a node with chatApproval off', async () => {
		const req = {};
		markTelegramInteractionRequest(req);
		webhookFns.getRequestObject.mockReturnValue(req as never);
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockReturnValue(false);
		const status = vi.fn().mockReturnThis();
		const send = vi.fn().mockReturnThis();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(sendAndWaitWebhook).not.toHaveBeenCalled();
		expect(status).toHaveBeenCalledWith(403);
		// No workflowData: the execution stays waiting.
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('responds 403 without delegating when a fixed-route request has no callback_query and chatApproval is on', async () => {
		const req = {};
		markTelegramInteractionRequest(req);
		webhookFns.getRequestObject.mockReturnValue(req as never);
		webhookFns.getBodyData.mockReturnValue(undefined as never);
		webhookFns.getNodeParameter.mockImplementation((name: unknown) =>
			name === 'chatApproval' ? true : undefined,
		);
		const status = vi.fn().mockReturnThis();
		const send = vi.fn().mockReturnThis();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(sendAndWaitWebhook).not.toHaveBeenCalled();
		expect(status).toHaveBeenCalledWith(403);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('still delegates for a link-button request with chatApproval off when it did not arrive on the fixed route', async () => {
		(sendAndWaitWebhook as Mock).mockResolvedValue({ noWebhookResponse: true });
		webhookFns.getRequestObject.mockReturnValue(mock());
		webhookFns.getBodyData.mockReturnValue({});
		webhookFns.getNodeParameter.mockReturnValue(false);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(sendAndWaitWebhook).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('delegates to the shared sendAndWaitWebhook for a non-callback request even when chatApproval is on', async () => {
		(sendAndWaitWebhook as Mock).mockResolvedValue({ noWebhookResponse: true });
		webhookFns.getBodyData.mockReturnValue({});
		webhookFns.getNodeParameter.mockImplementation((name: unknown) =>
			name === 'chatApproval' ? true : undefined,
		);

		await telegramSendAndWaitWebhook.call(webhookFns);

		expect(sendAndWaitWebhook).toHaveBeenCalledTimes(1);
	});

	it('responds 400 and does not resume when the callback data is not a recognizable reference', async () => {
		webhookFns.getBodyData.mockReturnValue({ callback_query: { id: 'cbq-1', data: 'garbage' } });
		webhookFns.getNodeParameter.mockImplementation((name: unknown) =>
			name === 'chatApproval' ? true : undefined,
		);
		const status = vi.fn().mockReturnThis();
		const send = vi.fn();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(status).toHaveBeenCalledWith(400);
		expect(result).toEqual({ noWebhookResponse: true });
		expect(genericFunctions.apiRequest).not.toHaveBeenCalled();
	});

	it('fails closed when the credential has no access token', async () => {
		webhookFns.getCredentials.mockResolvedValue({ accessToken: '' });
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown) =>
			name === 'chatApproval' ? true : undefined,
		);
		webhookFns.getHeaderData.mockReturnValue({ 'x-telegram-bot-api-secret-token': '' });

		await expect(telegramSendAndWaitWebhook.call(webhookFns)).rejects.toThrow(
			'The Telegram credential has no access token',
		);
		expect(genericFunctions.apiRequest).not.toHaveBeenCalled();
	});

	it('resumes on the secret token a bot still holds from before the derivation changed', async () => {
		Container.set(InstanceSettings, { hmacSignatureSecret: 'instance-secret' } as InstanceSettings);
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'keepMessage';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': deriveLegacyHitlSecretToken(ACCESS_TOKEN),
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(
			(result as { workflowData: Array<Array<{ json: { data: { approved: boolean } } }>> })
				.workflowData[0][0].json.data.approved,
		).toBe(true);
	});

	it('responds 403 and does not resume when the secret-token header is wrong', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown) =>
			name === 'chatApproval' ? true : undefined,
		);
		webhookFns.getHeaderData.mockReturnValue({ 'x-telegram-bot-api-secret-token': 'wrong' });
		const status = vi.fn().mockReturnThis();
		const send = vi.fn();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(status).toHaveBeenCalledWith(403);
		expect(result).toEqual({ noWebhookResponse: true });
		expect(genericFunctions.apiRequest).not.toHaveBeenCalled();
	});

	it('responds 403 and does not resume when the secret-token header does not match the credential access token', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation(((name: string, fallback: unknown) =>
			name === 'chatApproval' ? true : fallback) as never);
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': deriveHitlSecretToken('123456:other-token'),
		});
		const status = vi.fn().mockReturnThis();
		const send = vi.fn();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(status).toHaveBeenCalledWith(403);
		expect(result).toEqual({ noWebhookResponse: true });
		expect(genericFunctions.apiRequest).not.toHaveBeenCalled();
		expect(sendAndWaitWebhook).not.toHaveBeenCalled();
	});

	it('responds 403 and does not resume when the secret-token header is missing', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown) =>
			name === 'chatApproval' ? true : undefined,
		);
		webhookFns.getHeaderData.mockReturnValue({});
		const status = vi.fn().mockReturnThis();
		const send = vi.fn();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(status).toHaveBeenCalledWith(403);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('answers with an unauthorized alert, responds 200, and does not resume when the approver list rejects the sender', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody({ from: { id: 111 } }));
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'approverIds') return '777, 888';
			if (name === 'unauthorizedReplyText') return 'Nope.';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});
		const status = vi.fn().mockReturnThis();
		const send = vi.fn();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(genericFunctions.apiRequest).toHaveBeenCalledTimes(1);
		expect(genericFunctions.apiRequest).toHaveBeenCalledWith('POST', 'answerCallbackQuery', {
			callback_query_id: 'cbq-1',
			text: 'Nope.',
			show_alert: true,
		});
		// Telegram must get a response here, or it times out and retries the tap.
		expect(status).toHaveBeenCalledWith(200);
		expect(send).toHaveBeenCalledWith('');
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('acknowledges, edits the message, and resumes with approved: true and the responder', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'showOutcome';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(genericFunctions.apiRequest).not.toHaveBeenCalled();
		expect(webhookFns.logHitlResponse).not.toHaveBeenCalled();
		await result.afterResume?.();

		expect(genericFunctions.apiRequest).toHaveBeenCalledWith('POST', 'answerCallbackQuery', {
			callback_query_id: 'cbq-1',
		});
		expect(genericFunctions.apiRequest).toHaveBeenCalledWith('POST', 'editMessageText', {
			chat_id: 999,
			message_id: 55,
			text: 'Approve this?\n\n✅ Approved by Ada Lovelace',
		});
		expect(result).toEqual({
			afterResume: expect.any(Function),
			webhookResponse: '',
			workflowData: [
				[
					{
						json: {
							data: {
								approved: true,
								responder: {
									id: '777',
									username: 'ada',
									name: 'Ada Lovelace',
									source: 'telegram',
								},
								chatId: 999,
								messageId: 55,
								respondedAt: expect.any(String),
							},
						},
					},
				],
			],
		});
	});

	it('resumes with approved: false for a decline decision', async () => {
		webhookFns.getBodyData.mockReturnValue(
			makeCallbackQueryBody({
				data: buildHitlCallbackReference('42', 'wait-1', 'd', TEST_HMAC_SECRET),
			}),
		);
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'keepMessage';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(
			(result as { workflowData: Array<Array<{ json: { data: { approved: boolean } } }>> })
				.workflowData[0][0].json.data.approved,
		).toBe(false);
	});

	it('resumes with the decision of an engine v2 reference, which names a step', async () => {
		webhookFns.getBodyData.mockReturnValue(
			makeCallbackQueryBody({ data: `${HITL_CALLBACK_PREFIX_V2}AZJqTn9ccACAAAAAAAAAAQ|d|mac` }),
		);
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'keepMessage';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);

		expect(
			(result as { workflowData: Array<Array<{ json: { data: { approved: boolean } } }>> })
				.workflowData[0][0].json.data.approved,
		).toBe(false);
	});

	it('removes the buttons without an outcome message when postDecisionBehavior is removeButtons', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'removeButtons';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);
		await result.afterResume?.();

		expect(genericFunctions.apiRequest).toHaveBeenCalledWith('POST', 'editMessageReplyMarkup', {
			chat_id: 999,
			message_id: 55,
			reply_markup: { inline_keyboard: [] },
		});
		expect(genericFunctions.apiRequest).not.toHaveBeenCalledWith(
			'POST',
			'editMessageText',
			expect.anything(),
		);
	});

	it('emits an actioned telemetry event with authorized: true on an authorized approval', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'showOutcome';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);
		await result.afterResume?.();

		expect(webhookFns.logHitlResponse).toHaveBeenCalledWith({ approved: true, authorized: true });
	});

	it('emits an actioned telemetry event with approved: false for a decline', async () => {
		webhookFns.getBodyData.mockReturnValue(
			makeCallbackQueryBody({
				data: buildHitlCallbackReference('42', 'wait-1', 'd', TEST_HMAC_SECRET),
			}),
		);
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'keepMessage';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);
		await result.afterResume?.();

		expect(webhookFns.logHitlResponse).toHaveBeenCalledWith({ approved: false, authorized: true });
	});

	it('emits an actioned telemetry event with authorized: false when the approver list rejects the sender', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody({ from: { id: 111 } }));
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'approverIds') return '777, 888';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});
		const status = vi.fn().mockReturnThis();
		const send = vi.fn();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		await telegramSendAndWaitWebhook.call(webhookFns);

		expect(webhookFns.logHitlResponse).toHaveBeenCalledWith({ approved: true, authorized: false });
	});

	it('emits no telemetry event when delegating to the shared handler (standard link button)', async () => {
		(sendAndWaitWebhook as Mock).mockResolvedValue({ noWebhookResponse: true });
		webhookFns.getBodyData.mockReturnValue({});
		webhookFns.getNodeParameter.mockReturnValue(false);

		await telegramSendAndWaitWebhook.call(webhookFns);

		expect(webhookFns.logHitlResponse).not.toHaveBeenCalled();
	});

	it('emits no telemetry event for an unrecognizable callback reference (400)', async () => {
		webhookFns.getBodyData.mockReturnValue({ callback_query: { id: 'cbq-1', data: 'garbage' } });
		webhookFns.getNodeParameter.mockImplementation((name: unknown) =>
			name === 'chatApproval' ? true : undefined,
		);
		const status = vi.fn().mockReturnThis();
		const send = vi.fn();
		webhookFns.getResponseObject.mockReturnValue({ status, send } as never);

		await telegramSendAndWaitWebhook.call(webhookFns);

		expect(webhookFns.logHitlResponse).not.toHaveBeenCalled();
	});

	it('does not edit the message when postDecisionBehavior is keepMessage', async () => {
		webhookFns.getBodyData.mockReturnValue(makeCallbackQueryBody());
		webhookFns.getNodeParameter.mockImplementation((name: unknown, fallback?: unknown) => {
			if (name === 'chatApproval') return true;
			if (name === 'postDecisionBehavior') return 'keepMessage';
			return fallback as never;
		});
		webhookFns.getHeaderData.mockReturnValue({
			'x-telegram-bot-api-secret-token': VALID_SECRET_TOKEN,
		});

		const result = await telegramSendAndWaitWebhook.call(webhookFns);
		await result.afterResume?.();

		expect(genericFunctions.apiRequest).toHaveBeenCalledTimes(1); // ack only
		expect(genericFunctions.apiRequest).toHaveBeenCalledWith('POST', 'answerCallbackQuery', {
			callback_query_id: 'cbq-1',
		});
	});
});

describe('deriveHitlSecretToken', () => {
	it('derives the registered value from the bot token alone', () => {
		// Pinned: the data plane registers this value and the control plane checks it.
		expect(deriveHitlSecretToken('123:abc')).toBe('WPKjqiNTOuImrBtLZo-_icC3OUZkkWhYKHml3Meplfc');
	});
});
