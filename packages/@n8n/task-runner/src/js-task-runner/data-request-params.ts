import type { CodeAnalysis } from '@n8n/code-analyzer-js';

import type { BrokerMessage } from '@/message-types';
import type { InputDataChunkDefinition } from '@/runner-types';

/**
 * Builds the runner's data request from the analysis flags.
 * If a chunk is specified, it limits only the input items, not data from other nodes.
 */
export function toDataRequestParams(
	analysis: CodeAnalysis,
	chunk?: InputDataChunkDefinition,
): BrokerMessage.ToRequester.TaskDataRequest['requestParams'] {
	return {
		dataOfNodes: analysis.needsAllNodes ? 'all' : Array.from(analysis.neededNodeNames),
		env: analysis.needs$env,
		input: {
			include: analysis.needs$input,
			chunk,
		},
		prevNode: analysis.needs$prevNode,
	};
}
