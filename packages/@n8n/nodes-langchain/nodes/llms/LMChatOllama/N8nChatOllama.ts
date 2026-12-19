import { ChatOllama, type ChatOllamaInput } from '@langchain/ollama';

export class N8nChatOllama extends ChatOllama {
	private readonly failedAttemptHandler: ChatOllamaInput['onFailedAttempt'];

	constructor(fields: ChatOllamaInput) {
		super(fields);
		this.failedAttemptHandler = fields.onFailedAttempt;

		if (fields.streaming === false) {
			const client = this.client;
			const chat = client.chat.bind(client);

			// ChatOllama still requests streaming unconditionally. Adapt its streaming
			// overload so the SDK keeps assembling messages, tools, and usage metadata.
			client.chat = (async (request: Parameters<typeof client.chat>[0]) => {
				if (!request.stream) return await chat({ ...request, stream: false });

				const response = await chat({ ...request, stream: false });
				return (async function* () {
					yield response;
				})();
			}) as typeof client.chat;
		}
	}

	async *_streamResponseChunks(...args: Parameters<ChatOllama['_streamResponseChunks']>) {
		try {
			yield* super._streamResponseChunks(...args);
		} catch (error) {
			// ChatOllama bypasses AsyncCaller. Apply n8n's error classification here.
			await this.failedAttemptHandler?.(error);

			throw error;
		}
	}
}
