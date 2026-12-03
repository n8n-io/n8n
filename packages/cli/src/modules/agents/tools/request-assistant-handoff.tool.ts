import { Tool } from '@n8n/agents/tool';
import { z } from 'zod';

export const REQUEST_ASSISTANT_HANDOFF_TOOL_NAME = 'request_assistant_handoff';

const DESCRIPTION =
	'Offer to hand the user over to the n8n Assistant. Call it when the user asks for something ' +
	'you cannot do with your own tools and setup: building or editing workflows, changing your ' +
	'own setup (instructions, tools, skills, channels, model), or other changes to n8n itself. ' +
	'The interface shows the user a button that sends their message to the n8n Assistant. ' +
	'Do not call it for requests you can answer or do yourself. After you call it, tell the ' +
	'user in one short sentence that the n8n Assistant can help with this.';

/**
 * Signal tool for the builder's preview chat. It changes nothing on the server:
 * the editor reads the tool call from the conversation and shows the hand-off button.
 */
export function createRequestAssistantHandoffTool() {
	return (
		new Tool(REQUEST_ASSISTANT_HANDOFF_TOOL_NAME)
			.description(DESCRIPTION)
			.input(z.object({ reason: z.string().trim().min(1).max(400) }))
			// eslint-disable-next-line @typescript-eslint/require-await -- Tool.handler() expects an async callback
			.handler(async () => ({ offered: true }))
	);
}
