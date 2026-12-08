import { APICallError, type ModelMessage } from 'ai';

import type { Message } from '../../../types/sdk/message';
import {
	isEncryptedReasoningRejected,
	stripEncryptedReasoning,
	withoutEncryptedReasoning,
} from '../encrypted-reasoning';

const apiError = (code: string, message = 'Bad request') =>
	new APICallError({
		message,
		url: 'https://api.openai.com/v1/responses',
		requestBodyValues: {},
		statusCode: 400,
		data: { error: { type: 'invalid_request_error', code } },
	});

const anthropicSignatureError = (
	message = 'Invalid signature in thinking block. The block is bound to a different conversation.',
) =>
	new APICallError({
		message,
		url: 'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/anthropic/models/claude-opus-4-8:streamRawPredict',
		requestBodyValues: {},
		statusCode: 400,
		data: { type: 'error', error: { type: 'invalid_request_error', message } },
	});

describe('isEncryptedReasoningRejected', () => {
	it('matches the OpenAI error code, also when wrapped', () => {
		expect(isEncryptedReasoningRejected(apiError('invalid_encrypted_content'))).toBe(true);
		expect(
			isEncryptedReasoningRejected(
				new Error('Model call failed', { cause: apiError('invalid_encrypted_content') }),
			),
		).toBe(true);
		// A Responses stream reports a failure as an event with the code on it.
		expect(
			isEncryptedReasoningRejected({ type: 'error', error: { code: 'invalid_encrypted_content' } }),
		).toBe(true);
	});

	it('matches Anthropic and Vertex thinking-block signature errors', () => {
		expect(isEncryptedReasoningRejected(anthropicSignatureError())).toBe(true);
		expect(
			isEncryptedReasoningRejected(
				anthropicSignatureError(
					'Invalid `signature` in `thinking` block. The block is bound to a different conversation.',
				),
			),
		).toBe(true);
		expect(
			isEncryptedReasoningRejected(
				anthropicSignatureError('Invalid data in `redacted_thinking` block.'),
			),
		).toBe(true);
		expect(
			isEncryptedReasoningRejected({
				type: 'error',
				error: {
					type: 'invalid_request_error',
					message: 'Invalid signature in thinking block.',
				},
			}),
		).toBe(true);
	});

	it('ignores other errors, whatever their message', () => {
		expect(isEncryptedReasoningRejected(apiError('invalid_image'))).toBe(false);
		expect(
			isEncryptedReasoningRejected(
				apiError('server_error', 'The encrypted content could not be verified.'),
			),
		).toBe(false);
		expect(isEncryptedReasoningRejected(new Error('invalid_encrypted_content'))).toBe(false);
		expect(isEncryptedReasoningRejected(new Error('Invalid signature in thinking block.'))).toBe(
			false,
		);
	});
});

describe('stripEncryptedReasoning / withoutEncryptedReasoning (Anthropic)', () => {
	it('strips anthropic signature and redactedData from stored reasoning blocks', () => {
		const assistantMessage: { id: string; createdAt: Date } & Message = {
			id: 'msg-1',
			role: 'assistant',
			createdAt: new Date(),
			content: [
				{
					type: 'reasoning',
					text: 'thought',
					providerMetadata: { anthropic: { signature: 'sig-1', other: 'keep' } },
					providerOptions: { anthropic: { signature: 'sig-1' } },
				},
				{
					type: 'reasoning',
					text: '',
					providerMetadata: { anthropic: { redactedData: 'opaque-1' } },
				},
				{ type: 'text', text: 'answer' },
			],
		};

		const changed = stripEncryptedReasoning([assistantMessage]);
		expect(changed).toHaveLength(1);
		expect(assistantMessage.content).toEqual([
			{
				type: 'reasoning',
				text: 'thought',
				providerMetadata: { anthropic: { other: 'keep' } },
				providerOptions: { anthropic: {} },
			},
			{
				type: 'reasoning',
				text: '',
				providerMetadata: { anthropic: {} },
				providerOptions: undefined,
			},
			{ type: 'text', text: 'answer' },
		]);
	});

	it('drops anthropic signed and redacted reasoning parts from prepared messages', () => {
		const prepared: ModelMessage[] = [
			{ role: 'user', content: 'hi' },
			{
				role: 'assistant',
				content: [
					{
						type: 'reasoning',
						text: 'thought',
						providerOptions: { anthropic: { signature: 's1' } },
					},
					{
						type: 'reasoning',
						text: '',
						providerOptions: { anthropic: { redactedData: 'r1' } },
					},
					{ type: 'text', text: 'hello' },
				],
			},
		];

		expect(withoutEncryptedReasoning(prepared)).toEqual([
			{ role: 'user', content: 'hi' },
			{ role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
		]);
	});

	it('preserves Anthropic signed thinking on the final assistant tool-call message of an open tool loop', () => {
		const earlier: { id: string; createdAt: Date } & Message = {
			id: 'msg-1',
			role: 'assistant',
			createdAt: new Date(),
			content: [
				{
					type: 'reasoning',
					text: 'old thought',
					providerMetadata: { anthropic: { signature: 'sig-old' } },
					providerOptions: { anthropic: { signature: 'sig-old' } },
				},
				{ type: 'text', text: 'first answer' },
			],
		};
		const userFollowUp: { id: string; createdAt: Date } & Message = {
			id: 'msg-2',
			role: 'user',
			createdAt: new Date(),
			content: [{ type: 'text', text: 'run the tool' }],
		};
		const openToolCall: { id: string; createdAt: Date } & Message = {
			id: 'msg-3',
			role: 'assistant',
			createdAt: new Date(),
			content: [
				{
					type: 'reasoning',
					text: 'current thought',
					providerMetadata: { anthropic: { signature: 'sig-current' } },
					providerOptions: { anthropic: { signature: 'sig-current' } },
				},
				{
					type: 'tool-call',
					toolCallId: 'call-1',
					toolName: 'search',
					input: {},
					state: 'resolved',
					output: 'ok',
				},
			],
		};

		const changed = stripEncryptedReasoning([earlier, userFollowUp, openToolCall]);
		expect(changed).toEqual([earlier]);
		expect(earlier.content[0]).toEqual({
			type: 'reasoning',
			text: 'old thought',
			providerMetadata: { anthropic: {} },
			providerOptions: { anthropic: {} },
		});
		expect(openToolCall.content[0]).toEqual({
			type: 'reasoning',
			text: 'current thought',
			providerMetadata: { anthropic: { signature: 'sig-current' } },
			providerOptions: { anthropic: { signature: 'sig-current' } },
		});

		const prepared: ModelMessage[] = [
			{ role: 'user', content: 'hi' },
			{
				role: 'assistant',
				content: [
					{
						type: 'reasoning',
						text: 'old thought',
						providerOptions: { anthropic: { signature: 'sig-old' } },
					},
					{ type: 'text', text: 'first answer' },
				],
			},
			{ role: 'user', content: 'run the tool' },
			{
				role: 'assistant',
				content: [
					{
						type: 'reasoning',
						text: 'current thought',
						providerOptions: { anthropic: { signature: 'sig-current' } },
					},
					{
						type: 'tool-call',
						toolCallId: 'call-1',
						toolName: 'search',
						input: {},
					},
				],
			},
			{
				role: 'tool',
				content: [
					{
						type: 'tool-result',
						toolCallId: 'call-1',
						toolName: 'search',
						output: { type: 'text', value: 'ok' },
					},
				],
			},
		];

		expect(withoutEncryptedReasoning(prepared)).toEqual([
			{ role: 'user', content: 'hi' },
			{ role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
			{ role: 'user', content: 'run the tool' },
			prepared[3],
			prepared[4],
		]);
	});
});
