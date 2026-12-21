import { get, post, postWithFiles } from '@n8n/chat/api/generic';
import type {
	ChatOptions,
	LoadPreviousSessionResponse,
	SendMessageResponse,
	StructuredChunk,
} from '@n8n/chat/types';

function getCurrentPageQuery(): Record<string, string | string[]> | undefined {
	if (typeof window === 'undefined') {
		return undefined;
	}

	const params = new URLSearchParams(window.location.search);
	if (params.size === 0) {
		return undefined;
	}

	const query: Record<string, string | string[]> = Object.create(null);
	for (const [key, value] of params.entries()) {
		if (key === 'n8nShellInner') {
			continue;
		}

		const existing = query[key];
		if (existing === undefined) {
			query[key] = value;
			continue;
		}

		if (Array.isArray(existing)) {
			existing.push(value);
			continue;
		}

		query[key] = [existing, value];
	}

	return Object.keys(query).length > 0 ? query : undefined;
}

export async function loadPreviousSession(sessionId: string, options: ChatOptions) {
	const method = options.webhookConfig?.method === 'POST' ? post : get;
	const response = await method<LoadPreviousSessionResponse>(
		`${options.webhookUrl}`,
		{
			action: 'loadPreviousSession',
			[options.chatSessionKey as string]: sessionId,
			...(options.metadata ? { metadata: options.metadata } : {}),
		},
		{
			headers: options.webhookConfig?.headers,
		},
	);
	return response.data;
}

type WebhookReply = SendMessageResponse & { meta?: { code?: string } };

export async function sendMessage(
	message: string,
	files: File[],
	sessionId: string,
	options: ChatOptions,
) {
	const query = getCurrentPageQuery();
	const body = {
		action: 'sendMessage',
		[options.chatSessionKey as string]: sessionId,
		[options.chatInputKey as string]: message,
		...(query ? { chatQueryParameters: query } : {}),
		...(options.metadata ? { metadata: options.metadata } : {}),
	};
	const request = { headers: options.webhookConfig?.headers };
	const method = options.webhookConfig?.method === 'POST' ? post : get;
	const { status, data } =
		files.length > 0
			? await postWithFiles<WebhookReply>(options.webhookUrl, body, files, request)
			: await method<WebhookReply>(options.webhookUrl, body, request);

	// Workflows can return custom non-2xx replies. Only mark public policy refusals.
	if (
		(status === 403 || status === 429 || status === 503) &&
		data?.meta?.code === 'policy_refusal' &&
		typeof data.message === 'string' &&
		data.message.length > 0
	) {
		return { ...data, message: `Error: ${data.message}` };
	}

	return data;
}

const PROXY_TIMEOUT_ERROR_MESSAGE =
	'A proxy timeout occurred while waiting for the response. The workflow may still be running — check the execution list for results.';

function isProxyErrorHtml(line: string): boolean {
	return line.includes('<!DOCTYPE') || line.includes('<html') || line.includes('</html>');
}

// Create a transform stream that parses newline-delimited JSON
function createLineParser(): TransformStream<Uint8Array, StructuredChunk> {
	let buffer = '';
	// Once an HTML error page is detected (e.g. Cloudflare 524), all subsequent
	// non-JSON lines are suppressed and a single user-facing error is emitted.
	let insideHtmlError = false;
	let htmlErrorEmitted = false;
	const decoder = new TextDecoder();

	return new TransformStream({
		transform(chunk, controller) {
			buffer += decoder.decode(chunk, { stream: true });

			// Process all complete lines in the buffer
			const lines = buffer.split('\n');
			buffer = lines.pop() ?? ''; // Keep incomplete line in buffer

			for (const line of lines) {
				if (line.trim()) {
					try {
						const parsed = JSON.parse(line) as StructuredChunk;
						insideHtmlError = false;
						controller.enqueue(parsed);
					} catch (error) {
						if (isProxyErrorHtml(line)) {
							insideHtmlError = true;
						}
						if (insideHtmlError) {
							if (!htmlErrorEmitted) {
								htmlErrorEmitted = true;
								controller.enqueue({
									type: 'error',
									content: PROXY_TIMEOUT_ERROR_MESSAGE,
								} as StructuredChunk);
							}
							continue;
						}
						// Handle non-JSON lines as plain text
						controller.enqueue({
							type: 'item',
							content: line,
						} as StructuredChunk);
					}
				}
			}
		},

		flush(controller) {
			// Process any remaining buffer content
			if (buffer.trim() && !insideHtmlError) {
				try {
					const parsed = JSON.parse(buffer) as StructuredChunk;
					controller.enqueue(parsed);
				} catch (error) {
					if (isProxyErrorHtml(buffer)) {
						if (!htmlErrorEmitted) {
							controller.enqueue({
								type: 'error',
								content: PROXY_TIMEOUT_ERROR_MESSAGE,
							} as StructuredChunk);
						}
						return;
					}
					controller.enqueue({
						type: 'item',
						content: buffer,
					} as StructuredChunk);
				}
			}
		},
	});
}

export interface StreamingEventHandlers {
	onBeginMessage: (nodeId: string, runIndex?: number) => void;
	onChunk: (chunk: string, nodeId?: string, runIndex?: number) => void;
	onEndMessage: (nodeId: string, runIndex?: number) => void | Promise<void>;
}

export async function sendMessageStreaming(
	message: string,
	files: File[],
	sessionId: string,
	options: ChatOptions,
	handlers: StreamingEventHandlers,
): Promise<{ hasReceivedChunks: boolean }> {
	// Build request
	const response = await (files.length > 0
		? sendWithFiles(message, files, sessionId, options)
		: sendTextOnly(message, sessionId, options));

	if (!response.ok) {
		const errorText = await response.text();
		console.error('HTTP error response:', response.status, errorText);
		throw new Error(`Error while sending message. Error: ${errorText}`);
	}

	if (!response.body) {
		throw new Error('Response body is not readable');
	}

	// Process the stream
	const reader = response.body.pipeThrough(createLineParser()).getReader();
	let hasReceivedChunks = false;

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			const nodeId = value.metadata?.nodeId || 'unknown';
			const runIndex = value.metadata?.runIndex;

			switch (value.type) {
				case 'begin':
					handlers.onBeginMessage(nodeId, runIndex);
					break;
				case 'item':
					hasReceivedChunks = true;
					handlers.onChunk(value.content ?? '', nodeId, runIndex);
					break;
				case 'end':
					await handlers.onEndMessage(nodeId, runIndex);
					break;
				case 'error':
					hasReceivedChunks = true;
					handlers.onChunk(`Error: ${value.content ?? 'Unknown error'}`, nodeId, runIndex);
					await handlers.onEndMessage(nodeId, runIndex);
					break;
			}
		}
	} finally {
		reader.releaseLock();
	}

	return { hasReceivedChunks };
}

// Helper function for file uploads
async function sendWithFiles(
	message: string,
	files: File[],
	sessionId: string,
	options: ChatOptions,
): Promise<Response> {
	const formData = new FormData();
	const query = getCurrentPageQuery();
	formData.append('action', 'sendMessage');
	formData.append(options.chatSessionKey as string, sessionId);
	formData.append(options.chatInputKey as string, message);

	if (query) {
		formData.append('chatQueryParameters', JSON.stringify(query));
	}

	if (options.metadata) {
		formData.append('metadata', JSON.stringify(options.metadata));
	}

	for (const file of files) {
		formData.append('files', file);
	}

	// Exclude Content-Type to let the browser set it with the multipart boundary
	const headers: Record<string, string> = {
		Accept: 'text/plain',
		...options.webhookConfig?.headers,
	};
	delete headers['Content-Type'];

	return await fetch(options.webhookUrl, {
		method: 'POST',
		headers,
		body: formData,
	});
}

// Helper function for text-only messages
async function sendTextOnly(
	message: string,
	sessionId: string,
	options: ChatOptions,
): Promise<Response> {
	const query = getCurrentPageQuery();
	const body = {
		action: 'sendMessage',
		[options.chatSessionKey as string]: sessionId,
		[options.chatInputKey as string]: message,
		...(query ? { chatQueryParameters: query } : {}),
		...(options.metadata ? { metadata: options.metadata } : {}),
	};

	return await fetch(options.webhookUrl, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'text/plain',
			...options.webhookConfig?.headers,
		},
		body: JSON.stringify(body),
	});
}
