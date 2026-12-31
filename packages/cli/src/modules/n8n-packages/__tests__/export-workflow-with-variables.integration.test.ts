import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	linkUserToProject,
	shareWorkflowWithUsers,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { jsonParse } from 'n8n-workflow';

import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createOwner } from '@test-integration/db/users';
import { createProjectVariable, createVariable } from '@test-integration/db/variables';

import { N8nPackagesService } from '../n8n-packages.service';
import { readExport } from './utils/tar-support';
import type { UnpackedEntry } from './utils/tar-support';
import { buildWorkflowReferencingVariables } from './utils/test-builders';

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'WorkflowEntity',
		'SharedWorkflow',
		'Variables',
		'ProjectRelation',
		'Project',
	]);
	// The variables cache outlives the truncate above.
	await Container.get(VariablesService).updateCache();
});

function variableFiles(entries: UnpackedEntry[]) {
	return entries.filter((entry) => entry.name.endsWith('/variable.json'));
}

describe('workflow package export — with variables', () => {
	let service: N8nPackagesService;

	beforeAll(() => {
		service = Container.get(N8nPackagesService);
	});

	it('bundles a referenced variable, catalogs it in the manifest and lists it in requirements.variables', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const variable = await createVariable('API_URL', 'https://api.example.com');
		const workflow = await buildWorkflowReferencingVariables({
			name: 'Workflow with vars',
			project,
			variableNames: ['API_URL'],
		});

		const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);

		expect(manifest.variables).toEqual([
			{
				id: variable.id,
				name: 'API_URL',
				target: expect.stringMatching(/^variables\//) as string,
			},
		]);
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			variables: [{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: workflow.id }] }],
		});

		const files = variableFiles(entries);
		expect(files).toHaveLength(1);
		// The catalog target points at the bundled variable's directory.
		expect(files[0].name).toBe(`${manifest.variables![0].target}/variable.json`);
		const parsed = jsonParse<Record<string, unknown>>(files[0].content.toString());
		expect(parsed).toEqual({
			name: 'API_URL',
			type: 'string',
			value: 'https://api.example.com',
		});
		// No id, key, or projectId (global variable) may appear on disk.
		expect(Object.keys(parsed).sort()).toEqual(['name', 'type', 'value']);
	});

	it('bundles global variables referenced from a member personal-project workflow', async () => {
		const member = await createMember();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			member.id,
		);
		const variable = await createVariable('API_URL', 'https://api.example.com');
		const workflow = await buildWorkflowReferencingVariables({
			name: 'Personal workflow with vars',
			project: personalProject,
			variableNames: ['API_URL'],
		});

		const { stream } = await service.exportPackage({ user: member, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);

		expect(manifest.variables).toEqual([
			{
				id: variable.id,
				name: 'API_URL',
				target: expect.stringMatching(/^variables\//) as string,
			},
		]);
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			variables: [{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: workflow.id }] }],
		});
		expect(variableFiles(entries)).toHaveLength(1);
	});

	it('does not fall back to global when a project variable the user cannot list shadows it', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		// The member may export the project's workflows, but not list its variables.
		const member = await createMember();
		const role = await createCustomRoleWithScopeSlugs(['workflow:read', 'workflow:export'], {
			roleType: 'project',
		});
		await linkUserToProject(member, project, role.slug);
		await createVariable('API_URL', 'https://global.example.com');
		// At runtime the project variable shadows the global one.
		await createProjectVariable('API_URL', 'https://shadow.example.com', project);
		const workflow = await buildWorkflowReferencingVariables({
			name: 'Workflow with shadowed var',
			project,
			variableNames: ['API_URL'],
		});

		const { stream } = await service.exportPackage({ user: member, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);

		expect(manifest).not.toHaveProperty('variables');
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			variables: [{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: workflow.id }] }],
		});
		expect(variableFiles(entries)).toEqual([]);
		expect(JSON.stringify(manifest)).not.toContain('example.com');
	});

	it('prefers the project-scoped variable over a global one with the same name', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		await createVariable('API_URL', 'https://global.example.com');
		const projectVariable = await createProjectVariable(
			'API_URL',
			'https://project.example.com',
			project,
		);
		const workflow = await buildWorkflowReferencingVariables({
			name: 'Workflow with vars',
			project,
			variableNames: ['API_URL'],
		});

		const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);

		// The catalog carries the project-scoped variable's id, not the global one's.
		expect(manifest.variables).toEqual([
			{
				id: projectVariable.id,
				name: 'API_URL',
				target: expect.stringMatching(/^variables\//) as string,
			},
		]);
		expect(manifest.requirements!.variables).toEqual([
			{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: workflow.id }] },
		]);

		const files = variableFiles(entries);
		expect(files).toHaveLength(1);
		expect(jsonParse<Record<string, unknown>>(files[0].content.toString())).toEqual({
			name: 'API_URL',
			type: 'string',
			value: 'https://project.example.com',
		});
	});

	it('bundles a variable used by two workflows once, lists an unknown one and counts it in telemetry', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		await createVariable('SHARED_VAR', 'shared-value');
		const wfA = await buildWorkflowReferencingVariables({
			name: 'Workflow A',
			project,
			variableNames: ['SHARED_VAR'],
		});
		const wfB = await buildWorkflowReferencingVariables({
			name: 'Workflow B',
			project,
			variableNames: ['SHARED_VAR', 'ORPHAN_VAR'],
		});

		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [wfA.id, wfB.id],
		});
		const { manifest, entries } = await readExport(stream);

		expect(manifest.variables).toHaveLength(1);
		const requirements = manifest.requirements!.variables!;
		expect(requirements).toHaveLength(2);
		expect(requirements.find(({ name }) => name === 'SHARED_VAR')?.usedBy).toEqual(
			expect.arrayContaining([
				{ kind: 'workflow', id: wfA.id },
				{ kind: 'workflow', id: wfB.id },
			]),
		);
		expect(requirements.find(({ name }) => name === 'ORPHAN_VAR')?.usedBy).toEqual([
			{ kind: 'workflow', id: wfB.id },
		]);
		expect(emit).toHaveBeenCalledWith(
			'n8n-package-exported',
			expect.objectContaining({ counts: expect.objectContaining({ workflows: 2, variables: 1 }) }),
		);
		expect(variableFiles(entries)).toHaveLength(1);
	});

	it('exports a legacy-format key referenced via bracket notation', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const variable = await createVariable('legacy-key', 'legacy-value');
		const workflow = await buildWorkflowReferencingVariables({
			name: 'Workflow with legacy var',
			project,
			variableNames: ['legacy-key'],
		});

		const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);

		expect(manifest.variables).toEqual([
			{
				id: variable.id,
				name: 'legacy-key',
				target: expect.stringMatching(/^variables\//) as string,
			},
		]);
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			variables: [{ name: 'legacy-key', usedBy: [{ kind: 'workflow', id: workflow.id }] }],
		});
		expect(variableFiles(entries)).toHaveLength(1);
	});

	it('does not fall back to an accessible global when the project scope is hidden', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Owner Project', owner);
		await createProjectVariable('API_URL', 'https://project.example.com', project);
		// Visible to the sharee, but it may be shadowed by the hidden project
		// variable above — so no value may be exported at all.
		await createVariable('API_URL', 'https://global.example.com');
		const workflow = await buildWorkflowReferencingVariables({
			name: 'Shared workflow with shadowed var',
			project,
			variableNames: ['API_URL'],
		});

		const sharee = await createMember();
		await shareWorkflowWithUsers(workflow, [sharee]);

		const { stream } = await service.exportPackage({ user: sharee, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);

		expect(manifest).not.toHaveProperty('variables');
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			variables: [{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: workflow.id }] }],
		});
		expect(variableFiles(entries)).toEqual([]);
		expect(JSON.stringify(manifest)).not.toContain('example.com');
	});

	it('blocks the export when workflows in different projects resolve the same name to different values', async () => {
		const owner = await createOwner();
		const projectA = await createTeamProject('Project A', owner);
		const projectB = await createTeamProject('Project B', owner);
		await createProjectVariable('API_URL', 'https://a.example.com', projectA);
		await createProjectVariable('API_URL', 'https://b.example.com', projectB);
		const wfA = await buildWorkflowReferencingVariables({
			name: 'Workflow A',
			project: projectA,
			variableNames: ['API_URL'],
		});
		const wfB = await buildWorkflowReferencingVariables({
			name: 'Workflow B',
			project: projectB,
			variableNames: ['API_URL'],
		});

		await expect(
			service.exportPackage({ user: owner, workflowIds: [wfA.id, wfB.id] }),
		).rejects.toThrow(/would collide in the package/);
	});

	it('bundles the resolved variable when another referencing workflow cannot resolve the name', async () => {
		const owner = await createOwner();
		const projectA = await createTeamProject('Project A', owner);
		const projectB = await createTeamProject('Project B', owner);
		const variable = await createProjectVariable('PROJECT_ONLY', 'a-value', projectA);
		const wfA = await buildWorkflowReferencingVariables({
			name: 'Workflow A',
			project: projectA,
			variableNames: ['PROJECT_ONLY'],
		});
		const wfB = await buildWorkflowReferencingVariables({
			name: 'Workflow B',
			project: projectB,
			variableNames: ['PROJECT_ONLY'],
		});

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [wfA.id, wfB.id],
		});
		const { manifest, entries } = await readExport(stream);

		// Both workflows share one requirement…
		expect(manifest.requirements!.variables).toHaveLength(1);
		// …and the variable workflow A resolved still travels, value included, for import.
		expect(manifest.variables).toEqual([
			{
				id: variable.id,
				name: 'PROJECT_ONLY',
				target: expect.stringMatching(/^variables\//) as string,
			},
		]);
		const files = variableFiles(entries);
		expect(files).toHaveLength(1);
		expect(jsonParse<Record<string, unknown>>(files[0].content.toString())).toEqual({
			name: 'PROJECT_ONLY',
			type: 'string',
			value: 'a-value',
		});
	});

	describe('variable value read permission (canExportVariableValues)', () => {
		it('rejects a valued export when variables are referenced but the caller may not read values', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			await createVariable('API_URL', 'https://api.example.com');
			const workflow = await buildWorkflowReferencingVariables({
				name: 'Workflow with vars',
				project,
				variableNames: ['API_URL'],
			});

			await expect(
				service.exportPackage({
					user: owner,
					workflowIds: [workflow.id],
					canExportVariableValues: false,
				}),
			).rejects.toThrow(/variable:list/);
		});

		it('exports a workflow that references no variables even when the caller may not read values', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await buildWorkflowReferencingVariables({
				name: 'Workflow without vars',
				project,
				variableNames: [],
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflow.id],
				canExportVariableValues: false,
			});
			const { manifest } = await readExport(stream);

			expect(manifest).not.toHaveProperty('variables');
			expect(manifest.requirements).toEqual({ nodeTypes: expect.any(Array) });
		});

		it('allows a value-less export of referenced variables when values are excluded', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const variable = await createVariable('API_URL', 'https://api.example.com');
			const workflow = await buildWorkflowReferencingVariables({
				name: 'Workflow with vars',
				project,
				variableNames: ['API_URL'],
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflow.id],
				includeVariableValues: false,
				canExportVariableValues: false,
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.variables).toEqual([
				{
					id: variable.id,
					name: 'API_URL',
					target: expect.stringMatching(/^variables\//) as string,
				},
			]);
			expect(manifest.requirements).toEqual({
				nodeTypes: expect.any(Array),
				variables: [{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: workflow.id }] }],
			});
			// Stubs still travel (name/type only) — the scope gate is value-only.
			const files = variableFiles(entries);
			expect(files).toHaveLength(1);
			const parsed = jsonParse<Record<string, unknown>>(files[0].content.toString());
			expect(parsed).toEqual({ name: 'API_URL', type: 'string' });
		});
	});
});
