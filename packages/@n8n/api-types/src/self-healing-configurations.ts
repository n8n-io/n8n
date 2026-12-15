import { z } from 'zod';

import { n8nIdSchema } from './schemas/id.schema';
import type { ProjectIcon } from './schemas/project.schema';
import type { SelfHealingResultOutcome } from './self-healing-results';
import { Z } from './zod-class';
import { ARRAY_MAX_LENGTH } from './schemas/array-limits';

export class UpdateSelfHealingConfigurationDto extends Z.class({
	scope: z.enum(['all', 'selected']),
	workflowIds: z.array(z.string().min(1).max(36)).max(ARRAY_MAX_LENGTH).prefault([]),
	reviewerIds: z.array(z.guid()).max(ARRAY_MAX_LENGTH).prefault([]),
	includeAllProjectMembers: z.boolean().prefault(false),
	includeSubWorkflows: z.boolean().prefault(false),
}) {}

export class SaveSelfHealingConfigurationDto extends UpdateSelfHealingConfigurationDto.extend({
	enabled: z.boolean().prefault(false),
}) {}

export class SetSelfHealingConfigurationEnabledDto extends Z.class({
	enabled: z.boolean(),
}) {}

export type SelfHealingConfigurationDto = SaveSelfHealingConfigurationDto & {
	id: number;
	projectId: string;
	enabledById: string | null;
	lastActivity: string | null;
};

export type SelfHealingConfigurationOptions = {
	project: { name: string; icon: ProjectIcon | null };
	workflows: Array<{ id: string; name: string }>;
	reviewers: Array<{
		id: string;
		email: string;
		firstName: string | null;
		lastName: string | null;
	}>;
};

/** Instance flag that turns self-healing off on Cloud without a deployment. */
export const SELF_HEALING_FLAG = '150_self_healing';

export type SelfHealingStatusDto = {
	/** False when self-healing is off on this instance. Existing results stay available. */
	enabled: boolean;
	/** True when a configuration sends its results to the current user. */
	isReviewer: boolean;
	/** The user's personal project, where the user can always add a configuration. */
	setupProjectId: string | null;
};

export const SELF_HEALING_STATUS_BATCH_LIMIT = 100;

const statusBatchIds = z.array(n8nIdSchema).min(1).max(SELF_HEALING_STATUS_BATCH_LIMIT);

export class GetWorkflowSelfHealingStatusDto extends Z.class({
	workflowIds: statusBatchIds,
}) {}

export class GetExecutionSelfHealingStatusDto extends Z.class({
	executionIds: statusBatchIds,
}) {}

export type SelfHealingFixTarget = {
	resultId: string;
	projectId: string;
	workflowId: string;
};

export type WorkflowSelfHealingStatus = {
	/** True when an enabled configuration covers the workflow. */
	covered: boolean;
	/**
	 * ID of the configuration that selects the workflow, enabled or paused.
	 * Null when none exists or the user cannot configure the project.
	 */
	configurationId: number | null;
	/** Open results that the user can review, triggered by the workflow or changing it. */
	openFixCount: number;
	/** Most recently updated open result for the workflow, or null when none are open. */
	latestOpenFix: SelfHealingFixTarget | null;
};

export type WorkflowSelfHealingStatusBatchResponse = Record<string, WorkflowSelfHealingStatus>;

export type ExecutionSelfHealingStatus = SelfHealingFixTarget & {
	outcome: SelfHealingResultOutcome;
};

export type ExecutionSelfHealingStatusBatchResponse = Record<string, ExecutionSelfHealingStatus>;
