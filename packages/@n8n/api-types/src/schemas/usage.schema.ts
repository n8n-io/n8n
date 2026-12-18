import { z } from 'zod';

export const usageStateSchema = z.object({
	loading: z.boolean(),
	data: z.object({
		usage: z.object({
			activeWorkflowTriggers: z.object({
				limit: z.number(), // -1 for unlimited, from license
				value: z.number(),
				warningThreshold: z.number(),
			}),
			workflowsHavingEvaluations: z.object({
				limit: z.number(), // -1 for unlimited, from license
				value: z.number(),
			}),
		}),
		license: z.object({
			planId: z.string(), // community
			planName: z.string(), // defaults to Community
			expiresAt: z.string().nullable().optional(),
			lastRenewalAttemptAt: z.string().nullable().optional(),
			lastRenewalSuccessAt: z.string().nullable().optional(),
			lastRenewalError: z.string().nullable().optional(),
			renewalFailingSince: z.string().nullable().optional(),
		}),
		managementToken: z.string().optional(),
	}),
});

export type UsageState = z.infer<typeof usageStateSchema>;
