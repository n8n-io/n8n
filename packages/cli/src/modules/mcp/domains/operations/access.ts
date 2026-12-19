import { hasGlobalScope } from '@n8n/permissions';
import type { z } from 'zod';

import { type Call, type Operation, operation, OperationError } from '../../operation';

type EditorRead = 'modelUsage:read' | 'breakingChanges:list' | 'workersView:manage';

export function editorRead<T extends z.ZodType>(
	editor: EditorRead,
	enabled: () => boolean,
	options: {
		name: string;
		description: string;
		input: T;
		run: (call: Call, input: z.output<T>) => Promise<unknown>;
	},
): Operation {
	return operation({
		...options,
		risk: 'read',
		scope: { editor },
		enabled,
		run: async (call, input) => {
			if (!hasGlobalScope(call.user, editor) || !enabled()) {
				throw new OperationError('This report is not available.');
			}
			call.signal.throwIfAborted();
			return await options.run(call, input);
		},
	});
}
