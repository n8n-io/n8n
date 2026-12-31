import { packagedModules } from '@/modules/modules.manifest';
import { EventService } from '@n8n/backend-services';
import type { Project, User } from '@n8n/db';
import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	shareWorkflowWithUsers,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { jsonParse } from 'n8n-workflow';

import { mockDataTableSizeValidator } from '@n8n/backend-module-data-table/testing';
import { DataTableService } from '@n8n/backend-module-data-table';
import { createFolder } from '@test-integration/db/folders';
import { createMember, createOwner } from '@test-integration/db/users';

import { N8nPackagesService } from '../n8n-packages.service';
import { readExport } from './utils/tar-support';
import {
	buildWorkflowCallingSubWorkflow,
	buildWorkflowReferencingDataTables,
} from './utils/test-builders';

let service: N8nPackagesService;
let dataTableService: DataTableService;

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages', 'data-table'], packagedModules);
	await testDb.init();
	mockDataTableSizeValidator();
	service = Container.get(N8nPackagesService);
	dataTableService = Container.get(DataTableService);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('workflow package export — with data tables', () => {
	// Most cases share one owner and one team project the owner administers;
	// access-control cases that need a different actor/relation build their own.
	let owner: User;
	let project: Project;

	beforeEach(async () => {
		await testDb.truncate([
			'WorkflowEntity',
			'SharedWorkflow',
			'DataTable',
			'DataTableColumn',
			'ProjectRelation',
			'Project',
		]);

		owner = await createOwner();
		project = await createTeamProject('Project A', owner);
	});

	it('exports the table schema without rows for both selected and included workflows', async () => {
		const dataTable = await dataTableService.createDataTable(project.id, {
			name: 'Customers',
			columns: [
				{ name: 'email', type: 'string' },
				{ name: 'orders', type: 'number' },
				{ name: 'active', type: 'boolean' },
				{ name: 'joined', type: 'date' },
			],
		});
		await dataTableService.insertRows(dataTable.id, project.id, [
			{ email: 'secret-user@example.com' },
		]);
		const workflow = await buildWorkflowReferencingDataTables({
			name: 'Workflow with table',
			project,
			references: [{ dataTableId: dataTable.id }],
		});

		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
		const { manifest, entries } = await readExport(stream);

		expect(manifest.requirements).toEqual({
			nodeTypes: expect.any(Array),
			dataTables: [
				{
					id: dataTable.id,
					name: 'Customers',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			],
		});

		// The manifest also points at the schema file, so import can create the table.
		expect(manifest.dataTables).toEqual([
			{ id: dataTable.id, name: 'Customers', target: `data-tables/customers-${dataTable.id}` },
		]);

		const dataTableFile = entries.find(
			(e) => e.name === `data-tables/customers-${dataTable.id}/data-table.json`,
		);

		const parsed = jsonParse<Record<string, unknown>>(dataTableFile!.content.toString());
		const columnIds = Object.fromEntries(dataTable.columns.map(({ id, name }) => [name, id]));
		expect(parsed).toEqual({
			id: dataTable.id,
			name: 'Customers',
			columns: [
				{ id: columnIds.email, name: 'email', type: 'string', index: 0 },
				{ id: columnIds.orders, name: 'orders', type: 'number', index: 1 },
				{ id: columnIds.active, name: 'active', type: 'boolean', index: 2 },
				{ id: columnIds.joined, name: 'joined', type: 'date', index: 3 },
			],
		});
		for (const entry of entries)
			expect(entry.content.toString()).not.toContain('secret-user@example.com');
		expect(emit).toHaveBeenCalledWith(
			'n8n-package-exported',
			expect.objectContaining({ counts: expect.objectContaining({ dataTables: 1 }) }),
		);

		const parent = await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project,
			subWorkflowId: workflow.id,
		});
		const included = await service.exportPackage({
			user: owner,
			workflowIds: [parent.id],
			dependencyPolicy: 'include-in-package',
		});
		const nested = await readExport(included.stream);
		expect(nested.manifest.requirements?.dataTables).toEqual(manifest.requirements?.dataTables);
		expect(nested.manifest.dataTables).toEqual(manifest.dataTables);
	});

	describe('reference resolution', () => {
		it('dedupes a table referenced by two workflows in a single export', async () => {
			const dataTable = await dataTableService.createDataTable(project.id, {
				name: 'Shared table',
				columns: [{ name: 'email', type: 'string' }],
			});
			const wfA = await buildWorkflowReferencingDataTables({
				name: 'Workflow A',
				project,
				references: [{ dataTableId: dataTable.id }],
			});
			const wfB = await buildWorkflowReferencingDataTables({
				name: 'Workflow B',
				project,
				references: [{ dataTableId: dataTable.id }],
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [wfA.id, wfB.id],
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.requirements?.dataTables).toHaveLength(1);
			expect(manifest.requirements!.dataTables![0].usedBy).toHaveLength(2);
			expect(manifest.requirements!.dataTables![0].usedBy).toEqual(
				expect.arrayContaining([
					{ kind: 'workflow', id: wfA.id },
					{ kind: 'workflow', id: wfB.id },
				]),
			);
			expect(entries.filter((e) => e.name.endsWith('/data-table.json'))).toHaveLength(1);
		});

		it('bundles both tables when one workflow references two via different modes', async () => {
			const tableById = await dataTableService.createDataTable(project.id, {
				name: 'ById',
				columns: [{ name: 'email', type: 'string' }],
			});
			const tableByList = await dataTableService.createDataTable(project.id, {
				name: 'ByList',
				columns: [{ name: 'email', type: 'string' }],
			});
			const workflow = await buildWorkflowReferencingDataTables({
				name: 'Workflow with two tables',
				project,
				references: [
					{ dataTableId: tableById.id, mode: 'id' },
					{ dataTableId: tableByList.id, mode: 'list' },
				],
			});

			const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
			const { manifest, entries } = await readExport(stream);

			expect(manifest.requirements?.dataTables?.map((d) => d.id).sort()).toEqual(
				[tableById.id, tableByList.id].sort(),
			);
			expect(entries.filter((e) => e.name.endsWith('/data-table.json'))).toHaveLength(2);
		});
	});

	describe('package layout & namespacing', () => {
		it('gives same-named tables from two different projects their own targets, instead of failing', async () => {
			const projectB = await createTeamProject('Project B', owner);
			const tableA = await dataTableService.createDataTable(project.id, {
				name: 'Customers',
				columns: [{ name: 'email', type: 'string' }],
			});
			const tableB = await dataTableService.createDataTable(projectB.id, {
				name: 'Customers',
				columns: [{ name: 'email', type: 'string' }],
			});
			const wfA = await buildWorkflowReferencingDataTables({
				name: 'Workflow A',
				project,
				references: [{ dataTableId: tableA.id }],
			});
			const wfB = await buildWorkflowReferencingDataTables({
				name: 'Workflow B',
				project: projectB,
				references: [{ dataTableId: tableB.id }],
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [wfA.id, wfB.id],
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.requirements?.dataTables).toHaveLength(2);
			const dataTableFiles = entries.filter((e) => e.name.endsWith('/data-table.json'));
			expect(dataTableFiles.map((e) => e.name).sort()).toEqual(
				[
					`data-tables/customers-${tableA.id}/data-table.json`,
					`data-tables/customers-${tableB.id}/data-table.json`,
				].sort(),
			);
		});

		it('keeps the table at the top-level data-tables path (not under the folder) when exporting a folder', async () => {
			const folder = await createFolder(project, { name: 'to_production' });
			const dataTable = await dataTableService.createDataTable(project.id, {
				name: 'Customers',
				columns: [{ name: 'email', type: 'string' }],
			});
			const workflow = await buildWorkflowReferencingDataTables({
				name: 'Customer sync',
				project,
				references: [{ dataTableId: dataTable.id }],
				parentFolder: folder,
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [],
				folderIds: [folder.id],
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.requirements?.dataTables).toEqual([
				{
					id: dataTable.id,
					name: 'Customers',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			]);
			// Folder packages keep data tables top-level, unlike project packages.
			const dataTableFile = entries.find((e) => e.name.endsWith('/data-table.json'));
			expect(dataTableFile!.name).toBe(`data-tables/customers-${dataTable.id}/data-table.json`);
		});
	});

	describe('access control', () => {
		it('bundles a table when the caller has access only through the global scope', async () => {
			// The team project is created without linking the owner, so the owner
			// holds no project relation to it — access can only come from the
			// instance-wide global scope path, not the project-role path.
			const admin = await createMember();
			const foreignProject = await createTeamProject('Foreign', admin);
			const dataTable = await dataTableService.createDataTable(foreignProject.id, {
				name: 'Customers',
				columns: [{ name: 'email', type: 'string' }],
			});
			const workflow = await buildWorkflowReferencingDataTables({
				name: 'Workflow with foreign table',
				project: foreignProject,
				references: [{ dataTableId: dataTable.id }],
			});

			const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
			const { manifest } = await readExport(stream);

			expect(manifest.requirements?.dataTables).toEqual([
				{
					id: dataTable.id,
					name: 'Customers',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			]);
		});

		it('allows export with a project-viewer role, without needing dataTable:readRow directly', async () => {
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');

			const dataTable = await dataTableService.createDataTable(project.id, {
				name: 'Customers',
				columns: [{ name: 'email', type: 'string' }],
			});
			const workflow = await buildWorkflowReferencingDataTables({
				name: 'Workflow with table',
				project,
				references: [{ dataTableId: dataTable.id }],
			});

			const { stream } = await service.exportPackage({ user: viewer, workflowIds: [workflow.id] });
			const { manifest } = await readExport(stream);

			expect(manifest.requirements?.dataTables).toEqual([
				{
					id: dataTable.id,
					name: 'Customers',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			]);
		});

		it("allows export of a table living in the caller's personal project", async () => {
			const member = await createMember();
			const personalProject = await getPersonalProject(member);
			const dataTable = await dataTableService.createDataTable(personalProject.id, {
				name: 'Customers',
				columns: [{ name: 'email', type: 'string' }],
			});
			const workflow = await buildWorkflowReferencingDataTables({
				name: 'Personal workflow',
				project: personalProject,
				references: [{ dataTableId: dataTable.id }],
			});

			const { stream } = await service.exportPackage({ user: member, workflowIds: [workflow.id] });
			const { manifest } = await readExport(stream);

			expect(manifest.requirements?.dataTables).toEqual([
				{
					id: dataTable.id,
					name: 'Customers',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			]);
		});

		it('blocks the export when at least one of several referenced tables is inaccessible', async () => {
			// A member who administers only their own project references one table
			// there (accessible) and one in a project they cannot see (inaccessible).
			const member = await createMember();
			const memberProject = await createTeamProject('Member project', member);
			const accessibleTable = await dataTableService.createDataTable(memberProject.id, {
				name: 'Accessible',
				columns: [{ name: 'email', type: 'string' }],
			});
			const forbiddenTable = await dataTableService.createDataTable(project.id, {
				name: 'Forbidden',
				columns: [{ name: 'email', type: 'string' }],
			});

			const accessibleWf = await buildWorkflowReferencingDataTables({
				name: 'Accessible workflow',
				project: memberProject,
				references: [{ dataTableId: accessibleTable.id }],
			});
			const forbiddenWf = await buildWorkflowReferencingDataTables({
				name: 'Forbidden workflow',
				project,
				references: [{ dataTableId: forbiddenTable.id }],
			});
			// Both workflows are reachable by the member (own project + direct share),
			// but the second table's project is not — the whole export must abort.
			await shareWorkflowWithUsers(forbiddenWf, [member]);

			await expect(
				service.exportPackage({
					user: member,
					workflowIds: [accessibleWf.id, forbiddenWf.id],
				}),
			).rejects.toThrow(/data table\(s\) not found or not accessible/i);
		});
	});
});
