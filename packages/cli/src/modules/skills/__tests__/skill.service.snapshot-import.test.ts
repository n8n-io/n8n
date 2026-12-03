import type { User } from '@n8n/db';
import { ConflictError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';
import { mock } from 'vitest-mock-extended';

import {
	createSkillServices,
	resetSkillMocks,
	skillRow,
	versionRow,
	TX_CTX,
} from './test-utils/skill-services';
import type { SkillSnapshotImportInput } from '../utils/skill-snapshot-import';
import { INSTANCE_SKILL_WORKFLOWS_MESSAGE } from '../utils/skill-workflow-mentions';

const services = createSkillServices();
const { service, skills, projectScope, txRunner, workflowsInSkillsGate } = services;
const user = mock<User>();
const latest = versionRow(skillRow('skill_import', { projectId: 'project' }), 7, {
	id: randomUUID(),
});
const source = {
	originVersionId: randomUUID(),
	skill: { name: 'New name', description: 'A guide', instructions: 'Use this guide.' },
	frontmatter: null,
};
const input = {
	skillId: latest.skill.id,
	target: { projectId: 'project' },
	snapshots: [source],
	current: { originVersionId: source.originVersionId },
};

beforeEach(async () => {
	await resetSkillMocks(services);
	projectScope.getProjectIds.mockResolvedValue(null);
	skills.findImportSnapshots.mockResolvedValue([]);
	skills.insertSavedVersion.mockResolvedValue(randomUUID());
});

it('checks create permission before any name lock or reads', async () => {
	projectScope.getProjectIds.mockResolvedValue([]);
	await expect(
		service.importSnapshots(user, { ...input, expectedVersionId: null }),
	).rejects.toThrow(ForbiddenError);
	expect(projectScope.getProjectIds).toHaveBeenCalledExactlyOnceWith(
		user,
		['projectSkill:create'],
		TX_CTX,
	);
	expect(skills.lockNames).not.toHaveBeenCalled();
	expect(skills.findByIds).not.toHaveBeenCalled();
	expect(skills.findLatestSaved).not.toHaveBeenCalled();
});

it.each([false, true])('locks, reads and writes in order (new Skill: %s)', async (isNew) => {
	const commit = vi.fn();
	skills.findProjects.mockResolvedValue(
		new Map([['project', { name: 'Project', type: 'team', icon: null }]]),
	);
	skills.findLatestSaved.mockResolvedValue(new Map([[latest.skill.id, latest]]));
	skills.createSkill.mockResolvedValue(randomUUID());

	txRunner.run.mockImplementation(async (_ctx, fn) => {
		const result = await fn(TX_CTX);
		commit();
		return result;
	});
	const refresh = vi.spyOn(service, 'refreshFollowingAgents');
	await service.importSnapshots(user, {
		...input,
		expectedVersionId: isNew ? null : latest.version.id,
	});
	const calls = isNew
		? [
				projectScope.getProjectIds,
				skills.findProjects,
				skills.lockNames,
				skills.findByIds,
				skills.createSkill,
				commit,
				refresh,
			]
		: [
				skills.lockForEdit,
				skills.findLatestSaved,
				projectScope.getProjectIds,
				skills.findImportSnapshots,
				skills.lockNames,
				skills.insertSavedVersion,
				commit,
				refresh,
			];
	const order = calls.map((call) => call.mock.invocationCallOrder[0]);
	for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
	expect(isNew ? skills.findLatestSaved : skills.findByIds).not.toHaveBeenCalled();
});

it.each([
	['missing', NotFoundError],
	['denied', ForbiddenError],
	['stale version', ConflictError],
	['changed scope', ConflictError],
] as const)('refuses %s Skills before reading mappings', async (state, error) => {
	if (state !== 'missing')
		skills.findLatestSaved.mockResolvedValue(new Map([[latest.skill.id, latest]]));
	if (state === 'denied')
		projectScope.getProjectIds.mockResolvedValueOnce(null).mockResolvedValueOnce([]);
	await expect(
		service.importSnapshots(user, {
			...input,
			expectedVersionId: state === 'changed scope' ? latest.version.id : randomUUID(),
			target: state === 'changed scope' ? { projectId: 'another-project' } : input.target,
		}),
	).rejects.toThrow(error);
	expect(projectScope.getProjectIds).toHaveBeenCalledTimes(state === 'missing' ? 0 : 2);
	expect(skills.findImportSnapshots).not.toHaveBeenCalled();
});

it('refuses workflow mentions in instance snapshots before starting a transaction', async () => {
	workflowsInSkillsGate.isEnabled.mockResolvedValue(true);
	const batch: SkillSnapshotImportInput = {
		...input,
		target: { projectId: null },
		expectedVersionId: null,
		snapshots: [
			{ ...source, skill: { ...source.skill, instructions: '[Run](n8n://workflow/workflow-id)' } },
		],
	};
	await expect(service.importSnapshots(user, batch)).rejects.toThrow(
		INSTANCE_SKILL_WORKFLOWS_MESSAGE,
	);
	expect(txRunner.run).not.toHaveBeenCalled();
});

it('rejects invalid lookup UUIDs before querying', async () => {
	await expect(
		service.findImportSnapshots(input.skillId, ['invalid'], input.target),
	).rejects.toThrow(UserError);
	expect(skills.findByIds).not.toHaveBeenCalled();
});
