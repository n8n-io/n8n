import { AsyncCaller, type FailedAttemptHandler } from '@langchain/core/utils/async_caller';
import { ChatMistralAI, type ChatMistralAIInput } from '@langchain/mistralai';
import { Mistral } from '@mistralai/mistralai';
import type { ChatCompletionRequest } from '@mistralai/mistralai/models/components/chatcompletionrequest.js';
import type { ChatCompletionResponse } from '@mistralai/mistralai/models/components/chatcompletionresponse.js';
import type { ChatCompletionStreamRequest } from '@mistralai/mistralai/models/components/chatcompletionstreamrequest.js';
import type { CompletionEvent } from '@mistralai/mistralai/models/components/completionevent.js';
import { isRecord } from '@n8n/utils/is-record';

export class N8nChatMistralAI extends ChatMistralAI {
	private readonly failedAttemptHandler: FailedAttemptHandler | undefined;

	constructor(fields: ChatMistralAIInput & { onFailedAttempt?: FailedAttemptHandler }) {
		const { onFailedAttempt, ...rest } = fields;
		super(rest);
		this.failedAttemptHandler = onFailedAttempt;
	}

	// ChatMistralAI builds its own AsyncCaller and drops onFailedAttempt, so n8n's
	// error classification never runs and provider errors reach the workflow unwrapped.
	// Rebuild the caller with n8n's handler. Mirrors upstream 1.1.0 otherwise.
	async completionWithRetry(
		input: ChatCompletionStreamRequest,
		streaming: true,
	): Promise<AsyncIterable<CompletionEvent>>;

	async completionWithRetry(
		input: ChatCompletionRequest,
		streaming: false,
	): Promise<ChatCompletionResponse>;

	async completionWithRetry(
		input: ChatCompletionRequest | ChatCompletionStreamRequest,
		streaming: boolean,
	): Promise<AsyncIterable<CompletionEvent> | ChatCompletionResponse> {
		const caller = new AsyncCaller({
			maxRetries: this.maxRetries,
			onFailedAttempt: this.failedAttemptHandler,
		});
		const client = new Mistral({
			apiKey: this.apiKey,
			serverURL: this.serverURL,
			...(this.httpClient ? { httpClient: this.httpClient } : {}),
		});

		return await caller.call(async () => {
			try {
				let res: AsyncIterable<CompletionEvent> | ChatCompletionResponse;
				if (streaming) {
					// The Mistral SDK requires `stream: true` to be explicitly set
					// in the request body for streaming to work properly
					res = await client.chat.stream({ ...input, stream: true });
				} else {
					res = await client.chat.complete(input);
				}
				return res;
			} catch (error) {
				if (
					error instanceof Error &&
					!hasNumericStatus(error) &&
					(error.message.includes('status: 400') ||
						error.message.toLowerCase().includes('status 400') ||
						error.message.includes('validation failed'))
				) {
					// Client-side validation errors carry no HTTP status. Mark them as 400
					// so the failed-attempt handler does not retry them.
					Object.assign(error, { status: 400 });
				}
				throw error;
			}
		});
	}
}

const hasNumericStatus = (error: unknown) => {
	if (!isRecord(error)) return false;
	const { status, statusCode } = error;
	return typeof status === 'number' || typeof statusCode === 'number';
};
