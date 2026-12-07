import { executionLimitSettingsSchema, type ExecutionLimitSettings } from '@n8n/api-types';
import { ProjectRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { ExecutionLimitAssignmentRepository } from './execution-limit-assignment.repository';
import {
	diffLimitSettings,
	instanceLimitsFrom,
	isDefaultProjectLimitAboveInstanceLimit,
	resolveProjectPolicies,
	toProjectLimits,
} from './execution-limit-rules';
import { ExecutionLimitSettingsStore } from './execution-limit-settings.store';
import { ExecutionLimitWriter, policySavedReport } from './execution-limit.writer';
import { ExecutionLimitsSnapshot } from './execution-limits-snapshot';
import type { ExecutionUsage } from './execution-usage';
import { ExecutionUsageService } from './execution-usage.service';
import type { ApplicableLimits, LimitWriteActor, ProjectUsage } from './execution-limits.types';

@Service()
export class ExecutionLimitsService {
	constructor(
		private readonly settingsStore: ExecutionLimitSettingsStore,
		private readonly snapshot: ExecutionLimitsSnapshot,
		private readonly writer: ExecutionLimitWriter,
		private readonly usageService: ExecutionUsageService,
		private readonly assignmentRepository: ExecutionLimitAssignmentRepository,
		private readonly projectRepository: ProjectRepository,
	) {}

	/**
	 * The limits that apply to an execution of this project. Reads memory only, so it is safe
	 * at every execution start. `null` means that this process has not loaded the limits yet.
	 * A `null` project has the instance limit only.
	 */
	getApplicableLimits(projectId: string | null): ApplicableLimits | null {
		return this.snapshot.read(projectId);
	}

	/** The period, the instance limit and the default limit for new projects. */
	async getSettings(): Promise<ExecutionLimitSettings> {
		return await this.settingsStore.read({});
	}

	/**
	 * The period unit and the maximum of the instance limit. The one place that reads them,
	 * so a move of the instance limit into a policy changes only this method.
	 */
	private async getInstanceLimits() {
		return instanceLimitsFrom(await this.getSettings());
	}

	/**
	 * The usage of the current period against the instance limit. Reads the database, so not
	 * for an execution start.
	 */
	async getInstanceUsage(): Promise<{ usage: ExecutionUsage; maxExecutions: number | null }> {
		const { periodUnit, maxExecutions } = await this.getInstanceLimits();
		const usage = await this.usageService.getUsage({
			scope: { type: 'instance' },
			period: periodUnit,
		});

		return { usage, maxExecutions };
	}

	/**
	 * The usage of the current period of one team project, against the limit of its policy.
	 * A project with no policy has no period to count over, so its usage and its limits are
	 * `null`. Reads the database, so not for an execution start.
	 */
	async getProjectUsage(projectId: string): Promise<ProjectUsage> {
		const [project] = await this.projectRepository.findTypesByIds([projectId]);
		// Personal projects get a policy in a later version, so they have no usage to read yet.
		if (project?.type !== 'team') {
			throw new NotFoundError(`The team project ${projectId} does not exist`);
		}

		const [limits] = await this.findLimitsOfProjects([projectId]);
		if (!limits) return { projectId, usage: null, limits: null };

		const usage = await this.usageService.getUsage({
			scope: { type: 'project', projectId },
			period: limits.periodUnit,
		});

		return { projectId, usage, limits };
	}

	/** The limits of each project, in the order of `projectIds`, from the same rule as the limit check. */
	private async findLimitsOfProjects(projectIds: string[]) {
		const rows = await this.assignmentRepository.findAssignmentsOfProjects(projectIds, {});
		const { byProject } = resolveProjectPolicies(rows);

		return projectIds.map((projectId) => {
			const row = byProject.get(projectId);
			return row ? toProjectLimits(row) : null;
		});
	}

	/**
	 * Changes the given settings and keeps the others. A `null` maximum removes that limit.
	 * An instance limit below the maximum of a policy is accepted. The policy stays as it is.
	 * The default limit for new projects cannot be above the instance limit.
	 */
	async updateSettings(
		changes: Partial<ExecutionLimitSettings>,
		actor: LimitWriteActor,
	): Promise<ExecutionLimitSettings> {
		return await this.writer.commit(actor, async (ctx, current) => {
			const merged = executionLimitSettingsSchema.safeParse({ ...current, ...changes });
			if (!merged.success) {
				throw BadRequestError.wrap('The execution limit settings are not valid', merged.error);
			}
			if (isDefaultProjectLimitAboveInstanceLimit(merged.data)) {
				throw new BadRequestError(
					'The default limit for new projects cannot be above the instance limit',
				);
			}

			await this.settingsStore.write(merged.data, ctx);

			const { periodUnit, maxExecutions } = instanceLimitsFrom(merged.data);
			const savesInstanceLimit =
				changes.periodUnit !== undefined || changes.instanceMaxExecutions !== undefined;

			return {
				result: merged.data,
				changes: diffLimitSettings(current, merged.data),
				...(savesInstanceLimit && {
					report: policySavedReport('updated', 'instance', {
						policyId: null,
						periodUnit,
						maxExecutions,
						projectCount: null,
					}),
				}),
			};
		});
	}
}
