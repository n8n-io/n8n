import type { ModuleRegistry } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { jsonParse } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { type DataTable, type DataTableService } from '@n8n/backend-module-data-table';

import { CapturingWriter } from '../../../io/__tests__/utils/capturing-writer';
import { DataTableExporter } from '../data-table.exporter';
import { DataTableSerializer } from '../data-table.serializer';
import type { WorkflowDataTableRequirement } from '../data-table.types';

const user = mock<User>({ id: 'user-1' });

function makeDataTable(overrides: Partial<DataTable> = {}): DataTable {
	return {
		id: 'dt1',
		name: 'Customers',
		projectId: 'proj-1',
		columns: [{ id: 'col1', name: 'email', type: 'string', index: 0 }],
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	} as unknown as DataTable;
}

function makeRequirement(
	overrides: Partial<WorkflowDataTableRequirement> = {},
): WorkflowDataTableRequirement {
	return {
		workflowId: 'wf-1',
		dataTableId: 'dt1',
		...overrides,
	};
}

function makeExporter() {
	const dataTableService = mock<DataTableService>();
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(true);
	const exporter = new DataTableExporter(
		dataTableService,
		new DataTableSerializer(),
		moduleRegistry,
	);
	return { exporter, dataTableService, moduleRegistry };
}

describe('DataTableExporter', () => {
	it('keeps Agent and workflow consumers separate when their IDs match', async () => {
		const { exporter, dataTableService } = makeExporter();
		dataTableService.findDataTablesByIdsForUser.mockResolvedValue([makeDataTable()]);
		const agent = { agentId: 'wf-1', projectId: 'proj-1', dataTableId: 'dt1' };
		const result = await exporter.export({
			user,
			writer: new CapturingWriter(),
			requirements: [agent, makeRequirement(), agent],
		});
		expect(result.entries).toHaveLength(1);
		expect(result.requirements).toEqual([
			{
				id: 'dt1',
				name: 'Customers',
				usedBy: [
					{ kind: 'agent', id: 'wf-1' },
					{ kind: 'workflow', id: 'wf-1' },
				],
			},
		]);
	});

	describe('empty input', () => {
		it('returns empty result and writes nothing when given no requirements', async () => {
			const { exporter, dataTableService } = makeExporter();
			const writer = new CapturingWriter();

			const result = await exporter.export({ user, requirements: [], writer });

			expect(result).toEqual({ entries: [], requirements: [] });
			expect(writer.files).toEqual([]);
			expect(writer.directories).toEqual([]);
			expect(dataTableService.findDataTablesByIdsForUser).not.toHaveBeenCalled();
		});
	});

	describe('module guard', () => {
		it('throws when tables are required but the data-table module is disabled', async () => {
			const { exporter, dataTableService, moduleRegistry } = makeExporter();
			moduleRegistry.isActive.mockReturnValue(false);
			const writer = new CapturingWriter();

			await expect(
				exporter.export({ user, requirements: [makeRequirement()], writer }),
			).rejects.toThrowError(/data-table module is disabled/);

			expect(dataTableService.findDataTablesByIdsForUser).not.toHaveBeenCalled();
			expect(writer.files).toEqual([]);
		});
	});

	describe('happy path', () => {
		it('writes one accessible table to its slugged folder and emits matching entry + requirement', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([makeDataTable()]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
			});

			expect(dataTableService.findDataTablesByIdsForUser).toHaveBeenCalledWith(['dt1'], user, [
				'dataTable:read',
			]);

			expect(result.entries).toEqual([
				{ id: 'dt1', name: 'Customers', target: 'data-tables/customers-dt1' },
			]);
			expect(result.requirements).toEqual([
				{
					id: 'dt1',
					name: 'Customers',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
			]);

			expect(writer.directories).toEqual(['data-tables/customers-dt1']);
			expect(writer.files).toHaveLength(1);
			expect(writer.files[0].path).toBe('data-tables/customers-dt1/data-table.json');

			const parsed = jsonParse<Record<string, unknown>>(writer.files[0].content);
			expect(parsed).toEqual({
				id: 'dt1',
				name: 'Customers',
				columns: [{ id: 'col1', name: 'email', type: 'string', index: 0 }],
			});
		});

		it('dedupes by table id and aggregates workflow consumers when requirements come from multiple workflows', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([makeDataTable()]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [
					makeRequirement({ workflowId: 'wf-a' }),
					makeRequirement({ workflowId: 'wf-b' }),
					makeRequirement({ workflowId: 'wf-a' }),
				],
				writer,
			});

			expect(dataTableService.findDataTablesByIdsForUser).toHaveBeenCalledWith(['dt1'], user, [
				'dataTable:read',
			]);
			expect(result.entries).toEqual([
				{ id: 'dt1', name: 'Customers', target: 'data-tables/customers-dt1' },
			]);
			expect(result.requirements).toEqual([
				{
					id: 'dt1',
					name: 'Customers',
					usedBy: [
						{ kind: 'workflow', id: 'wf-a' },
						{ kind: 'workflow', id: 'wf-b' },
					],
				},
			]);
			expect(writer.files).toHaveLength(1);
		});

		it('disambiguates targets when two tables share a name', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([
				makeDataTable({ id: 'dta', name: 'Same Name' }),
				makeDataTable({ id: 'dtb', name: 'Same Name' }),
			]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [
					makeRequirement({ dataTableId: 'dta' }),
					makeRequirement({ dataTableId: 'dtb' }),
				],
				writer,
			});

			const targets = result.entries.map((e) => e.target);
			expect(targets).toEqual(['data-tables/same-name-dta', 'data-tables/same-name-dtb']);

			const writtenPaths = writer.files.map((f) => f.path);
			expect(writtenPaths).toContain('data-tables/same-name-dta/data-table.json');
			expect(writtenPaths).toContain('data-tables/same-name-dtb/data-table.json');
		});

		it('namespaces a table under its owner project when that project is part of the export', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([
				makeDataTable({ id: 'dt1', projectId: 'proj-sales' }),
			]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
				projectTargetsById: new Map([['proj-sales', 'projects/sales']]),
			});

			expect(result.entries).toEqual([
				{ id: 'dt1', name: 'Customers', target: 'projects/sales/data-tables/customers-dt1' },
			]);
			expect(writer.files.map((f) => f.path)).toContain(
				'projects/sales/data-tables/customers-dt1/data-table.json',
			);
		});

		it('keeps a table top-level when its owner project is not part of the export', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([
				makeDataTable({ id: 'dt1', projectId: 'proj-other' }),
			]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [makeRequirement()],
				writer,
				projectTargetsById: new Map([['proj-sales', 'projects/sales']]),
			});

			expect(result.entries).toEqual([
				{ id: 'dt1', name: 'Customers', target: 'data-tables/customers-dt1' },
			]);
		});

		it('disambiguates same-named tables owned by different exported projects independently of the top-level dir', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([
				makeDataTable({ id: 'dta', name: 'Users', projectId: 'proj-a' }),
				makeDataTable({ id: 'dtb', name: 'Users', projectId: 'proj-b' }),
			]);
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				requirements: [
					makeRequirement({ dataTableId: 'dta' }),
					makeRequirement({ dataTableId: 'dtb' }),
				],
				writer,
				projectTargetsById: new Map([
					['proj-a', 'projects/team-a'],
					['proj-b', 'projects/team-b'],
				]),
			});

			const targets = result.entries.map((e) => e.target).sort();
			expect(targets).toEqual([
				'projects/team-a/data-tables/users-dta',
				'projects/team-b/data-tables/users-dtb',
			]);
		});
	});

	describe('blocked export', () => {
		it('throws and writes nothing when a referenced table is missing or inaccessible', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([]);
			const writer = new CapturingWriter();

			await expect(
				exporter.export({
					user,
					requirements: [makeRequirement({ dataTableId: 'dt-missing-or-denied' })],
					writer,
				}),
			).rejects.toThrow('1 data table(s) not found or not accessible. Export aborted.');

			expect(writer.files).toEqual([]);
			expect(writer.directories).toEqual([]);
		});

		it('throws when only some of several referenced tables are accessible', async () => {
			const { exporter, dataTableService } = makeExporter();
			dataTableService.findDataTablesByIdsForUser.mockResolvedValue([makeDataTable({ id: 'dt1' })]);
			const writer = new CapturingWriter();

			await expect(
				exporter.export({
					user,
					requirements: [
						makeRequirement({ dataTableId: 'dt1' }),
						makeRequirement({ dataTableId: 'dt2' }),
					],
					writer,
				}),
			).rejects.toThrow('1 data table(s) not found or not accessible. Export aborted.');

			expect(writer.files).toEqual([]);
		});
	});

	it('keeps the reference to a missing table without a file when the caller asks for it', async () => {
		const { exporter, dataTableService } = makeExporter();
		dataTableService.findDataTablesByIdsForUser.mockResolvedValue([makeDataTable({ id: 'dt1' })]);
		const writer = new CapturingWriter();

		const result = await exporter.export({
			user,
			requirements: [
				makeRequirement({ workflowId: 'wf-1', dataTableId: 'dt-missing' }),
				makeRequirement({ workflowId: 'wf-2', dataTableId: 'dt1' }),
			],
			writer,
			keepMissingDataTableReferences: true,
		});

		expect(result.entries).toEqual([
			{ id: 'dt1', name: 'Customers', target: 'data-tables/customers-dt1' },
		]);
		expect(result.requirements).toEqual([
			{ id: 'dt1', name: 'Customers', usedBy: [{ kind: 'workflow', id: 'wf-2' }] },
			{ id: 'dt-missing', name: 'dt-missing', usedBy: [{ kind: 'workflow', id: 'wf-1' }] },
		]);
		expect(writer.files.map(({ path }) => path)).toEqual([
			'data-tables/customers-dt1/data-table.json',
		]);
	});
});
