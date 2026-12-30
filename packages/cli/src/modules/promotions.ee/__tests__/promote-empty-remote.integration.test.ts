import { createTeamProject, createWorkflow, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { Person, Project } from '@n8n/db';
import { SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { InstanceSettings } from 'n8n-core';
import { mkdtempSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { createOwnerWithApiKey } from '@test-integration/db/users';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { PromotionsService } from '../promotions.service';
import { createFixtureGit } from './utils/git-remote-fixture';
import {
	expectPushed,
	giveGenericGitReviews,
	insertTokenProvider,
} from './utils/promotion-fixtures';

const instanceFolder = mkdtempSync(path.join(tmpdir(), 'promote-empty-remote-'));
Container.set(
	PromotionWorkingDirectoryService,
	new PromotionWorkingDirectoryService(mock<InstanceSettings>({ n8nFolder: instanceFolder })),
);
mockInstance(ActiveWorkflowManager);
setupTestServer({
	reuseServer: true,
	modules: ['promotions', 'n8n-packages', 'data-table'],
	enabledFeatures: ['feat:promotions', 'feat:folders'],
});

const environmentRows = () => Container.get(DataSource).getRepository(PromotionEnvironment);

let remoteRoot: string;
let takeGenericGitReviews: () => void;
let owner: Person;
let orders: Project;

beforeAll(async () => {
	await initNodeTypes();
});

beforeEach(async () => {
	await Container.get(PromotionRunRepository).delete({});
	await Container.get(PromotionEnvironmentProjectRepository).delete({});
	await environmentRows().delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
	await Container.get(SettingsRepository).delete({ key: 'promotions.requireApproval' });
	await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'ProjectRelation', 'Project']);
	vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');
	owner = await createOwnerWithApiKey();
	await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
	orders = await createTeamProject('Orders', owner);
	await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, orders);
	remoteRoot = await mkdtemp(path.join(tmpdir(), 'promote-empty-remote-remote-'));
	// Only a provider with reviews pushes to a new branch.
	takeGenericGitReviews = giveGenericGitReviews();
});

afterEach(async () => {
	takeGenericGitReviews();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await rm(remoteRoot, { recursive: true, force: true });
});

afterAll(async () => {
	await rm(instanceFolder, { recursive: true, force: true });
});

async function setUpEmptyRemote(scope: 'instance' | 'projects') {
	const bareDir = path.join(remoteRoot, 'remote.git');
	await createFixtureGit().raw(['init', '--bare', '--initial-branch=main', bareDir]);
	const provider = await insertTokenProvider({ name: 'Git' });
	const environment = await Container.get(PromotionEnvironmentRepository).insertEnvironment(
		{
			name: 'Production',
			scope,
			providerId: provider.id,
			remote: { schemaVersion: 1, remoteUrl: bareDir },
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true },
		},
		{},
	);
	if (scope === 'projects') {
		await Container.get(PromotionEnvironmentProjectRepository).linkProject(
			orders.id,
			environment.id,
			'promote',
		);
	}
	return { remote: createFixtureGit(bareDir), environment };
}

const firstPromote = async (promote: 'instance' | 'project', environmentId: string) => {
	const service = Container.get(PromotionsService);
	return promote === 'instance'
		? await service.promote(environmentId, owner, { commitMessage: 'First promote' })
		: await service.promoteProjectSelection(orders.id, owner, { commitMessage: 'First promote' });
};

describe('First Promote to a new branch', () => {
	it.each([
		{ promote: 'instance', scope: 'instance' },
		{ promote: 'project', scope: 'instance' },
		{ promote: 'project', scope: 'projects' },
	] as const)(
		'creates the base branch of an empty repository with an empty commit ($promote Promote, $scope environment)',
		async ({ promote, scope }) => {
			const { remote, environment } = await setUpEmptyRemote(scope);

			const result = await firstPromote(promote, environment.id);

			expectPushed(result);
			expect(result.git.branchName).toMatch(/^n8n-promotion\//);
			expect((await remote.raw(['rev-list', 'main'])).trim().split('\n')).toHaveLength(1);
			expect(await remote.raw(['ls-tree', 'main'])).toBe('');
			expect((await remote.raw(['log', '-1', '--format=%ae', 'main'])).trim()).toBe(owner.email);
			expect((await remote.revparse([`${result.git.commitSha}^`])).trim()).toBe(
				(await remote.revparse(['main'])).trim(),
			);
			// The promotion commit adds the entity files and no manifest.json.
			const added = await remote.raw(['diff', '--name-status', 'main', result.git.commitSha]);
			expect(added).toMatch(/^A\tn8n\/projects\/[^/]+\/project\.json$/m);
			expect(added).not.toMatch(/manifest\.json/);
		},
		60_000,
	);

	it('asks to create the base branch when the repository has other branches but not the base branch', async () => {
		const { remote, environment } = await setUpEmptyRemote('instance');
		const first = await firstPromote('instance', environment.id);
		expectPushed(first);
		await remote.raw(['update-ref', '-d', 'refs/heads/main']);

		await expect(firstPromote('instance', environment.id)).rejects.toThrow(
			'Remote branch does not exist: main. Create the branch in the repository first, then try again.',
		);
		expect((await remote.raw(['for-each-ref', '--format=%(refname)'])).trim()).toBe(
			`refs/heads/${first.git.branchName}`,
		);
	}, 60_000);
});
