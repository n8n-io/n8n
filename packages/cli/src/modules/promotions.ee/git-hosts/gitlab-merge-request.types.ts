import { z } from 'zod/v3';

export const mergeRequestSchema = z.object({
	iid: z.number().int(),
	project_id: z.number().int(),
	web_url: z.string().refine((value) => {
		try {
			const { protocol } = new URL(value);
			return protocol === 'http:' || protocol === 'https:';
		} catch {
			return false;
		}
	}),
	title: z.string(),
	description: z.string().nullable(),
	state: z.enum(['opened', 'locked', 'merged', 'closed']),
	source_branch: z.string(),
	target_branch: z.string(),
	/** The head commit. Approve and merge take it to refuse a newer head. */
	sha: z.string().nullable().optional(),
	has_conflicts: z.boolean().optional().default(false),
	merged_at: z.string().nullable().optional(),
	closed_at: z.string().nullable().optional(),
	detailed_merge_status: z.string().nullable().optional(),
	author: z.object({ name: z.string() }).nullable().optional(),
	/** GitLab 14.7 added `merge_user` and kept `merged_by` for older callers. */
	merge_user: z.object({ name: z.string() }).nullable().optional(),
	merged_by: z.object({ name: z.string() }).nullable().optional(),
	closed_by: z.object({ name: z.string() }).nullable().optional(),
	diff_refs: z
		.object({ base_sha: z.string().nullable(), head_sha: z.string().nullable() })
		.nullable()
		.optional(),
});

export type GitLabMergeRequest = z.infer<typeof mergeRequestSchema>;

export type MergeRequestRef = Readonly<{ projectId: number; iid: number }>;

export type MergeRequestInput = {
	projectPath: string;
	sourceBranch: string;
	targetBranch: string;
	title: string;
	description: string;
};
