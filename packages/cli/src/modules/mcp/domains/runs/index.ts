import { z } from 'zod';

import { type Operation, operation } from '../../operation';

const input = z.strictObject({
	workflowId: z.string().min(1),
	mode: z
		.enum(['manual', 'production'])
		.default('manual')
		.describe('manual: saved draft with pins. production: published version without pins.'),
	triggerNode: z
		.string()
		.min(1)
		.optional()
		.describe('Trigger name. Required if several triggers match.'),
	inputs: z
		.record(z.string(), z.json())
		.optional()
		.describe(
			'Webhook: {body, query, headers}. Chat: {chatInput, sessionId?}. Form or sub-workflow: named fields. Schedule: omit. Manual: one JSON item.',
		),
	destinationNode: z
		.string()
		.min(1)
		.optional()
		.describe('Run the draft through this node, inclusive.'),
	waitMs: z
		.int()
		.min(0)
		.max(30_000)
		.default(5000)
		.describe('Maximum wait for results. Zero checks once. A timeout does not stop the run.'),
});

export type RunInput = z.output<typeof input>;

export function workflowRuns(): Operation[] {
	return [
		operation({
			name: 'execute_workflow',
			direct: true,
			description:
				'Run a workflow you can execute. Both modes can change external systems. ' +
				'Production requires a webhook, form, chat, schedule or sub-workflow trigger. ' +
				'Use a single HTTP method for webhooks. Interactive form and chat steps are not supported. ' +
				'With execution:read, returns status and up to 100 JSON items from the last node. ' +
				'Use get_execution to check a running execution.',
			risk: 'write',
			scope: 'workflow:execute',
			input,
			run: async (call, args) => {
				const { execute } = await import('./execute.js');
				return await execute(call, args);
			},
		}),
	];
}
