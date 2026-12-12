import type { StreamEvent } from '@langchain/core/types/stream';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { IExecuteFunctions } from 'n8n-workflow';

// Some contexts send synchronously. The execution context returns a promise for its hooks.
export function sendAgentChunk(
	ctx: IExecuteFunctions,
	...args: Parameters<IExecuteFunctions['sendChunk']>
): void | Promise<void> {
	return ctx.sendChunk(...args);
}

export async function consumeAgentStream(
	ctx: IExecuteFunctions,
	itemIndex: number,
	events: AsyncIterable<StreamEvent>,
	onEvent: (event: StreamEvent, send: (text: string) => void) => void,
) {
	// LangChain starts the producer eagerly. Keep reading its errors while the hooks run in order.
	let pending = Promise.resolve();
	const failure = createDeferredPromise<never>();
	let stopped = false;
	const send = (text: string) => {
		pending = pending.then(async () => {
			await sendAgentChunk(ctx, 'item', itemIndex, text);
		});
		void pending.catch(failure.reject);
	};

	async function read() {
		for await (const event of events) {
			if (stopped) break;
			onEvent(event, send);
		}
	}

	try {
		await Promise.race([read(), failure.promise]);
	} catch (error) {
		stopped = true;
		// Finish outstanding delivery without replacing the first error.
		await pending.catch(() => undefined);
		throw error;
	}
	await pending;
}
