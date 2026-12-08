import type { AgentJsonConfig } from '@n8n/api-types';
import { UserError } from '@n8n/errors';

/** Only the agent runtime builds a model from a chat model node. */
export function assertModelWithoutNode(config: Pick<AgentJsonConfig, 'modelNode'>): void {
	if (config.modelNode) {
		throw new UserError(
			'This feature does not support agents whose model comes from a chat model node yet. Select a built-in model to use it.',
		);
	}
}
