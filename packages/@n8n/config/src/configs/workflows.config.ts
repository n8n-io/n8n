import { Time } from '@n8n/constants';
import { z } from 'zod';

import { Config, Env } from '../decorators';
import { concurrencyLimitSchema, positiveIntSchema } from '../schemas';

const callerPolicySchema = z.enum(['any', 'none', 'workflowsFromAList', 'workflowsFromSameOwner']);
type CallerPolicy = z.infer<typeof callerPolicySchema>;

export type LeasedTriggerNodeEntry = { nodeType: string; minVersion: number };

/** Parses the leased trigger selector syntax: comma-separated `<nodeType>@<minVersion>` entries. */
const leasedTriggerNodeTypesSchema = z
	.string()
	.transform((value, ctx): LeasedTriggerNodeEntry[] => {
		const entries: LeasedTriggerNodeEntry[] = [];
		for (const raw of value.split(',')) {
			const item = raw.trim();
			if (item === '') continue;
			const at = item.lastIndexOf('@');
			const nodeType = at > 0 ? item.slice(0, at).trim() : '';
			const versionText = at > 0 ? item.slice(at + 1).trim() : '';
			const minVersion = versionText === '' ? NaN : Number(versionText);
			if (nodeType === '' || !Number.isFinite(minVersion) || minVersion <= 0) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: `entry "${item}" must be <nodeType>@<minVersion> with a version above 0`,
				});
				return z.NEVER;
			}
			if (entries.some((entry) => entry.nodeType === nodeType)) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: `node type "${nodeType}" is listed twice`,
				});
				return z.NEVER;
			}
			entries.push({ nodeType, minVersion });
		}
		return entries;
	});

// Bounded so lease-derived timeouts stay far below Node's max timer delay (~24.8 days).
const outboxLeaseSecondsSchema = positiveIntSchema.max(Time.days.toSeconds);

@Config
export class WorkflowsConfig {
	/** Default name suggested when creating a new workflow. */
	@Env('WORKFLOWS_DEFAULT_NAME')
	defaultName: string = 'My workflow';

	/** Default policy for which workflows are allowed to call this workflow (for example, same owner, any, none). */
	@Env('N8N_WORKFLOW_CALLER_POLICY_DEFAULT_OPTION', callerPolicySchema)
	callerPolicyDefaultOption: CallerPolicy = 'workflowsFromSameOwner';

	/** Number of workflows to activate in parallel during startup. */
	@Env('N8N_WORKFLOW_ACTIVATION_BATCH_SIZE')
	activationBatchSize: number = 1;

	/** Number of workflows to process per batch during dependency indexing on startup. Defaults to 10. */
	@Env('N8N_WORKFLOW_INDEX_BATCH_SIZE')
	indexingBatchSize: number = 10;

	/** Whether to use the workflow publication service. */
	@Env('N8N_USE_WORKFLOW_PUBLICATION_SERVICE')
	useWorkflowPublicationService: boolean = true;

	/** Interval in milliseconds between polls of the workflow publication outbox on the leader. */
	@Env('N8N_WORKFLOW_PUBLICATION_OUTBOX_POLL_INTERVAL_MS')
	publicationOutboxPollIntervalMs: number = 15 * Time.seconds.toMilliseconds;

	/** Seconds after which an `in_progress` workflow publication outbox record
	 *  is considered stale (its leader likely died) and may be reclaimed by a poll cycle.
	 *  Must be at most one day. */
	@Env('N8N_WORKFLOW_PUBLICATION_OUTBOX_LEASE_SECONDS', outboxLeaseSecondsSchema)
	publicationOutboxLeaseSeconds: number = 2 * Time.minutes.toSeconds;

	/** Number of workflow publication outbox records the leader processes in parallel per drain. */
	@Env('N8N_WORKFLOW_PUBLICATION_CONCURRENCY', positiveIntSchema)
	workflowPublicationConcurrency: number = 5;

	/** Hours to keep `completed` workflow publication outbox records before the cleanup deletes them. */
	@Env('N8N_WORKFLOW_PUBLICATION_OUTBOX_COMPLETED_RETENTION_HOURS')
	publicationOutboxCompletedRetentionHours: number = 1;

	/** Hours to keep `failed`/`partial_success` workflow publication outbox records (kept longer for diagnostics). */
	@Env('N8N_WORKFLOW_PUBLICATION_OUTBOX_FAILED_RETENTION_HOURS')
	publicationOutboxFailedRetentionHours: number = 7 * 24;

	/** Interval in seconds between cleanup runs that delete terminal workflow publication outbox records on the leader. */
	@Env('N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_INTERVAL_SECONDS', positiveIntSchema)
	publicationOutboxCleanupIntervalSeconds: number = 20 * Time.minutes.toSeconds;

	/** Maximum number of terminal workflow publication outbox records deleted per batch during cleanup. */
	@Env('N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_BATCH_SIZE', positiveIntSchema)
	publicationOutboxCleanupBatchSize: number = 1000;

	/** Interval in seconds between trigger reconciliation runs on the leader, which
	 *  re-publish workflows whose in-memory triggers went missing (e.g. after a leader transition). */
	@Env('N8N_WORKFLOW_PUBLICATION_RECONCILE_INTERVAL_SECONDS', positiveIntSchema)
	publicationReconcileIntervalSeconds: number = 10;

	/** Maximum number of workflow executions that tools of custom MCP servers can run at the same time in each main process. An execution counts until it finishes or reaches a Wait node. Tool calls above the limit fail until a slot frees up. Set to -1 to remove the limit. */
	@Env('N8N_CALLABLE_WORKFLOW_MAX_CONCURRENT_RUNS', concurrencyLimitSchema)
	callableMaxConcurrentRuns: number = 20;

	/** Whether to disable automatic workflow saving in the editor */
	@Env('N8N_WORKFLOWS_AUTOSAVE_DISABLED')
	autosaveDisabled: boolean = false;

	/** Force-enables groups that hold a trigger. `false` falls back to PostHog. */
	@Env('N8N_WORKFLOWS_GROUPS_WITH_TRIGGERS_ENABLED')
	groupsWithTriggersEnabled: boolean = false;

	/** Force-enables groups with several entry and exit nodes. `false` falls back to PostHog. */
	@Env('N8N_WORKFLOWS_GROUPS_WITH_MANY_BOUNDARIES_ENABLED')
	groupsWithManyBoundariesEnabled: boolean = false;

	/**
	 * Comma-separated list of trigger node types, written as `<nodeType>@<minVersion>` (for example `n8n-nodes-base.kafkaTrigger@2`), that n8n arms under a lease instead of on the leader. The list has an effect only when the `durable-leases` module is enabled. This setting is experimental, so keep the list empty until lease holders are available.
	 */
	@Env('N8N_WORKFLOW_LEASED_TRIGGER_NODE_TYPES', leasedTriggerNodeTypesSchema)
	leasedTriggerNodeTypes: LeasedTriggerNodeEntry[] = [];

	/**
	 * Whether you can set your own workflow ID when you create a workflow through the internal REST API, instead of only an ID in the format n8n generates. Your ID must have 1 to 36 letters, digits, `-`, or `_`, start with a letter or digit, and can't be a Windows reserved name such as `con`. Imports and source control pulls don't use this setting, and n8n removes it in v4.
	 */
	@Env('N8N_WORKFLOWS_ALLOW_CUSTOM_IDS')
	allowCustomIds: boolean = false;
}
