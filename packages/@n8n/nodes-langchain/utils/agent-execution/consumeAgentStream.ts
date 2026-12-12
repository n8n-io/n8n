import type { StreamEvent } from '@langchain/core/types/stream';
import type { IExecuteFunctions } from 'n8n-workflow';

export async function consumeAgentStream(
	ctx: IExecuteFunctions,
	itemIndex: number,
	events: AsyncIterable<StreamEvent>,
	onEvent: (event: StreamEvent, send: (text: string) => void) => void,
) {
	// LangChain starts the producer eagerly. Keep reading its errors while the hooks run in order.
	let pending = Promise.resolve();
	let failed = false;
	const send = (text: string) => {
		pending = pending.then(() => ctx.sendChunk('item', itemIndex, text));
		// Handle the rejection now. The final await passes it to the caller.
		void pending.catch(() => {
			failed = true;
		});
	};

	try {
		for await (const event of events) {
			if (failed) break;
			onEvent(event, send);
		}
	} finally {
		await pending;
	}
}
