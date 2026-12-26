import type { CredentialsFinderService } from '@n8n/backend-services';
import type {
	CredentialsRepository,
	Project,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	User,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { FORMAT_VERSION, type PackageManifest } from '@/modules/n8n-packages';
import type { ProjectService } from '@/services/project.service.ee';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { PromoteDependencyCheckService } from '../promote-dependency-check.service';

const ALPHA = { id: 'A', name: 'Alpha', target: 'projects/alpha-A' };
const BETA = { id: 'B', name: 'Beta', type: 'team' } as Project;
const usedBy = [{ kind: 'workflow' as const, id: 'wf' }];

/** The export of Alpha: one workflow that uses a credential and calls a workflow of Beta. */
const manifest: PackageManifest = {
	packageFormatVersion: FORMAT_VERSION,
	sourceN8nVersion: '2.0.0',
	sourceId: 'source',
	projects: [ALPHA],
	workflows: [
		{ id: 'wf', name: 'Sync', target: `${ALPHA.target}/workflows/sync-wf`, isArchived: false },
	],
	requirements: {
		credentials: [{ id: 'C', name: 'CRM key', type: 'httpHeaderAuth', usedBy }],
		workflows: [{ id: 'sub', name: 'Notify', usedBy }],
	},
};

describe('PromoteDependencyCheckService', () => {
	const credentialsRepository = mock<CredentialsRepository>();
	const sharedCredentialsRepository = mock<SharedCredentialsRepository>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const workflowRepository = mock<WorkflowRepository>();
	const credentialsFinder = mock<CredentialsFinderService>();
	const workflowFinder = mock<WorkflowFinderService>();
	const projectService = mock<ProjectService>();
	const service = new PromoteDependencyCheckService(
		credentialsRepository,
		sharedCredentialsRepository,
		sharedWorkflowRepository,
		workflowRepository,
		credentialsFinder,
		workflowFinder,
		projectService,
		mock<VariablesService>(),
	);
	const user = mock<User>();

	beforeEach(() => {
		vi.resetAllMocks();
		credentialsRepository.findNamesByIds.mockResolvedValue([{ id: 'C', name: 'Local key' }]);
		sharedCredentialsRepository.findOwnerProjectsByCredentialIds.mockResolvedValue(
			new Map([['C', BETA]]),
		);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([['sub', BETA]]),
		);
		workflowRepository.findByIds.mockResolvedValue([
			{ id: 'sub', name: 'Local notify' } as WorkflowEntity,
		]);
		projectService.getProjectIdsWithScope.mockResolvedValue(['B']);
	});

	const namesOf = async () =>
		(
			await service.check({ user, manifest, projectIds: ['A'], branchManifest: null })
		).missingDependencies
			.map(({ kind, id, name }) => [kind, id, name])
			.sort();

	it.each([
		{ readable: true, credential: 'Local key', workflow: 'Local notify' },
		{ readable: false, credential: 'CRM key', workflow: 'Notify' },
	])(
		'checks the read access to dependencies of a team project, and uses the local name only when readable is $readable',
		async ({ readable, credential, workflow }) => {
			credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(
				new Set(readable ? ['C'] : []),
			);
			workflowFinder.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(readable ? ['sub'] : []),
			);

			expect(await namesOf()).toEqual([
				['credential', 'C', credential],
				['workflow', 'sub', workflow],
			]);
			expect(credentialsFinder.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
				['C'],
				user,
				['credential:read'],
			);
			expect(workflowFinder.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(['sub'], user, [
				'workflow:read',
			]);
			expect(workflowRepository.findByIds).toHaveBeenCalledWith(['sub'], { fields: ['name'] });
		},
	);

	it.each([
		{ projectReadable: true, group: 'other-project', project: { id: 'B', name: 'Beta' } },
		{ projectReadable: false, group: 'outside-access', project: undefined },
	])(
		'names the owner project of a dependency only when the user can read the project: $projectReadable',
		async ({ projectReadable, group, project }) => {
			credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set(['C']));
			workflowFinder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['sub']));
			projectService.getProjectIdsWithScope.mockResolvedValue(projectReadable ? ['B'] : []);

			const { missingDependencies } = await service.check({
				user,
				manifest,
				projectIds: ['A'],
				branchManifest: null,
			});

			expect(missingDependencies.map((entry) => [entry.group, entry.project])).toEqual([
				[group, project],
				[group, project],
			]);
			expect(projectService.getProjectIdsWithScope).toHaveBeenCalledWith(
				user,
				['project:read'],
				['B'],
			);
		},
	);
});
