import type { Logger } from '@n8n/backend-common';
import {
	InstanceWriteAccessService,
	type ProjectScopeService,
	type WorkflowSharingService,
} from '@n8n/backend-services';
import type {
	OperationContext,
	SharedWorkflowRepository,
	WorkflowRepository,
	TransactionRunner,
	UserRepository,
} from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { SkillFile } from '../../database/entities/skill-file.entity';
import type { SkillVersion } from '../../database/entities/skill-version.entity';
import type { Skill } from '../../database/entities/skill.entity';
import type { SkillRepository } from '../../database/repositories/skill.repository';
import { SkillAccessService } from '../../services/skill-access.service';
import { SkillRuntimeService } from '../../services/skill-runtime.service';
import { SkillUsageProxy } from '../../services/skill-usage-proxy.service';
import { SkillService } from '../../services/skill.service';
import type { SkillsTelemetry } from '../../services/skills-telemetry.service';
import type { SkillSyncedFromService } from '../../services/skill-synced-from.service';
import type { SkillSyncGate } from '../../services/skill-sync-gate';
import type { WorkflowsInSkillsFlagGate } from '../../services/workflows-in-skills-flag-gate';
import type { SkillSourceRepository } from '../../database/repositories/skill-source.repository';
import type { SkillSourceClientRegistry } from '../../sources/skill-source-client-registry.service';
import type { ResolvedSkillRow } from '../../utils/skill-content';
import { skillContentHash, type SkillContent } from '../../utils/skill-content-hash';
import { FakeSkillUsage } from '../../testing';

export const PROJECT = 'project-1';

export const TX_CTX = { trx: {} } as OperationContext;

export async function expectError(
	promise: Promise<unknown>,
	errorClass: new (...args: never[]) => Error,
	message: string,
) {
	const error: unknown = await promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(errorClass);
	expect(error).toHaveProperty('message', message);
}

export function skillRow(id: string, target: Partial<Pick<Skill, 'projectId'>> = {}): Skill {
	return mock<Skill>({ id, projectId: target.projectId ?? null });
}

export function versionRow(
	skill: Skill,
	version: number,
	overrides: Partial<SkillVersion> = {},
	files: SkillContent['files'] = [],
): ResolvedSkillRow {
	const base = {
		name: 'Brand voice',
		description: 'Write in our voice',
		instructions: 'Use short sentences.',
		frontmatter: null,
		...overrides,
	};
	const contentHash =
		overrides.contentHash ??
		skillContentHash({
			name: base.name,
			description: base.description,
			instructions: base.instructions,
			frontmatter: base.frontmatter,
			files,
		});
	return {
		skill,
		version: mock<SkillVersion>({
			id: `${skill.id}-v${version}`,
			skillId: skill.id,
			version,
			...base,
			contentHash,
		}),
		files: files.map((file) => mock<SkillFile>({ ...file, isBinary: file.isBinary ?? false })),
	};
}

/**
 * The three skills services, real, over a mocked repository and transactions. The agents
 * side is `FakeSkillUsage` behind a real `SkillUsageProxy`: seed it with `usage.seed`.
 */
export function createSkillServices() {
	const logger = mock<Logger>();
	const skills = mock<SkillRepository>();
	const usage = new FakeSkillUsage();
	const skillUsage = new SkillUsageProxy();
	skillUsage.register(usage);
	const txRunner = mock<TransactionRunner>();
	const projectScope = mock<ProjectScopeService>();
	const telemetry = mock<SkillsTelemetry>();
	const users = mock<UserRepository>();
	const syncedFrom = mock<SkillSyncedFromService>();
	const links = mock<SkillSourceRepository>();
	const skillSyncGate = mock<SkillSyncGate>({ isEnabled: false });
	const sourceClients = mock<SkillSourceClientRegistry>();
	const instanceWriteAccess = new InstanceWriteAccessService();
	const workflowSharing = mock<WorkflowSharingService>();
	const workflows = mock<WorkflowRepository>();
	const workflowsInSkillsGate = mock<WorkflowsInSkillsFlagGate>();
	const sharedWorkflows = mock<SharedWorkflowRepository>();
	const access = new SkillAccessService(
		skills,
		projectScope,
		workflowSharing,
		workflows,
		workflowsInSkillsGate,
	);
	const runtime = new SkillRuntimeService(skills, projectScope, access, workflowsInSkillsGate);
	const service = new SkillService(
		logger,
		skills,
		txRunner,
		projectScope,
		users,
		skillUsage,
		access,
		runtime,
		telemetry,
		syncedFrom,
		links,
		skillSyncGate,
		sourceClients,
		workflowsInSkillsGate,
		instanceWriteAccess,
		sharedWorkflows,
	);
	return {
		instanceWriteAccess,
		logger,
		skills,
		usage,
		skillUsage,
		txRunner,
		projectScope,
		telemetry,
		users,
		syncedFrom,
		links,
		skillSyncGate,
		workflowSharing,
		workflows,
		sharedWorkflows,
		workflowsInSkillsGate,
		access,
		runtime,
		service,
	};
}

/** The mock answers that most skills tests start from, and no agents. */
export async function resetSkillMocks({
	skills,
	usage,
	txRunner,
	links,
	skillSyncGate,
}: Pick<ReturnType<typeof createSkillServices>, 'skills' | 'usage' | 'txRunner'> &
	Partial<Pick<ReturnType<typeof createSkillServices>, 'links' | 'skillSyncGate'>>) {
	vi.restoreAllMocks();
	vi.resetAllMocks();
	await usage.seed({ agents: [], skills: [] });
	txRunner.run.mockImplementation(async (_ctx, fn) => await fn(TX_CTX));
	skills.findLatestSaved.mockResolvedValue(new Map());
	skills.findLatestNamesInTarget.mockResolvedValue([]);
	skills.findLatestSummaries.mockResolvedValue(new Map());
	skills.findVersionsByIds.mockResolvedValue(new Map());
	skills.findByIds.mockResolvedValue([]);
	// No skill is synced unless a test links it.
	links?.isLinked.mockResolvedValue(false);
	links?.findSyncStates.mockResolvedValue(new Map());
	links?.findSyncedFrom.mockResolvedValue(null);
	// Skill Sync is off unless a test turns it on.
	if (skillSyncGate) Object.assign(skillSyncGate, { isEnabled: false });
}
