import { z } from 'zod';
import { ARRAY_MAX_LENGTH } from './array-limits';

export const WorkflowExecutionStatusSchema = z.object({
	workflowId: z.string(),
	credentials: z
		.array(
			z.object({
				credentialId: z.string(),
				credentialName: z.string(),
				credentialType: z.string(),
				credentialStatus: z.enum(['missing', 'configured', 'resolver_missing']),
				authorizationUrl: z.string().optional(),
				revokeUrl: z.string().optional(),
			}),
		)
		.max(ARRAY_MAX_LENGTH)
		.optional(),
	readyToExecute: z.boolean(),
});

export type WorkflowExecutionStatus = z.infer<typeof WorkflowExecutionStatusSchema>;
