import {
	HumanMessage,
	type MessageContentImageUrl,
	type MessageContentText,
} from '@langchain/core/messages';
import type { ToolCallData } from '@utils/agent-execution';
import type { IBinaryData, IExecuteFunctions, ISupplyDataFunctions } from 'n8n-workflow';
import { addAbortSignal } from 'node:stream';

import { getAgentBinarySizeLimit } from '../../common';

type ToolContext = IExecuteFunctions | ISupplyDataFunctions;

async function readImage(ctx: ToolContext, file: IBinaryData, limit: number, signal?: AbortSignal) {
	if (!file.id) {
		const base64 = file.data?.split('base64,').at(-1) ?? '';
		const size = Buffer.byteLength(base64, 'base64');
		return size > 0 && size <= limit ? { base64, size } : undefined;
	}

	if (typeof file.bytes === 'number' && file.bytes > limit) return undefined;
	// Some binary managers load the entire stored object before returning a stream.
	const { fileSize } = await ctx.helpers.getBinaryMetadata(file.id);
	signal?.throwIfAborted();
	if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > limit) return undefined;
	const stream = await ctx.helpers.getBinaryStream(file.id, Math.min(limit + 1, 64 * 1024));
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of signal ? addAbortSignal(signal, stream) : stream) {
		signal?.throwIfAborted();
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += bytes.length;
		if (size > limit) return undefined;
		chunks.push(bytes);
	}
	return size > 0 ? { base64: Buffer.concat(chunks, size).toString('base64'), size } : undefined;
}

export async function buildToolImageMessage(ctx: ToolContext, steps: ToolCallData[]) {
	if (!steps.some((step) => step.toolImages?.length)) return undefined;

	let remaining = getAgentBinarySizeLimit();
	let omitted = false;
	const content: Array<MessageContentImageUrl | MessageContentText> = [];
	const signal = ctx.getExecutionCancelSignal();
	for (const step of steps) {
		if (!step.toolImages) continue;
		const retained: IBinaryData[] = [];
		for (const file of step.toolImages) {
			signal?.throwIfAborted();
			let image: Awaited<ReturnType<typeof readImage>>;
			try {
				if (remaining > 0) image = await readImage(ctx, file, remaining, signal);
			} catch {
				signal?.throwIfAborted();
				// A tool can return a reference that has expired or is unreadable by this workflow.
			}
			if (!image) {
				omitted = true;
				continue;
			}
			remaining -= image.size;
			retained.push(file);
			content.push({
				type: 'image_url',
				image_url: { url: `data:${file.mimeType};base64,${image.base64}` },
			});
		}
		// Keep within the same budget on later rounds and in persisted engine metadata.
		step.toolImages = retained.length ? retained : undefined;
	}
	if (content.length) {
		content.unshift({
			type: 'text',
			text: 'Images returned by tools in this turn, in tool call order:',
		});
	}
	if (omitted) {
		content.push({
			type: 'text',
			text: 'Some tool images were unavailable or exceeded the attachment size limit.',
		});
	}
	return new HumanMessage({ content });
}
