import { Time } from '@n8n/constants';
import { z } from 'zod/v4';

import { Config, Env } from '../decorators';
import { positiveIntSchema } from '../schemas';

const callerPolicySchema = z.enum(['any', 'none', 'workflowsFromAList', 'workflowsFromSameOwner']);
type CallerPolicy = z.infer<typeof callerPolicySchema>;

<<<<<<< HEAD
=======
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
					code: 'custom',
					message: `entry "${item}" must be <nodeType>@<minVersion> with a version above 0`,
				});
				return z.NEVER;
			}
			if (entries.some((entry) => entry.nodeType === nodeType)) {
				ctx.addIssue({
					code: 'custom',
					message: `node type "${nodeType}" is listed twice`,
				});
				return z.NEVER;
			}
			entries.push({ nodeType, minVersion });
		}
		return entries;
	});

>>>>>>> e2e65415 (refactor(core): Move @n8n/config and the workflow settings scope to zod/v4 (no-changelog) (#46734))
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

	/** Whether to disable automatic workflow saving in the editor */
	@Env('N8N_WORKFLOWS_AUTOSAVE_DISABLED')
	autosaveDisabled: boolean = false;

	/** Force-enables groups that hold a trigger. `false` falls back to PostHog. */
	@Env('N8N_WORKFLOWS_GROUPS_WITH_TRIGGERS_ENABLED')
	groupsWithTriggersEnabled: boolean = false;

	/** Force-enables groups with several entry and exit nodes. `false` falls back to PostHog. */
	@Env('N8N_WORKFLOWS_GROUPS_WITH_MANY_BOUNDARIES_ENABLED')
	groupsWithManyBoundariesEnabled: boolean = false;
}
