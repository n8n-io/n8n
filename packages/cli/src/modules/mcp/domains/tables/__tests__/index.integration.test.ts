import { DataTableService } from '@n8n/backend-module-data-table';
import { mockDataTableSizeValidator } from '@n8n/backend-module-data-table/testing';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { tableActions } from '../index';
import { Catalog } from '../../../catalog';
import { type Call, OperationError } from '../../../operation';

import { packagedModules } from '@/modules/modules.manifest';
import { createMember } from '@test-integration/db/users';

const catalog = new Catalog(tableActions());
let call: Call;
let projectId: string;
let service: DataTableService;

beforeAll(async () => {
	await testModules.loadModules(['data-table'], packagedModules);
	await testDb.init();
	mockDataTableSizeValidator();
	service = Container.get(DataTableService);
	const user = await createMember();
	call = {
		user,
		ctx: {},
		scopes: ['dataTableRow:read', 'dataTableRow:create'],
		signal: new AbortController().signal,
	};
	projectId = (await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id)).id;
});

afterAll(async () => {
	await testDb.terminate();
});

const importCsv = async (dataTableId: string, csv: string, caller = call) =>
	await catalog.execute(caller, 'write_operation', {
		name: 'import_data_table_csv',
		input: { dataTableId, csv },
	});

const exportCsv = async (dataTableId: string, options = {}, caller = call) =>
	await catalog.execute(caller, 'read_operation', {
		name: 'export_data_table_csv',
		input: { dataTableId, ...options },
	});

it('appends typed inline CSV to an existing table and preserves quoted text', async () => {
	const { id } = await service.createDataTable(projectId, {
		name: 'Import',
		columns: [
			{ name: 'label', type: 'string' },
			{ name: 'price', type: 'number' },
			{ name: 'sent', type: 'date' },
			{ name: 'paid', type: 'boolean' },
		],
	});
	await expect(
		importCsv(
			id,
			'\uFEFFlabel,price,sent,paid\r\n"a,""b""\nc",-2,2026-01-01T00:00:00Z,true\r\nd,,,false\r\n',
		),
	).resolves.toEqual({ importedRows: 2 });
	const { data } = await service.getManyRowsAndCount(id, projectId, { sortBy: ['id', 'ASC'] });
	expect(data).toMatchObject([
		{ label: 'a,"b"\nc', price: -2, sent: new Date('2026-01-01T00:00:00Z'), paid: true },
		{ label: 'd', price: null, sent: null, paid: false },
	]);
});

it('exports a bounded page of user columns with safe text and a continuation offset', async () => {
	const { id } = await service.createDataTable(projectId, {
		name: 'Export',
		columns: [
			{ name: 'label', type: 'string' },
			{ name: 'change', type: 'number' },
		],
	});
	await service.insertRows(id, projectId, [
		{ label: '  =1+1', change: -1 },
		{ label: 'a,"b"\nc', change: null },
	]);
	await expect(exportCsv(id, { limit: 1 })).resolves.toEqual({
		csv: "label,change\r\n'  =1+1,-1",
		totalRows: 2,
		exportedRows: 1,
		nextOffset: 1,
	});
	await expect(exportCsv(id, { offset: 1 })).resolves.toEqual({
		csv: 'label,change\r\n"a,""b""\nc",',
		totalRows: 2,
		exportedRows: 1,
	});
});

it('requires both the row key scope and access to the project that owns the table', async () => {
	const { id } = await service.createDataTable(projectId, {
		name: 'Restricted',
		columns: [{ name: 'value', type: 'string' }],
	});
	const other = { ...call, user: await createMember() };
	const reader: Call = { ...call, scopes: ['dataTableRow:read'] };
	const writer: Call = { ...call, scopes: ['dataTableRow:create'] };
	for (const caller of [other, writer]) {
		await expect(catalog.execute(caller, 'query_data_table', { dataTableId: id })).rejects.toThrow(
			'not available',
		);
		await expect(exportCsv(id, {}, caller)).rejects.toThrow('not available');
	}
	for (const caller of [other, reader]) {
		await expect(importCsv(id, 'value\nx', caller)).rejects.toThrow('not available');
	}
	await expect(service.getManyRowsAndCount(id, projectId, {})).resolves.toMatchObject({ count: 0 });
});

it('uses all matches for counts and refuses partial group results', async () => {
	const { id } = await service.createDataTable(projectId, {
		name: 'Numbers',
		columns: [{ name: 'x', type: 'number' }],
	});
	await service.insertRows(
		id,
		projectId,
		Array.from({ length: 5001 }, (_, x) => ({ x })),
	);
	await expect(
		catalog.execute(call, 'query_data_table', { dataTableId: id, groupBy: ['x'] }),
	).rejects.toThrow('5,000');
	await expect(
		catalog.execute(call, 'query_data_table', { dataTableId: id }),
	).resolves.toMatchObject({
		matchedRows: 5001,
		groups: [{ metrics: { count: 5001 } }],
	});
});

it('rejects incompatible filter conditions and column types even on an empty table', async () => {
	const { id } = await service.createDataTable(projectId, {
		name: 'Types',
		columns: [{ name: 'label', type: 'string' }],
	});
	const query = async (input: object) =>
		await catalog.execute(call, 'query_data_table', { dataTableId: id, ...input });
	await expect(
		query({ filter: { filters: [{ columnName: 'label', condition: 'isEmpty', value: 'abc' }] } }),
	).rejects.toThrow('filter');
	await expect(query({ metrics: [{ op: 'mean', column: 'label' }] })).rejects.toThrow(
		'number columns',
	);
	await expect(query({ timeBucket: { column: 'id', interval: 'hour' } })).rejects.toThrow(
		'date column',
	);
	await expect(query({ groupBy: ['missing'] })).rejects.toThrow('group columns');
	await expect(query({ metrics: [{ op: 'mean', column: 'id' }] })).resolves.toMatchObject({
		matchedRows: 0,
		groups: [{ metrics: { mean_id: null } }],
	});
});

it('rejects malformed CSV and external references before inserting any rows', async () => {
	const { id } = await service.createDataTable(projectId, {
		name: 'Invalid',
		columns: [{ name: 'x', type: 'number' }],
	});
	for (const csv of [
		'x\n1\ninvalid',
		'x,x\n1,2',
		'x\n1,2',
		'x\n"1',
		'id\n1',
		'https://example.org',
		'x\n' + '1\n'.repeat(501),
	]) {
		await expect(importCsv(id, csv)).rejects.toBeInstanceOf(OperationError);
	}
	await expect(
		catalog.execute(call, 'write_operation', {
			name: 'import_data_table_csv',
			input: { dataTableId: id, csv: 'x\n1', fileId: 'other' },
		}),
	).rejects.toThrow('Invalid input');
	await expect(service.getManyRowsAndCount(id, projectId, {})).resolves.toMatchObject({ count: 0 });
});

it('filters before grouping and computes numeric metrics across non-null values in UTC', async () => {
	const { id } = await service.createDataTable(projectId, {
		name: 'Orders',
		columns: [
			{ name: 'region', type: 'string' },
			{ name: 'sent', type: 'date' },
			{ name: 'price', type: 'number' },
			{ name: 'paid', type: 'boolean' },
		],
	});
	const order = { region: 'East', sent: '2026-01-01T01:00:00+02:00', paid: true };
	await service.insertRows(id, projectId, [
		{ ...order, price: 4 },
		{ ...order, price: 0 },
		{ ...order, price: null },
		{ ...order, price: 100, paid: false },
		{ ...order, price: 100, sent: '2025-12-31T22:59:00Z' },
		{ ...order, price: 10, region: 'West' },
		{ ...order, price: 20, sent: '2026-01-01T01:00:00Z' },
	]);
	await expect(
		catalog.execute(call, 'query_data_table', {
			dataTableId: id,
			filter: {
				filters: [
					{ columnName: 'paid', condition: 'eq', value: true },
					{ columnName: 'sent', condition: 'gte', value: '2025-12-31T23:00:00Z' },
				],
			},
			groupBy: ['region'],
			timeBucket: { column: 'sent', interval: 'day' },
			metrics: [
				{ op: 'count' },
				...['sum', 'mean', 'min', 'max'].map((op) => ({ op, column: 'price' })),
			],
			limit: 1,
		}),
	).resolves.toEqual({
		matchedRows: 5,
		totalGroups: 3,
		truncated: true,
		groups: [
			{
				bucket: '2025-12-31T00:00:00.000Z',
				dimensions: { region: 'East' },
				metrics: { count: 3, sum_price: 4, mean_price: 2, min_price: 0, max_price: 4 },
			},
		],
	});
});
