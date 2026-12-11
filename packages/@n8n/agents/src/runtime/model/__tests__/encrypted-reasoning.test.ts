import { APICallError } from 'ai';

import type { AgentDbMessage } from '../../../types/sdk/message';
import {
	isEncryptedReasoningRejected,
	stripEncryptedReasoning,
	withoutAnthropicSignatures,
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

const signedReasoning = {
	type: 'reasoning' as const,
	text: 'thinking',
	providerOptions: { anthropic: { signature: 'sig' } },
};

describe('withoutAnthropicSignatures', () => {
	const stored = (providerOptions: Record<string, Record<string, string>>): AgentDbMessage => ({
		id: 'a1',
		createdAt: new Date(),
		role: 'assistant',
		content: [
			{
				type: 'reasoning',
				text: 'thinking',
				providerMetadata: { anthropic: { signature: 'sig' } },
				providerOptions,
			},
		],
	});

	it('returns a copy without the Anthropic signature and leaves the stored message alone', () => {
		const message = stored({ anthropic: { signature: 'sig' } });
		const result = withoutAnthropicSignatures(message);
		expect(JSON.stringify(result)).not.toContain('"sig"');
		expect(JSON.stringify(message)).toContain('"sig"');
	});

	it('keeps other providers replay data and messages without a signature', () => {
		const openai = stored({ openai: { reasoningEncryptedContent: 'enc' } });
		expect(JSON.stringify(withoutAnthropicSignatures(openai))).toContain('enc');
		const plain: AgentDbMessage = {
			id: 'u1',
			createdAt: new Date(),
			role: 'user',
			content: [{ type: 'text', text: 'hi' }],
		};
		expect(withoutAnthropicSignatures(plain)).toBe(plain);
	});
});

describe('withoutEncryptedReasoning', () => {
	it('drops Anthropic signed reasoning from a retried request', () => {
		const result = withoutEncryptedReasoning([
			{ role: 'assistant', content: [signedReasoning, { type: 'text', text: 'hi' }] },
		]);
		expect(result).toEqual([{ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }]);
	});
});

describe('stripEncryptedReasoning', () => {
	it('removes Anthropic signatures from stored messages in place', () => {
		const message = {
			id: 'a1',
			createdAt: new Date(),
			role: 'assistant' as const,
			content: [
				{
					type: 'reasoning' as const,
					text: 'thinking',
					providerMetadata: { anthropic: { signature: 'sig' } },
					providerOptions: { anthropic: { signature: 'sig' } },
				},
			],
		};
		expect(stripEncryptedReasoning([message])).toHaveLength(1);
		expect(JSON.stringify(message)).not.toContain('sig"');
	});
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

	it('matches Anthropic rejecting a signed thinking block, also when wrapped', () => {
		const message =
			'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.';
		const anthropicError = new APICallError({
			message,
			url: 'https://api.anthropic.com/v1/messages',
			requestBodyValues: {},
			statusCode: 400,
		});
		expect(isEncryptedReasoningRejected(anthropicError)).toBe(true);
		expect(
			isEncryptedReasoningRejected(new Error('Model call failed', { cause: anthropicError })),
		).toBe(true);
		expect(isEncryptedReasoningRejected(new Error('Invalid signature in thinking block'))).toBe(
			true,
		);
	});

	it('ignores other Anthropic errors', () => {
		expect(isEncryptedReasoningRejected(new Error('messages.0.content.0: Invalid image'))).toBe(
			false,
		);
	});

	it('ignores other errors, whatever their message', () => {
		expect(isEncryptedReasoningRejected(apiError('invalid_image'))).toBe(false);
		expect(
			isEncryptedReasoningRejected(
				apiError('server_error', 'The encrypted content could not be verified.'),
			),
		).toBe(false);
		expect(isEncryptedReasoningRejected(new Error('invalid_encrypted_content'))).toBe(false);
	});
});
