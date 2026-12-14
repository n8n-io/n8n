/**
 * Zod schemas for the setup-workflow tool's suspend/resume contract.
 * Shared between the tool definition and the service layer.
 *
 * The node schema is the canonical `workflowSetupNodeSchema` from @n8n/api-types.
 */
import {
	credentialDestinationDecisionSchema,
	instanceAiConfirmationSeveritySchema,
	workflowSetupNodeSchema,
	type InstanceAiWorkflowSetupNode,
} from '@n8n/api-types';
import { z } from 'zod';

export type SetupRequest = InstanceAiWorkflowSetupNode;

export const setupSuspendSchema = z.object({
	requestId: z.string(),
	message: z.string(),
	severity: instanceAiConfirmationSeveritySchema,
	setupRequests: z.array(workflowSetupNodeSchema),
	workflowId: z.string(),
	projectId: z.string().optional(),
});

export const setupResumeSchema = z.object({
	approved: z.boolean(),
	/** `session` stores an "always allow" grant for the approved action. */
	scope: z.enum(['once', 'session']).optional(),
	credentialDestination: credentialDestinationDecisionSchema.optional(),
<<<<<<< HEAD
	action: z.enum(['apply', 'test-trigger']).optional(),
	credentials: z.record(z.record(z.string())).optional(),
	nodeParameters: z.record(z.record(z.unknown())).optional(),
=======
	action: z.enum(['apply']).optional(),
	credentials: z.record(z.string(), z.record(z.string(), z.string())).optional(),
	nodeParameters: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
	/** Node names whose cards the user actively skipped, so the tool can tell a declined
	 *  card apart from one that is merely still unconfigured. */
	skippedNodes: z.array(z.string()).optional(),
	testTriggerNode: z.string().optional(),
});
