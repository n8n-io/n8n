import type { ChatMessageId } from '@n8n/api-types';
import type { StructuredChunk } from 'n8n-workflow';
import { v4 as uuidv4 } from 'uuid';

import type { ChatHubMessage } from './chat-hub-message.entity';

type MessageKey = string;
const keyOf = (m: StructuredChunk['metadata']): MessageKey =>
	`${m.nodeId}|${m.runIndex}|${m.itemIndex}`;

export type AggregatedMessage = Pick<
	ChatHubMessage,
	'id' | 'previousMessageId' | 'retryOfMessageId' | 'content' | 'createdAt' | 'updatedAt' | 'status'
>;

type Handlers = {
	onBegin?: (message: AggregatedMessage) => Promise<void>;
	onItem?: (message: AggregatedMessage, delta: string) => Promise<void>;
	onEnd?: (message: AggregatedMessage) => Promise<void>;
	onError?: (message: AggregatedMessage, errText?: string) => Promise<void>;
	onCancel?: (message: AggregatedMessage) => Promise<void>;
};

export function createStructuredChunkAggregator(
	initialPreviousMessageId: ChatMessageId,
	retryOfMessageId: ChatMessageId | null,
	handlers: Handlers = {},
) {
	const { onBegin, onItem, onEnd, onError, onCancel } = handlers;

	const activeByKey = new Map<MessageKey, AggregatedMessage>();
	let cancelled = false;

	let previousMessageId: ChatMessageId | null = initialPreviousMessageId;

	const startNew = async (): Promise<AggregatedMessage> => {
		const message: AggregatedMessage = {
			id: uuidv4(),
			previousMessageId,
			retryOfMessageId:
				retryOfMessageId && previousMessageId === initialPreviousMessageId
					? retryOfMessageId
					: null,
			content: '',
			createdAt: new Date(),
			updatedAt: new Date(),
			status: 'running',
		};
		previousMessageId = message.id;
		await onBegin?.(message);
		return message;
	};

	const ensureMessage = async (key: MessageKey): Promise<AggregatedMessage> => {
		let message = activeByKey.get(key);
		if (!message) {
			message = await startNew();
			activeByKey.set(key, message);
		}
		return message;
	};

	const ingest = async (chunk: StructuredChunk): Promise<AggregatedMessage | null> => {
		// After cancelAll(), ignore any further chunks
		if (cancelled) {
			return null;
		}

		// Skip keepalive heartbeat chunks used to prevent proxy timeouts
		if ((chunk.type as string) === 'keepalive') {
			return null;
		}

		const { type, content, metadata } = chunk;
		const key = keyOf(metadata);

		if (type === 'begin') {
			if (activeByKey.has(key)) {
				throw new Error(`Duplicate begin for key ${key}`);
			}
			const message = await startNew();
			activeByKey.set(key, message);
			return message;
		}

		if (type === 'item') {
			const message = await ensureMessage(key);
			if (typeof content === 'string' && content.length) {
				message.content += content;
				await onItem?.(message, content);
			}
			return message;
		}

		if (type === 'end') {
			const message = await ensureMessage(key);
			message.status = 'success';
			message.updatedAt = new Date();
			activeByKey.delete(key);
			await onEnd?.(message);
			return message;
		}

		const message = await ensureMessage(key);
		message.status = 'error';
		message.updatedAt = new Date();
		if (typeof content === 'string') {
			message.content = (message.content ? message.content + '\n\n' : '') + content;
		}

		activeByKey.delete(key);
		await onError?.(message, content);
		return message;
	};

	const cancelAll = async () => {
		cancelled = true;
		const messages = Array.from(activeByKey.values());
		activeByKey.clear();

		for (const message of messages) {
			message.status = 'cancelled';
			message.updatedAt = new Date();
			await onCancel?.(message);
		}
	};

	return { ingest, cancelAll };
}
