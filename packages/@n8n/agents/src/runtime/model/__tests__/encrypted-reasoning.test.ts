import { APICallError, type ModelMessage } from 'ai';

import type { AgentDbMessage } from '../../../types/sdk/message';
import {
	isEncryptedReasoningRejected,
	rejectedReasoningProvider,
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

const anthropicApiError = (
	message: string,
	{ statusCode = 400, type = 'invalid_request_error' } = {},
) =>
	new APICallError({
		message,
		url: 'https://api.anthropic.com/v1/messages',
		requestBodyValues: {},
		statusCode,
		data: { type: 'error', error: { type, message } },
	});

const PREFIX_MISMATCH_MESSAGE =
	'messages.1.content.0: Invalid signature in thinking block. The block is bound to a different conversation. Content that preceded this block when it was created is missing from this request, starting at messages.0.content.0.';

describe('isEncryptedReasoningRejected / rejectedReasoningProvider', () => {
	it('matches the OpenAI error code, also when wrapped', () => {
		expect(rejectedReasoningProvider(apiError('invalid_encrypted_content'))).toBe('openai');
		expect(isEncryptedReasoningRejected(apiError('invalid_encrypted_content'))).toBe(true);
		expect(
			rejectedReasoningProvider(
				new Error('Model call failed', { cause: apiError('invalid_encrypted_content') }),
			),
		).toBe('openai');
		// A Responses stream reports a failure as an event with the code on it.
		expect(
			rejectedReasoningProvider({
				type: 'error',
				error: { code: 'invalid_encrypted_content' },
			}),
		).toBe('openai');
	});

	it('matches Anthropic invalid thinking block signature errors across shapes', () => {
		expect(rejectedReasoningProvider(anthropicApiError(PREFIX_MISMATCH_MESSAGE))).toBe('anthropic');
		expect(isEncryptedReasoningRejected(anthropicApiError(PREFIX_MISMATCH_MESSAGE))).toBe(true);
		expect(
			rejectedReasoningProvider(
				anthropicApiError('messages.1.content.0: Invalid `signature` in `thinking` block'),
			),
		).toBe('anthropic');
		expect(
			rejectedReasoningProvider(
				anthropicApiError('messages.1.content.0: Invalid `signature` in `redacted_thinking` block'),
			),
		).toBe('anthropic');
		expect(
			rejectedReasoningProvider(
				new Error('Model call failed', {
					cause: anthropicApiError(PREFIX_MISMATCH_MESSAGE),
				}),
			),
		).toBe('anthropic');
		// Anthropic SSE stream error event.
		expect(
			rejectedReasoningProvider({
				type: 'error',
				error: { type: 'invalid_request_error', message: PREFIX_MISMATCH_MESSAGE },
			}),
		).toBe('anthropic');
		// Vertex AI INVALID_ARGUMENT shape.
		expect(
			rejectedReasoningProvider({
				statusCode: 400,
				data: {
					error: { code: 400, status: 'INVALID_ARGUMENT', message: PREFIX_MISMATCH_MESSAGE },
				},
			}),
		).toBe('anthropic');
		// Proxy 400 with unparsed raw responseBody.
		expect(
			rejectedReasoningProvider(
				new APICallError({
					message: 'Bad Request',
					url: 'https://proxy.example.com/v1/messages',
					requestBodyValues: {},
					statusCode: 400,
					responseBody: JSON.stringify({ error: { message: PREFIX_MISMATCH_MESSAGE } }),
				}),
			),
		).toBe('anthropic');
	});

	it('ignores other errors, whatever their message', () => {
		expect(isEncryptedReasoningRejected(apiError('invalid_image'))).toBe(false);
		expect(
			isEncryptedReasoningRejected(
				apiError('server_error', 'The encrypted content could not be verified.'),
			),
		).toBe(false);
		expect(isEncryptedReasoningRejected(new Error('invalid_encrypted_content'))).toBe(false);
		expect(isEncryptedReasoningRejected(new Error(PREFIX_MISMATCH_MESSAGE))).toBe(false);
		expect(
			isEncryptedReasoningRejected(
				anthropicApiError(PREFIX_MISMATCH_MESSAGE, { statusCode: 500, type: 'api_error' }),
			),
		).toBe(false);
		expect(
			isEncryptedReasoningRejected(
				anthropicApiError(
					'messages.1.content.0: thinking or redacted_thinking blocks in the latest assistant message cannot be modified',
				),
			),
		).toBe(false);
		expect(
			isEncryptedReasoningRejected(
				anthropicApiError('messages.1.content.0: Expected thinking, but found tool_use'),
			),
		).toBe(false);
		expect(isEncryptedReasoningRejected(anthropicApiError('Invalid signature'))).toBe(false);
	});
});

describe('stripEncryptedReasoning / withoutEncryptedReasoning', () => {
	it('strips only the targeted provider replay keys while preserving text and other providers', () => {
		const messages: AgentDbMessage[] = [
			{
				id: 'a1',
				createdAt: new Date('2026-01-01'),
				role: 'assistant',
				content: [
					{
						type: 'reasoning',
						text: 'Anthropic thought',
						providerMetadata: { anthropic: { signature: 'sig-1', keepMe: true } },
						providerOptions: {
							anthropic: { signature: 'sig-1', redactedData: 'redacted-1' },
							openai: { itemId: 'rs_1', reasoningEncryptedContent: 'enc-1' },
						},
					},
					{ type: 'text', text: 'Answer' },
				],
			},
		];

		const changed = stripEncryptedReasoning(messages, 'anthropic');
		expect(changed).toHaveLength(1);
		const first = messages[0];
		const reasoning = 'role' in first && first.role === 'assistant' ? first.content[0] : undefined;
		expect(reasoning).toEqual({
			type: 'reasoning',
			text: 'Anthropic thought',
			providerMetadata: { anthropic: { keepMe: true } },
			providerOptions: {
				anthropic: {},
				openai: { itemId: 'rs_1', reasoningEncryptedContent: 'enc-1' },
			},
		});
	});

	it('drops only targeted provider reasoning parts from prepared ModelMessages and returns original reference on no-op', () => {
		const prepared: ModelMessage[] = [
			{ role: 'user', content: [{ type: 'text', text: 'Hi' }] },
			{
				role: 'assistant',
				content: [
					{
						type: 'reasoning',
						text: 'Anthropic thought',
						providerOptions: { anthropic: { signature: 'sig-1' } },
					},
					{
						type: 'reasoning',
						text: '',
						providerOptions: { anthropic: { redactedData: 'redacted-1' } },
					},
					{
						type: 'reasoning',
						text: '',
						providerOptions: { openai: { itemId: 'rs_1', reasoningEncryptedContent: 'enc-1' } },
					},
					{ type: 'text', text: 'Answer' },
				],
			},
		];

		const withoutAnthropic = withoutEncryptedReasoning(prepared, 'anthropic');
		expect(withoutAnthropic).not.toBe(prepared);
		expect(withoutAnthropic[1].content).toEqual([
			{
				type: 'reasoning',
				text: '',
				providerOptions: { openai: { itemId: 'rs_1', reasoningEncryptedContent: 'enc-1' } },
			},
			{ type: 'text', text: 'Answer' },
		]);

		// Calling again for Anthropic is a no-op and preserves the array reference.
		expect(withoutEncryptedReasoning(withoutAnthropic, 'anthropic')).toBe(withoutAnthropic);
	});
});
