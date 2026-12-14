import { SELF_HEALING_FLAG, SELF_HEALING_STATUS_BATCH_LIMIT } from '@n8n/api-types';
import { PostHogClient, TelemetryProxy } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	mockInstance,
	shareWorkflowWithProjects,
} from '@n8n/backend-test-utils';
import { GlobalConfig, InstanceAiConfig } from '@n8n/config';
import { SharedWorkflowRepository, WorkflowRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { AuthHandlerRegistry } from '@/auth/auth-handler.registry';
import { ControllerRegistry } from '@/controller.registry';
import { License } from '@/license';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createUser } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { InstanceAiSettingsService } from '../../instance-ai-settings.service';
import { InstanceAiService } from '../../instance-ai.service';
import { WorkflowSuggestion } from '../../workflow-suggestions/database/workflow-suggestion.entity';
import { SelfHealingConfiguration } from '../database/self-healing-configuration.entity';
import { SelfHealingResult } from '../database/self-healing-result.entity';
import {
	SelfHealingResultRepository,
	type CreateSelfHealingResult,
} from '../database/self-healing-result.repository';
import { SelfHealingConfigurationService } from '../self-healing-configuration.service';
import { addReviewer } from './support/configuration';

mockInstance(ActiveWorkflowManager);
mockInstance(TelemetryProxy);
mockInstance(InstanceAiService);
Container.get(InstanceAiConfig).assistantAgentEnabled = false;

const server = setupTestServer({
	modules: ['instance-ai'],
	endpointGroups: [],
	setupTimeout: 30_000,
});

let configurations: SelfHealingConfigurationService;
let results: SelfHealingResultRepository;

beforeAll(async () => {
	await import('../self-healing-status.controller.js');
	Container.get(ControllerRegistry).activate(server.app);
	await Container.get(AuthHandlerRegistry).init();
	configurations = Container.get(SelfHealingConfigurationService);
	results = Container.get(SelfHealingResultRepository);
});

beforeEach(() => {
	Container.get(GlobalConfig).instanceAi.workflowSuggestionsEnabled = true;
	const instanceAiSettings = Container.get(InstanceAiSettingsService);
	vi.spyOn(instanceAiSettings, 'isInstanceAiEnabled').mockReturnValue(true);
	vi.spyOn(instanceAiSettings, 'isSetupCompleted').mockResolvedValue(true);
});

afterEach(async () => {
	vi.restoreAllMocks();
	const dataSource = Container.get(DataSource);
	await dataSource.getRepository(WorkflowSuggestion).createQueryBuilder().delete().execute();
	await dataSource.getRepository(SelfHealingResult).createQueryBuilder().delete().execute();
	await dataSource.getRepository(SelfHealingConfiguration).createQueryBuilder().delete().execute();
});

type ConfigurationInput = Parameters<SelfHealingConfigurationService['save']>[2];

async function saveConfiguration(
	user: User,
	projectId: string,
	overrides: Partial<ConfigurationInput> = {},
) {
	return await configurations.save(user, projectId, {
		scope: 'all',
		workflowIds: [],
		reviewerIds: [user.id],
		includeAllProjectMembers: false,
		includeSubWorkflows: false,
		enabled: true,
		...overrides,
	});
}

async function saveResult(
	input: Pick<
		CreateSelfHealingResult,
		'configurationId' | 'workflowId' | 'projectId' | 'backgroundUserId' | 'executionId'
	> & {
		outcome?: CreateSelfHealingResult['outcome'];
	},
) {
	return await results.createResult(
		{
			...input,
			outcome: input.outcome ?? 'fix_ready',
			summary: 'Fix summary',
			report: 'Fix report',
			completedAt: new Date(),
			usage: { credits: 1, turns: 2, durationSeconds: 15 },
		},
		{},
	);
}

async function savePendingSuggestion(
	id: string,
	input: { workflowId: string; projectId: string; backgroundUserId: string; resultId: string },
) {
	await Container.get(DataSource)
		.getRepository(WorkflowSuggestion)
		.save({
			id,
			workflowId: input.workflowId,
			projectId: input.projectId,
			backgroundUserId: input.backgroundUserId,
			expectedBaseline: { publishedVersionId: 'v1', checksum: 'c1' },
			state: 'pending',
			closedReason: null,
			closedAt: null,
			resultKind: 'fix_ready',
			appliedVersionId: null,
			appliedChecksum: null,
			appliedAction: null,
			appliedActorId: null,
			payload: { graph: { nodes: [], connections: {} }, explanation: 'Fix' },
			selfHealingResultId: input.resultId,
		});
}

async function fetchWorkflowStatuses(user: User, workflowIds: string[]) {
	const response = await server
		.authAgentFor(user)
		.post('/self-healing/workflows/status')
		.send({ workflowIds })
		.expect(200);
	return response.body.data;
}

async function fetchExecutionStatuses(user: User, executionIds: string[]) {
	const response = await server
		.authAgentFor(user)
		.post('/self-healing/executions/status')
		.send({ executionIds })
		.expect(200);
	return response.body.data;
}

async function createTeamFixture() {
	const admin = await createMember();
	const editor = await createMember();
	const viewer = await createMember();
	const outsider = await createMember();
	const project = await createTeamProject('Team Project', admin);
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	return { admin, editor, viewer, outsider, project };
}

describe('POST /self-healing/workflows/status and POST /self-healing/executions/status', () => {
	it('validates batch limits and accepts repeated IDs', async () => {
		const { admin, project } = await createTeamFixture();
		const workflow = await createWorkflow({}, project);
		const config = await saveConfiguration(admin, project.id, {
			scope: 'selected',
			workflowIds: [workflow.id],
		});
		const saved = await saveResult({
			configurationId: config.id,
			workflowId: workflow.id,
			projectId: project.id,
			backgroundUserId: admin.id,
			executionId: 'exec-1',
		});

		const agent = server.authAgentFor(admin);
		const tooMany = Array.from(
			{ length: SELF_HEALING_STATUS_BATCH_LIMIT + 1 },
			(_, i) => `id-${i}`,
		);
		const fillTo = (first: string) => [
			first,
			...Array.from({ length: SELF_HEALING_STATUS_BATCH_LIMIT - 1 }, (_, i) => `missing-${i}`),
		];

		await agent.post('/self-healing/workflows/status').send({ workflowIds: [] }).expect(400);
		await agent.post('/self-healing/workflows/status').send({ workflowIds: tooMany }).expect(400);
		await agent.post('/self-healing/executions/status').send({ executionIds: [] }).expect(400);
		await agent.post('/self-healing/executions/status').send({ executionIds: tooMany }).expect(400);

		const workflowStatus = {
			covered: true,
			configurationId: config.id,
			openFixCount: 1,
			latestOpenFix: { resultId: saved.id, projectId: project.id, workflowId: workflow.id },
		};
		expect(await fetchWorkflowStatuses(admin, fillTo(workflow.id))).toEqual({
			[workflow.id]: workflowStatus,
		});
		expect(await fetchWorkflowStatuses(admin, [workflow.id, workflow.id])).toEqual({
			[workflow.id]: workflowStatus,
		});
		expect(await fetchExecutionStatuses(admin, fillTo('exec-1'))).toEqual({
			'exec-1': {
				resultId: saved.id,
				projectId: project.id,
				workflowId: workflow.id,
				outcome: 'fix_ready',
			},
		});
	});

	it('returns coverage and gates configurationId by project configuration access without 403s', async () => {
		const { admin, editor, viewer, outsider, project } = await createTeamFixture();
		const globalAdmin = await createAdmin();
		const customAdmin = await createMember();
		const customRole = await createCustomRoleWithScopeSlugs(['workflow:read', 'project:update'], {
			roleType: 'project',
		});
		await linkUserToProject(customAdmin, project, customRole.slug);

		const coveredAllWf = await createWorkflow({}, project);
		const pausedSelectedWf = await createWorkflow({}, project);
		const archivedWf = await createWorkflow({}, project);
		await Container.get(WorkflowRepository).update(archivedWf.id, { isArchived: true });

		// Enabled all-scope config + paused explicit selection overriding one workflow.
		const allConfig = await saveConfiguration(admin, project.id, {
			reviewerIds: [admin.id, editor.id],
		});
		const pausedConfig = await saveConfiguration(admin, project.id, {
			scope: 'selected',
			workflowIds: [pausedSelectedWf.id],
			enabled: false,
		});

		// Personal project owned by `editor`, with a config and workflow.
		const personalProject = await getPersonalProject(editor);
		const personalWf = await createWorkflow({}, personalProject);
		const personalConfig = await saveConfiguration(editor, personalProject.id, {
			reviewerIds: [],
			includeAllProjectMembers: true,
		});

		const allIds = [coveredAllWf.id, pausedSelectedWf.id, archivedWf.id, personalWf.id, 'missing'];
		const noOpenFixes = { openFixCount: 0, latestOpenFix: null };
		const expectedTeamAdminStatuses = {
			[coveredAllWf.id]: { covered: true, configurationId: allConfig.id, ...noOpenFixes },
			[pausedSelectedWf.id]: { covered: false, configurationId: pausedConfig.id, ...noOpenFixes },
		};

		// Team admin: sees configurationId for team workflows (including paused override), not archived/personal.
		expect(await fetchWorkflowStatuses(admin, allIds)).toEqual(expectedTeamAdminStatuses);

		// Custom project role with project:update: also receives configurationId.
		expect(await fetchWorkflowStatuses(customAdmin, allIds)).toEqual(expectedTeamAdminStatuses);

		// Team editor: gets team coverage without configurationId (paused team wf omitted as empty),
		// and gets configurationId for their own personal project.
		expect(await fetchWorkflowStatuses(editor, allIds)).toEqual({
			[coveredAllWf.id]: { covered: true, configurationId: null, ...noOpenFixes },
			[personalWf.id]: { covered: true, configurationId: personalConfig.id, ...noOpenFixes },
		});

		// Team viewer: sees coverage without 403 and without configurationId.
		expect(await fetchWorkflowStatuses(viewer, allIds)).toEqual({
			[coveredAllWf.id]: { covered: true, configurationId: null, ...noOpenFixes },
		});

		// Global admin: can configure team projects, cannot configure another user's personal project.
		expect(await fetchWorkflowStatuses(globalAdmin, allIds)).toEqual({
			...expectedTeamAdminStatuses,
			[personalWf.id]: { covered: true, configurationId: null, ...noOpenFixes },
		});

		// Outsider without read access: all workflows omitted.
		expect(await fetchWorkflowStatuses(outsider, allIds)).toEqual({});
	});

	it('respects reviewer, workflow edit, transfer, and sub-workflow permissions for open fixes and execution links', async () => {
		const { admin, editor, viewer, project } = await createTeamFixture();
		const nonReviewerEditor = await createMember();
		await linkUserToProject(nonReviewerEditor, project, 'project:editor');

		const otherProject = await createTeamProject('Other Project', admin);
		const workflow = await createWorkflow({}, project);
		const transferredWf = await createWorkflow({}, project);
		const subWorkflow = await createWorkflow({}, project);

		const config = await saveConfiguration(admin, project.id, {
			scope: 'selected',
			workflowIds: [workflow.id, transferredWf.id],
			reviewerIds: [admin.id, editor.id],
			includeSubWorkflows: true,
		});
		await addReviewer(config.id, viewer.id);

		const save = async (
			executionId: string,
			overrides: Partial<Parameters<typeof saveResult>[0]> = {},
		) =>
			await saveResult({
				configurationId: config.id,
				workflowId: workflow.id,
				projectId: project.id,
				backgroundUserId: admin.id,
				executionId,
				...overrides,
			});

		const openFix = await save('exec-fix-ready');
		const openNeedsYou = await save('exec-needs-you', { outcome: 'needs_you' });
		await results.update(openFix.id, { updatedAt: new Date('2026-01-01T10:00:00.000Z') });
		await results.update(openNeedsYou.id, { updatedAt: new Date('2026-01-01T11:00:00.000Z') });
		// Closed states: could_not_fix (auto-closed) and dismissed.
		await save('exec-could-not-fix', { outcome: 'could_not_fix' });
		const dismissed = await save('exec-dismissed');
		await results.closeResult(dismissed.id, 'dismissed', {});

		// Result whose workflow later transferred out of the original project.
		await save('exec-transferred', { workflowId: transferredWf.id });
		await Container.get(SharedWorkflowRepository).syncImportedWorkflowOwner(
			transferredWf.id,
			otherProject.id,
		);

		// Result with a suggestion targeting a sub-workflow in another project (inaccessible target).
		const subResult = await save('exec-inaccessible-sub');
		await Container.get(SharedWorkflowRepository).syncImportedWorkflowOwner(
			subWorkflow.id,
			otherProject.id,
		);
		await savePendingSuggestion('suggestion-inaccessible-sub', {
			workflowId: subWorkflow.id,
			projectId: project.id,
			backgroundUserId: admin.id,
			resultId: subResult.id,
		});

		const execIds = [
			'exec-fix-ready',
			'exec-needs-you',
			'exec-could-not-fix',
			'exec-dismissed',
			'exec-transferred',
			'exec-inaccessible-sub',
			'exec-missing',
		];

		// Reviewer + editor: sees both open results (fix_ready + needs_you) and targets the newest one.
		expect(await fetchWorkflowStatuses(editor, [workflow.id, transferredWf.id])).toEqual({
			[workflow.id]: {
				covered: true,
				configurationId: null,
				openFixCount: 2,
				latestOpenFix: {
					resultId: openNeedsYou.id,
					projectId: project.id,
					workflowId: workflow.id,
				},
			},
		});
		expect(await fetchExecutionStatuses(editor, execIds)).toEqual({
			'exec-fix-ready': {
				resultId: openFix.id,
				projectId: project.id,
				workflowId: workflow.id,
				outcome: 'fix_ready',
			},
			'exec-needs-you': {
				resultId: openNeedsYou.id,
				projectId: project.id,
				workflowId: workflow.id,
				outcome: 'needs_you',
			},
		});

		// Non-reviewer editor: sees coverage, 0 open fixes, and no execution links.
		expect(await fetchWorkflowStatuses(nonReviewerEditor, [workflow.id])).toEqual({
			[workflow.id]: { covered: true, configurationId: null, openFixCount: 0, latestOpenFix: null },
		});
		expect(await fetchExecutionStatuses(nonReviewerEditor, execIds)).toEqual({});

		// Viewer (even if listed as reviewer): lacks workflow:update, sees 0 open fixes and no execution links.
		expect(await fetchWorkflowStatuses(viewer, [workflow.id])).toEqual({
			[workflow.id]: { covered: true, configurationId: null, openFixCount: 0, latestOpenFix: null },
		});
		expect(await fetchExecutionStatuses(viewer, execIds)).toEqual({});
	});

	it('counts an open fix for each workflow that its pending suggestions change', async () => {
		const { admin, editor, project } = await createTeamFixture();
		const parent = await createWorkflow({}, project);
		const sub = await createWorkflow({}, project);
		const config = await saveConfiguration(admin, project.id, {
			scope: 'selected',
			workflowIds: [parent.id],
			reviewerIds: [editor.id],
			includeSubWorkflows: true,
		});
		const result = await saveResult({
			configurationId: config.id,
			workflowId: parent.id,
			projectId: project.id,
			backgroundUserId: admin.id,
			executionId: 'exec-parent',
		});
		// The parent is also a target, so its count must stay at one result.
		await savePendingSuggestion('suggestion-parent', {
			workflowId: parent.id,
			projectId: project.id,
			backgroundUserId: admin.id,
			resultId: result.id,
		});
		await savePendingSuggestion('suggestion-sub', {
			workflowId: sub.id,
			projectId: project.id,
			backgroundUserId: admin.id,
			resultId: result.id,
		});

		const latestOpenFix = { resultId: result.id, projectId: project.id, workflowId: parent.id };
		expect(await fetchWorkflowStatuses(editor, [parent.id, sub.id])).toEqual({
			[parent.id]: { covered: true, configurationId: null, openFixCount: 1, latestOpenFix },
			[sub.id]: { covered: false, configurationId: null, openFixCount: 1, latestOpenFix },
		});
		expect(await fetchWorkflowStatuses(editor, [sub.id])).toEqual({
			[sub.id]: { covered: false, configurationId: null, openFixCount: 1, latestOpenFix },
		});
	});

	it('returns execution links only to reviewers who can read executions', async () => {
		const { admin, project } = await createTeamFixture();
		const reviewer = await createMember();
		const role = await createCustomRoleWithScopeSlugs(['workflow:read', 'workflow:update'], {
			roleType: 'project',
		});
		await linkUserToProject(reviewer, project, role.slug);
		const workflow = await createWorkflow({}, project);
		const config = await saveConfiguration(admin, project.id, {
			reviewerIds: [admin.id, reviewer.id],
		});
		const saved = await saveResult({
			configurationId: config.id,
			workflowId: workflow.id,
			projectId: project.id,
			backgroundUserId: admin.id,
			executionId: 'exec-1',
		});

		// The reviewer still sees the open fix on the workflow.
		expect(await fetchWorkflowStatuses(reviewer, [workflow.id])).toEqual({
			[workflow.id]: {
				covered: true,
				configurationId: null,
				openFixCount: 1,
				latestOpenFix: { resultId: saved.id, projectId: project.id, workflowId: workflow.id },
			},
		});
		expect(await fetchExecutionStatuses(reviewer, ['exec-1'])).toEqual({});
		expect(await fetchExecutionStatuses(admin, ['exec-1'])).toEqual({
			'exec-1': {
				resultId: saved.id,
				projectId: project.id,
				workflowId: workflow.id,
				outcome: 'fix_ready',
			},
		});
	});

	it('includes paused workflows when open reviewer-visible fixes still exist', async () => {
		const { admin, editor, project } = await createTeamFixture();
		const workflow = await createWorkflow({}, project);
		const config = await saveConfiguration(admin, project.id, {
			scope: 'selected',
			workflowIds: [workflow.id],
			reviewerIds: [editor.id],
			enabled: false,
		});
		const saved = await saveResult({
			configurationId: config.id,
			workflowId: workflow.id,
			projectId: project.id,
			backgroundUserId: admin.id,
			executionId: 'exec-paused',
		});

		expect(await fetchWorkflowStatuses(editor, [workflow.id])).toEqual({
			[workflow.id]: {
				covered: false,
				configurationId: null,
				openFixCount: 1,
				latestOpenFix: { resultId: saved.id, projectId: project.id, workflowId: workflow.id },
			},
		});
	});

	it('returns coverage without configurationId for a workflow shared from a personal project', async () => {
		const { editor, project } = await createTeamFixture();
		const owner = await createUser();
		const personal = await getPersonalProject(owner);
		const sharedWf = await createWorkflow({}, personal);
		await shareWorkflowWithProjects(sharedWf, [{ project }]);
		await saveConfiguration(owner, personal.id, {
			reviewerIds: [],
			includeAllProjectMembers: true,
		});

		expect(await fetchWorkflowStatuses(editor, [sharedWf.id])).toEqual({
			[sharedWf.id]: {
				covered: true,
				configurationId: null,
				openFixCount: 0,
				latestOpenFix: null,
			},
		});
	});

	it('keeps an imported workflow ID that matches an object prototype key', async () => {
		const { admin, project } = await createTeamFixture();
		await createWorkflow({ id: '__proto__' }, project);
		const config = await saveConfiguration(admin, project.id);

		const data = await fetchWorkflowStatuses(admin, ['__proto__']);

		expect(Object.getOwnPropertyDescriptor(data, '__proto__')?.value).toEqual({
			covered: true,
			configurationId: config.id,
			openFixCount: 0,
			latestOpenFix: null,
		});
	});

	it.each([
		{
			label: 'workflowSuggestionsEnabled is false',
			setting: false,
			assistantEnabled: true,
			type: 'default',
			flag: true,
			enterprise: false,
		},
		{
			label: 'Assistant is disabled',
			setting: true,
			assistantEnabled: false,
			type: 'default',
			flag: true,
			enterprise: false,
		},
		{
			label: 'self-hosted Enterprise instance',
			setting: true,
			assistantEnabled: true,
			type: 'default',
			flag: true,
			enterprise: true,
		},
		{
			label: 'Cloud PostHog flag is off',
			setting: true,
			assistantEnabled: true,
			type: 'cloud',
			flag: false,
			enterprise: false,
		},
	] as const)(
		'returns empty results when self-healing is unavailable ($label)',
		async ({ setting, assistantEnabled, type, flag, enterprise }) => {
			const { admin, project } = await createTeamFixture();
			const workflow = await createWorkflow({}, project);
			const config = await saveConfiguration(admin, project.id);
			await saveResult({
				configurationId: config.id,
				workflowId: workflow.id,
				projectId: project.id,
				backgroundUserId: admin.id,
				executionId: 'exec-disabled',
			});

			const globalConfig = Container.get(GlobalConfig);
			const previous = {
				setting: globalConfig.instanceAi.workflowSuggestionsEnabled,
				type: globalConfig.deployment.type,
			};
			globalConfig.instanceAi.workflowSuggestionsEnabled = setting;
			globalConfig.deployment.type = type;
			vi.spyOn(Container.get(InstanceAiSettingsService), 'isInstanceAiEnabled').mockReturnValue(
				assistantEnabled,
			);
			vi.spyOn(Container.get(License), 'isEnterprisePlan').mockReturnValue(enterprise);
			vi.spyOn(Container.get(PostHogClient), 'getFeatureFlagForInstance').mockImplementation(
				async (name) => (name === SELF_HEALING_FLAG ? flag : undefined),
			);

			try {
				expect(await fetchWorkflowStatuses(admin, [workflow.id])).toEqual({});
				expect(await fetchExecutionStatuses(admin, ['exec-disabled'])).toEqual({});
			} finally {
				globalConfig.instanceAi.workflowSuggestionsEnabled = previous.setting;
				globalConfig.deployment.type = previous.type;
			}
		},
	);
});
