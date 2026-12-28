import {
	parseAgentSkillWorkflowMentions,
	SKILLS_DISCOVER_ENABLED_VARIANT,
	type SkillScanFinding,
	type SkillTelemetryContext,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import type { User } from '@n8n/db';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import type { Skill, SkillSource } from '../database/entities/skill.entity';
import { SkillRepository } from '../database/repositories/skill.repository';
import { toAgentSkill, type ResolvedSkillRow } from '../utils/skill-content';
import { WorkflowsInSkillsFlagGate } from './workflows-in-skills-flag-gate';
import { SkillsExperimentGate } from './skills-experiment-gate';

/** Package imports report no skill telemetry. */
export type SkillTelemetrySource = Exclude<SkillSource, 'import'>;

/**
 * `manual` and `upload` come from the skill modal. `ai` is text an assistant wrote. `api` is text
 * sent through the public API.
 */
export type SkillTelemetryMethod = 'manual' | 'upload' | 'ai' | 'sync' | 'api';

type SkillPlace = { scope: 'project'; project_id: string } | { scope: 'instance' };

/** The source of a synced skill. Pass it for a skill that Skill Sync imported. */
export type SkillTelemetryOrigin = {
	source_provider: ConnectedSourceProps['provider'];
	source_access: ConnectedSourceProps['access'];
};

type ConnectedSourceProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.CONTEXT.USER_CONNECTED_SKILL_SOURCE
>;

type ImportedFromSourceProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.CONTEXT.USER_IMPORTED_SKILLS_FROM_SOURCE
>;

/** A Skill Sync reason code, or `unexpected` for a failure with no known reason. */
export type SkillSourceTelemetryReason = NonNullable<ConnectedSourceProps['reason']>;

/** The codes that a flagged-skill event sends for the findings of one check. */
export function flaggedCodes(
	findings: SkillScanFinding[],
): Pick<FlaggedSkillProps, 'rule_codes' | 'link_reason_codes'> {
	const flagged = findings.filter(({ severity }) => severity !== 'info');
	const linkReasons = new Set(
		flagged.flatMap(({ linkReason }) => (linkReason ? [linkReason] : [])),
	);
	return {
		rule_codes: [...new Set(flagged.map(({ rule }) => rule))],
		...(linkReasons.size ? { link_reason_codes: [...linkReasons] } : {}),
	};
}

type FlaggedSkillProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.CONTEXT.SKILL_SOURCE_CHECK_FLAGGED_SKILL
>;

type StoppedSyncProps = InferTelemetryProps<typeof TELEMETRY_EVENT.CONTEXT.USER_STOPPED_SKILL_SYNC>;

type DeletedSourceProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.CONTEXT.USER_DELETED_SKILL_SOURCE
>;

type UpdateFoundProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.CONTEXT.SKILL_SOURCE_UPDATE_FOUND
>;

type CheckedNowProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.CONTEXT.USER_CHECKED_SKILL_SOURCE_NOW
>;

type SkillTelemetryTarget = Pick<Skill, 'id' | 'projectId'>;

/**
 * A skill with the place the write put it. A bare id is read back after the write, and a
 * concurrent move can land before that read, so pass the place when the caller has it.
 */
export type SkillTelemetryRef = SkillTelemetryTarget | string;

/**
 * Skills telemetry. Callers emit only once the write commits, and only while skills
 * are on (`SkillsGate.isEnabled`). An emit never fails the write: an error is logged and dropped.
 */
@Service()
export class SkillsTelemetry {
	constructor(
		private readonly telemetry: TelemetryProxy,
		private readonly skillRepository: SkillRepository,
		private readonly logger: Logger,
		private readonly workflowsInSkillsFlagGate: WorkflowsInSkillsFlagGate,
		private readonly skillsExperimentGate: SkillsExperimentGate,
	) {}

	async experimentContext(user: User, context?: SkillTelemetryContext) {
		if (!context) return undefined;
		try {
			if (context.add_entry_point === 'discover_detail') {
				if (!(await this.skillsExperimentGate.isDiscoveryEnabled(user))) return undefined;
				return {
					...context,
					variant: SKILLS_DISCOVER_ENABLED_VARIANT,
					'$feature/178_skills_discover': SKILLS_DISCOVER_ENABLED_VARIANT,
				} as const;
			}
			const variant = await this.skillsExperimentGate.getRecommendationTreatment(user);
			if (variant) {
				return {
					...context,
					variant,
					'$feature/143_recommended_skills': variant,
				};
			}
		} catch (error) {
			this.logger.warn('Could not check skills telemetry experiment', {
				error: ensureError(error).message,
			});
		}
		return undefined;
	}

	async created(
		userId: string,
		refs: SkillTelemetryRef[],
		source: SkillTelemetrySource,
		method: SkillTelemetryMethod,
		metadata?: SkillTelemetryOrigin | SkillTelemetryContext,
	): Promise<void> {
		await this.safely(async () => {
			const skills = await this.resolve(refs);
			const mentionCounts = await this.createdMentionCounts(skills.map(({ id }) => id));
			for (const skill of skills) {
				this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_CREATED_SKILL, {
					user_id: userId,
					skill_id: skill.id,
					...placeOf(skill),
					source,
					method,
					...metadata,
					...mentionCounts.get(skill.id),
				});
			}
		});
	}

	/** Call only for a save that stored a new version. */
	async updated(
		userId: string,
		ref: SkillTelemetryRef,
		source: SkillTelemetrySource,
		version: number,
		scopeChanged: boolean,
	): Promise<void> {
		await this.safely(async () => {
			const [skill] = await this.resolve([ref]);
			if (!skill) return;
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_UPDATED_SKILL, {
				user_id: userId,
				skill_id: skill.id,
				...placeOf(skill),
				source,
				version,
				scope_changed: scopeChanged,
				...(await this.updatedMentionCounts(skill.id, version)),
			});
		});
	}

	/** Takes the skill as read before the delete, since the row is gone after it. */
	async deleted(
		userId: string,
		skill: SkillTelemetryTarget,
		source: SkillTelemetrySource,
	): Promise<void> {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_DELETED_SKILL, {
				user_id: userId,
				skill_id: skill.id,
				...placeOf(skill),
				source,
			});
		});
	}

	async changedSourceScope(
		props: Omit<
			InferTelemetryProps<typeof TELEMETRY_EVENT.CONTEXT.USER_CHANGED_SKILL_SOURCE_SCOPE>,
			'user_id'
		>,
		userId: string,
	) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_CHANGED_SKILL_SOURCE_SCOPE, {
				user_id: userId,
				...props,
			});
		});
	}

	/** One connect request of Skill Sync, also a failed one. */
	async connectedSource(props: Omit<ConnectedSourceProps, 'user_id'>, userId: string) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_CONNECTED_SKILL_SOURCE, {
				user_id: userId,
				...props,
			});
		});
	}

	/** One import of Skill Sync, once it commits or fails. */
	async importedFromSource(props: Omit<ImportedFromSourceProps, 'user_id'>, userId: string) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_IMPORTED_SKILLS_FROM_SOURCE, {
				user_id: userId,
				...props,
			});
		});
	}

	/** One skill that the security check did not pass. A background check has no user. */
	async flaggedSkill(props: Omit<FlaggedSkillProps, 'user_id'>, userId?: string) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.SKILL_SOURCE_CHECK_FLAGGED_SKILL, {
				...(userId ? { user_id: userId } : {}),
				...props,
			});
		});
	}

	/** One source delete, after the transaction commits or fails. */
	async deletedSource(props: Omit<DeletedSourceProps, 'user_id'>, userId: string) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_DELETED_SKILL_SOURCE, {
				user_id: userId,
				...props,
			});
		});
	}

	/** One synced skill that became a normal skill. */
	async stoppedSync(props: Omit<StoppedSyncProps, 'user_id'>, userId: string) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_STOPPED_SKILL_SYNC, {
				user_id: userId,
				...props,
			});
		});
	}

	/** A check of a source that stored new updates. It has no user, also for Check now. */
	async updateFound(props: UpdateFoundProps) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.SKILL_SOURCE_UPDATE_FOUND, props);
		});
	}

	/** One Check now, also a failed or a throttled one. */
	async checkedNow(props: Omit<CheckedNowProps, 'user_id'>, userId: string) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_CHECKED_SKILL_SOURCE_NOW, {
				user_id: userId,
				...props,
			});
		});
	}

	async reviewedUpdate(
		props: Omit<
			InferTelemetryProps<typeof TELEMETRY_EVENT.CONTEXT.USER_REVIEWED_SKILL_UPDATE>,
			'user_id'
		>,
		userId: string,
	) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_REVIEWED_SKILL_UPDATE, {
				user_id: userId,
				...props,
			});
		});
	}

	async updatedSourceCredential(
		props: Omit<
			InferTelemetryProps<typeof TELEMETRY_EVENT.CONTEXT.USER_UPDATED_SKILL_SOURCE_CREDENTIAL>,
			'user_id'
		>,
		userId: string,
	) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_UPDATED_SKILL_SOURCE_CREDENTIAL, {
				user_id: userId,
				...props,
			});
		});
	}

	async sourceHealthChanged(
		props: InferTelemetryProps<typeof TELEMETRY_EVENT.CONTEXT.SKILL_SOURCE_HEALTH_CHANGED>,
	) {
		await this.safely(async () => {
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.SKILL_SOURCE_HEALTH_CHANGED, props);
		});
	}

	private async createdMentionCounts(skillIds: string[]) {
		return await this.countMentions(async () => {
			const latest = await this.skillRepository.findLatestSaved(skillIds);
			return new Map(
				[...latest].map(([id, row]) => [
					id,
					{ workflow_mention_count: mentionedWorkflowIds(row).size },
				]),
			);
		}, new Map<string, { workflow_mention_count: number }>());
	}

	private async updatedMentionCounts(skillId: string, version: number) {
		return await this.countMentions(async () => {
			const [saved, previous] = await Promise.all([
				this.skillRepository.findVersionByNumber(skillId, version),
				this.skillRepository.findVersionByNumber(skillId, version - 1),
			]);
			if (!saved) return {};
			const next = mentionedWorkflowIds(saved);
			const mentionCount = { workflow_mention_count: next.size };
			if (!previous) return mentionCount;
			const before = mentionedWorkflowIds(previous);
			return {
				...mentionCount,
				workflow_mentions_added: [...next].filter((id) => !before.has(id)).length,
				workflow_mentions_removed: [...before].filter((id) => !next.has(id)).length,
			};
		}, {});
	}

	private async countMentions<T>(count: () => Promise<T>, none: T): Promise<T> {
		try {
			if (!(await this.workflowsInSkillsFlagGate.isEnabled())) return none;
			return await count();
		} catch (error) {
			this.logger.warn('Could not count skill workflow mentions', {
				error: ensureError(error).message,
			});
			return none;
		}
	}

	/** Reads back only the refs that came as a bare id, in one query. */
	private async resolve(refs: SkillTelemetryRef[]): Promise<SkillTelemetryTarget[]> {
		const ids = refs.filter((ref) => typeof ref === 'string');
		const read = ids.length > 0 ? await this.skillRepository.findByIds(ids) : [];
		return [...refs.filter((ref) => typeof ref !== 'string'), ...read];
	}

	private async safely(emit: () => Promise<void>): Promise<void> {
		try {
			await emit();
		} catch (error) {
			this.logger.warn('Could not send skills telemetry', { error: ensureError(error).message });
		}
	}
}

function mentionedWorkflowIds(row: ResolvedSkillRow): Set<string> {
	return new Set(
		parseAgentSkillWorkflowMentions(toAgentSkill(row)).map(({ workflowId }) => workflowId),
	);
}

function placeOf(skill: SkillTelemetryTarget): SkillPlace {
	return skill.projectId
		? { scope: 'project', project_id: skill.projectId }
		: { scope: 'instance' };
}
