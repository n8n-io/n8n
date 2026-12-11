/**
 * Replies of a scripted OpenAI model, for integration tests that run the real agent runtime. The
 * stream follows the OpenAI Responses API, which the model client validates event by event.
 */

let sequenceNumber = 0;

function sse(event: string, data: Record<string, unknown>): string {
	const payload = { type: event, ...data, sequence_number: sequenceNumber++ };
	return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export function streamedReply(text: string): Response {
	sequenceNumber = 0;
	const item = {
		id: 'msg_scripted',
		type: 'message',
		status: 'completed',
		role: 'assistant',
		content: [{ type: 'output_text', annotations: [], logprobs: [], text }],
	};
	const response = {
		id: 'resp_scripted',
		object: 'response',
		created_at: 1,
		status: 'completed',
		model: 'gpt-4o-mini',
		output: [item],
		usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
	};
	const body = [
		sse('response.created', { response: { ...response, status: 'in_progress', output: [] } }),
		sse('response.output_item.added', {
			output_index: 0,
			item: { ...item, status: 'in_progress', content: [] },
		}),
		sse('response.content_part.added', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			part: { type: 'output_text', annotations: [], logprobs: [], text: '' },
		}),
		sse('response.output_text.delta', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			delta: text,
			logprobs: [],
		}),
		sse('response.output_text.done', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			text,
			logprobs: [],
		}),
		sse('response.content_part.done', {
			output_index: 0,
			content_index: 0,
			item_id: item.id,
			part: item.content[0],
		}),
		sse('response.output_item.done', { output_index: 0, item }),
		sse('response.completed', { response }),
	].join('');
	return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** A plain reply for the calls that do not stream, such as a thread title. */
export function plainReply(text: string): Response {
	return Response.json({
		id: 'resp_plain',
		object: 'response',
		status: 'completed',
		model: 'gpt-4o-mini',
		output: [
			{
				id: 'msg_plain',
				type: 'message',
				status: 'completed',
				role: 'assistant',
				content: [{ type: 'output_text', annotations: [], text }],
			},
		],
		usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
	});
}
