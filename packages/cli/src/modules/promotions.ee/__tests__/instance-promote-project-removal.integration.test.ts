import { EventService } from '@n8n/backend-services';
import { createTeamProject, createWorkflow, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { Person, Project } from '@n8n/db';
import { Container } from '@n8n/di';
import type { InstanceSettings } from 'n8n-core';
import { mkdtempSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { createOwnerWithApiKey } from '@test-integration/db/users';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import type { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionEnvironmentProjectRepository } from '../database/repositories/promotion-environment-project.repository';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionProviderRepository } from '../database/repositories/promotion-provider.repository';
import { PromotionRunRepository } from '../database/repositories/promotion-run.repository';
import { PromotionSettingsService } from '../promotion-settings.service';
import { PromotionWorkingDirectoryService } from '../promotion-working-directory.service';
import { PromotionsService } from '../promotions.service';
import { createFixtureGit } from './utils/git-remote-fixture';
import { createProjectEnvironment, insertTokenProvider } from './utils/promotion-fixtures';

const instanceFolder = mkdtempSync(path.join(tmpdir(), 'promote-project-removal-'));
const emptyRemoteSeed = path.join(instanceFolder, 'empty-remote.git');
Container.set(
	PromotionWorkingDirectoryService,
	new PromotionWorkingDirectoryService(mock<InstanceSettings>({ n8nFolder: instanceFolder })),
);
mockInstance(ActiveWorkflowManager);
const server = setupTestServer({
	reuseServer: true,
	endpointGroups: ['publicApi'],
	modules: ['promotions', 'n8n-packages', 'data-table'],
	enabledFeatures: ['feat:promotions', 'feat:projectRole:admin', 'feat:folders'],
});

let remoteRoot: string;
let remoteUrl: string;
let owner: Person;
let orders: Project;
let billing: Project;
let defaultEnvironment: PromotionEnvironment;
let ownPromote: PromotionEnvironment;
let emit: MockInstance<EventService['emit']>;

const linkRepository = () => Container.get(PromotionEnvironmentProjectRepository);
const git = (dir: string) => createFixtureGit(dir);
const head = async () => (await git(remoteUrl).revparse(['main'])).trim();
const commitsSince = async (before: string) =>
	Number((await git(remoteUrl).raw(['rev-list', '--count', `${before}..main`])).trim());

async function link(environmentId: string, projectId: string) {
	return await server
		.publicApiAgentFor(owner)
		.post(`/promotions/environments/${environmentId}/projects/${projectId}`);
}

beforeAll(async () => {
	await initNodeTypes();
	await git(instanceFolder).raw(['init', '--bare', '--initial-branch=main', emptyRemoteSeed]);
});

beforeEach(async () => {
	await Container.get(PromotionRunRepository).delete({});
	await linkRepository().delete({});
	await Container.get(PromotionEnvironmentRepository).delete({});
	await Container.get(PromotionProviderRepository).delete({});
	await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'ProjectRelation', 'Project']);
	vi.stubEnv('N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED', 'true');

	owner = await createOwnerWithApiKey();
	await Container.get(PromotionSettingsService).update(owner, { projectEnvironments: true });
	orders = await createTeamProject('Orders', owner);
	billing = await createTeamProject('Billing', owner);
	await createWorkflow({ name: 'Process order', nodes: [], connections: {} }, orders);
	await createWorkflow({ name: 'Send invoice', nodes: [], connections: {} }, billing);

	remoteRoot = await mkdtemp(path.join(tmpdir(), 'promote-project-removal-remote-'));
	remoteUrl = path.join(remoteRoot, 'default.git');
	await cp(emptyRemoteSeed, remoteUrl, { recursive: true });
	const provider = await insertTokenProvider({ name: 'Default' });
	defaultEnvironment = await Container.get(PromotionEnvironmentRepository).insertEnvironment({
		name: 'Default',
		scope: 'instance',
		providerId: provider.id,
		remote: { schemaVersion: 1, remoteUrl },
		direction: 'promote',
		settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
	});
	const baseline = await Container.get(PromotionsService).promote(defaultEnvironment.id, owner, {
		commitMessage: 'Baseline',
	});
	expect(baseline.status).toBe('promoted');
	ownPromote = await createProjectEnvironment({
		providerId: provider.id,
		remoteUrl: path.join(remoteRoot, 'own.git'),
		direction: 'promote',
	});

	emit = vi.spyOn(Container.get(EventService), 'emit');
	emit.mockClear();
}, 60_000);

afterEach(async () => {
	emit.mockRestore();
	vi.unstubAllEnvs();
	await rm(remoteRoot, { recursive: true, force: true });
});

afterAll(async () => {
	await rm(instanceFolder, { recursive: true, force: true });
});

describe('Linking a project to its own Promote environment', () => {
	it('commits the removal to the base branch of the default Promote environment, then saves the link', async () => {
		const before = await head();

		const response = await link(ownPromote.id, orders.id);

		expect(response.status, JSON.stringify(response.body)).toBe(200);
		expect(response.body).toEqual({ projectId: orders.id, environmentId: ownPromote.id });
		expect(await commitsSince(before)).toBe(1);
		expect(await linkRepository().findForProject(orders.id, 'promote')).toMatchObject({
			environmentId: ownPromote.id,
		});
	});
});
