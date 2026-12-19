#!/usr/bin/env node
/**
 * Run the workflow and data table lifecycle on a disposable instance.
 * Use MCP for changes and the editor REST API to check what n8n saved.
 *
 *   node .agents/skills/context-mcp-qa/scripts/lifecycle.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import {
	connectClient,
	createReport,
	mintOAuthToken,
	REPO_ROOT,
	schemaErrors,
	startInstance,
	suspiciousLogLines,
} from './harness.mjs';

// The editor API sends execution data as a serialized graph.
const { parse } = createRequire(join(REPO_ROOT, 'packages/cli/package.json'))('flatted');
const report = createReport();
const instance = await startInstance();

async function scenario(label, run) {
	try {
		await run();
		report.check(label, true);
	} catch (error) {
		report.check(label, false, error.stack);
	}
}

async function catalog(client) {
	const { tools } = await client.listTools();
	const schemas = new Map(tools.map((tool) => [tool.name, tool.inputSchema]));

	async function call(name, args = {}, expectedError) {
		const schema = schemas.get(name);
		assert.ok(schema, `Missing tool: ${name}`);
		assert.deepEqual(schemaErrors(schema, args), [], `${name} input`);
		const result = await client.callTool({ name, arguments: args });
		const label = args.name ?? name;
		if (expectedError) {
			assert.equal(result.isError, true, `${label} should fail`);
			assert.match(result.content[0].text, expectedError);
			return;
		}
		if (result.isError) throw new Error(`${label}: ${result.content[0].text}`);
		assert.ok(result.structuredContent, `${label} returned no structured content`);
		return result.structuredContent;
	}

	// Discover the nested schema and check the risk before each indirect call.
	async function operation(risk, name, input) {
		const spec = await call('discover_operations', { name });
		assert.equal(spec.name, name);
		assert.equal(spec.risk, risk, name);
		assert.equal(spec.tool, `${risk}_operation`, name);
		assert.deepEqual(schemaErrors(spec.inputSchema, input), [], `${name} input`);
		return await call(spec.tool, { name, input });
	}

	// A client can still send a tool name that it learned before its grant changed.
	async function denied(name, args) {
		assert.equal(schemas.has(name), false, `${name} should be hidden`);
		const result = await client.callTool({ name, arguments: args });
		assert.equal(result.isError, true, `${name} should be denied`);
		assert.match(result.content[0].text, /operation not available/i);
	}

	return { call, operation, denied, tools };
}

// A manual trigger accepts a test item. The schedule makes the workflow publishable.
function workflowCode(quantity) {
	return `
const start = trigger({
	type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start', parameters: {} }
});
const daily = trigger({
	type: 'n8n-nodes-base.scheduleTrigger', version: 1.3,
	config: { name: 'Daily', parameters: { rule: { interval: [{ field: 'days', triggerAtHour: 8 }] } } }
});
const total = node({
	type: 'n8n-nodes-base.set', version: 3.4,
	config: { name: 'Total', parameters: { mode: 'manual', assignments: { assignments: [
		{ id: 'total', name: 'total', type: 'number', value: expr('{{ $json.price * ${quantity} }}') }
	] } } }
});
export default workflow('order', 'Order total', { settings: { saveManualExecutions: true } })
	.add(start).to(total).add(daily).to(total);`;
}

async function execute(call, { workflowId, versionId }) {
	const run = await call('execute_workflow', {
		workflowId,
		mode: 'manual',
		triggerNode: 'Start',
		inputs: { price: 6 },
		waitMs: 30000,
	});
	assert.equal(run.status, 'success', JSON.stringify(run));
	assert.equal(run.lastNodeExecuted, 'Total');
	assert.deepEqual(run.output, [{ total: 42 }]);

	const { executionId } = run;
	const list = await call('get_executions', { query: { workflowId, status: 'success' } });
	assert.ok(list.data.some((row) => row.id === executionId && row.workflowId === workflowId));
	const execution = await call('get_execution', {
		params: { executionId },
		query: { includeData: 'true' },
	});
	const saved = await instance.rest(`/rest/executions/${executionId}`);
	for (const row of [execution, saved.data]) {
		assert.equal(row.id, executionId);
		assert.equal(row.workflowId, workflowId);
		assert.equal(row.workflowVersionId, versionId);
		assert.equal(row.mode, 'manual');
		assert.equal(row.status, 'success');
	}
	for (const data of [execution.data, parse(saved.data.data)]) {
		const items = data.resultData.runData.Total[0].data.main[0];
		assert.deepEqual(
			items.map((item) => item.json),
			[{ total: 42 }],
		);
	}
}

async function workflows({ call, operation }) {
	const { reference, example } = await call('get_workflow_sdk_reference');
	assert.match(reference, /export default workflow/);
	assert.equal((await call('validate_workflow', { code: example })).valid, true);
	const { nodes } = await call('search_nodes', { query: 'manual trigger' });
	assert.ok(nodes.some((node) => node.nodeId === 'n8n-nodes-base.manualTrigger' && node.isTrigger));
	const code = workflowCode(2);
	const validation = await call('validate_workflow', { code });
	assert.equal(validation.valid, true, JSON.stringify(validation.errors));
	assert.equal(validation.nodeCount, 3);
	const search = async () => await call('get_workflows', { query: { name: 'Order total' } });
	assert.deepEqual((await search()).data, []);

	const created = await call('create_workflow_from_code', { code });
	const { workflowId } = created;
	const params = { workflowId };
	const path = `/rest/workflows/${workflowId}`;
	const saved = async () => (await instance.rest(path)).data;
	assert.deepEqual(
		(await search()).data.map((row) => row.id),
		[workflowId],
	);
	const draft = await call('get_workflow', { params });
	assert.equal(draft.versionId, created.versionId);
	assert.equal((await saved()).versionId, created.versionId);
	const version = {
		workflowId,
		expectedVersionId: draft.versionId,
		expectedUpdatedAt: draft.updatedAt,
	};
	const update = await call('update_workflow_from_code', { ...version, code: workflowCode(7) });
	assert.notEqual(update.versionId, draft.versionId);
	await call('update_workflow_from_code', { ...version, code }, /workflow changed/i);
	for (const row of [await call('get_workflow', { params }), await saved()]) {
		assert.equal(row.versionId, update.versionId);
		assert.equal(row.active, false);
		const total = row.nodes.find((node) => node.name === 'Total');
		assert.equal(total.parameters.assignments.assignments[0].value, '={{ $json.price * 7 }}');
	}

	await scenario('Manual execution and saved result', async () => await execute(call, update));
	const published = await call('publish_workflow', {
		params,
		body: { versionId: update.versionId },
	});
	assert.equal(published.activeVersionId, update.versionId);
	assert.equal((await saved()).activeVersionId, update.versionId);
	await scenario('JSON edits keep the published version and reject stale revisions', async () => {
		const current = await call('get_workflow', { params });
		const { name, nodes, connections, settings, versionId, updatedAt } = current;
		const edit = {
			params,
			body: { name: `${name} draft`, nodes, connections, settings },
			expectedVersionId: versionId,
			expectedUpdatedAt: updatedAt,
		};
		const result = await call('update_workflow', edit);
		const row = await saved();
		assert.equal(row.name, `${name} draft`);
		assert.equal(row.versionId, result.versionId);
		assert.equal(row.activeVersionId, update.versionId);
		await call('update_workflow', edit, /workflow changed/i);
	});
	await operation('destructive', 'archive_workflow', { params });
	const archived = await saved();
	assert.equal(archived.isArchived, true);
	assert.equal(archived.active, false);
	await operation('write', 'unarchive_workflow', { params });
	assert.equal((await saved()).isArchived, false);
	await operation('destructive', 'delete_workflow', { params });
	assert.equal((await instance.rest(path, { allowFailure: true })).status, 404);
	assert.deepEqual((await search()).data, []);
}

async function tables({ call, operation }) {
	const table = await call('create_data_table', {
		body: { name: 'Orders', columns: [{ name: 'item', type: 'string' }] },
	});
	const params = { dataTableId: table.id };
	const path = `/rest/projects/${table.projectId}/data-tables`;
	const savedTable = async () =>
		(await instance.rest(path)).data.data.find((row) => row.id === table.id);
	assert.equal((await savedTable()).name, 'Orders');
	await operation('write', 'update_data_table', { params, body: { name: 'Open orders' } });
	assert.equal((await call('get_data_table', { params })).name, 'Open orders');
	assert.equal((await savedTable()).name, 'Open orders');

	const column = await operation('write', 'create_data_table_column', {
		params,
		body: { name: 'count', type: 'number' },
	});
	const columnParams = { ...params, columnId: column.id };
	const columns = async () => (await instance.rest(`${path}/${table.id}/columns`)).data;
	assert.equal((await columns()).find((row) => row.id === column.id).name, 'count');
	await operation('write', 'update_data_table_column', {
		params: columnParams,
		body: { name: 'qty' },
	});
	const listed = await operation('read', 'list_data_table_columns', { params });
	for (const rows of [listed.result, await columns()]) {
		assert.deepEqual(
			rows.map((row) => row.name),
			['item', 'qty'],
		);
	}

	const first = { item: 'apple', qty: 1 };
	const second = { item: 'pear', qty: 2 };
	const changed = { item: 'apple', qty: 3 };
	const filter = {
		type: 'and',
		filters: [{ columnName: 'item', condition: 'eq', value: 'apple' }],
	};
	const query = { filter: JSON.stringify(filter) };
	const savedRows = async () => (await instance.rest(`${path}/${table.id}/rows`)).data.data;
	const values = (rows) =>
		rows.map(({ item, qty }) => ({ item, qty })).sort((a, b) => a.item.localeCompare(b.item));
	const added = await call('create_data_table_rows', {
		params,
		body: { data: [first, second], returnType: 'all' },
	});
	assert.deepEqual(values(added.result), [first, second]);
	assert.deepEqual(values(await savedRows()), [first, second]);
	assert.deepEqual(values((await call('list_data_table_rows', { params })).data), [first, second]);
	assert.deepEqual(values((await call('list_data_table_rows', { params, query })).data), [first]);
	const updated = await operation('write', 'update_data_table_rows', {
		params,
		body: { filter, data: { qty: 3 }, returnData: true },
	});
	assert.deepEqual(values(updated.result), [changed]);
	assert.deepEqual(values(await savedRows()), [changed, second]);
	const deletion = { params, query: { ...query, returnData: 'true' } };
	await call(
		'write_operation',
		{ name: 'delete_data_table_rows', input: deletion },
		/not available/i,
	);
	assert.deepEqual(values(await savedRows()), [changed, second]);
	const deleted = await operation('destructive', 'delete_data_table_rows', deletion);
	assert.deepEqual(values(deleted.result), [changed]);
	assert.deepEqual(values(await savedRows()), [second]);
	await operation('destructive', 'delete_data_table_column', { params: columnParams });
	assert.deepEqual(
		(await columns()).map((row) => row.name),
		['item'],
	);
	await operation('destructive', 'delete_data_table', { params });
	assert.equal(await savedTable(), undefined);
	assert.deepEqual((await call('list_data_tables')).data, []);
}

async function rowGrant(dataTableId) {
	const token = await mintOAuthToken(instance, ['instance:dataTableRow:read']);
	const connection = await connectClient(instance, { token });
	try {
		const { call, denied, tools } = await catalog(connection.client);
		assert.deepEqual(tools.map((tool) => tool.name).sort(), [
			'discover_operations',
			'list_data_table_rows',
			'query_data_table',
			'read_operation',
		]);
		const { operations } = await call('discover_operations', { query: 'data_table' });
		assert.deepEqual(
			operations.map((op) => op.name),
			['export_data_table_csv'],
		);
		assert.equal((await call('query_data_table', { dataTableId })).matchedRows, 5);
		await denied('get_data_table', { params: { dataTableId } });
		await denied('write_operation', {
			name: 'import_data_table_csv',
			input: { dataTableId, csv: 'region,paid,amount\nEast,true,100' },
		});
	} finally {
		await connection.close();
	}
}

async function csvTable({ call, operation }) {
	const { id: dataTableId, projectId } = await call('create_data_table', {
		body: {
			name: 'Sales',
			columns: [
				{ name: 'region', type: 'string' },
				{ name: 'paid', type: 'boolean' },
				{ name: 'amount', type: 'number' },
			],
		},
	});
	const path = `/rest/projects/${projectId}/data-tables`;
	const saved = async () => {
		const { data } = await instance.rest(`${path}/${dataTableId}/rows`);
		return data.data.sort((a, b) => a.id - b.id);
	};
	const header = 'region,paid,amount';
	const first = ['"North, West",true,2', 'East,true,13', '"North, West",true,9'];
	const last = ['East,false,500', '"North, West",true,'];
	try {
		const imported = await operation('write', 'import_data_table_csv', {
			dataTableId,
			csv: [header, ...first, ...last].join('\n'),
		});
		assert.equal(imported.importedRows, 5);
		const rows = await saved();
		assert.deepEqual(
			rows.map(({ region, paid, amount }) => [region, paid, amount]),
			[
				['North, West', true, 2],
				['East', true, 13],
				['North, West', true, 9],
				['East', false, 500],
				['North, West', true, null],
			],
		);

		await scenario('Typed filter, group counts, sums and means without nulls', async () => {
			const result = await call('query_data_table', {
				dataTableId,
				filter: { filters: [{ columnName: 'paid', value: true }] },
				groupBy: ['region'],
				metrics: [
					{ op: 'count' },
					{ op: 'sum', column: 'amount' },
					{ op: 'mean', column: 'amount' },
				],
			});
			assert.deepEqual(result, {
				matchedRows: 4,
				totalGroups: 2,
				truncated: false,
				groups: [
					{
						dimensions: { region: 'North, West' },
						metrics: { count: 3, sum_amount: 11, mean_amount: 5.5 },
					},
					{
						dimensions: { region: 'East' },
						metrics: { count: 1, sum_amount: 13, mean_amount: 13 },
					},
				],
			});
			await call(
				'query_data_table',
				{ dataTableId, filter: { filters: [{ columnName: 'paid', value: 'true' }] } },
				/incorrect filter value type/i,
			);
		});

		await scenario('CSV export preserves headers, quoted fields and page boundaries', async () => {
			const page = async (offset) =>
				await operation('read', 'export_data_table_csv', { dataTableId, limit: 3, offset });
			const start = await page(0);
			assert.deepEqual(start, {
				csv: [header, ...first].join('\r\n'),
				totalRows: 5,
				exportedRows: 3,
				nextOffset: 3,
			});
			assert.deepEqual(await page(start.nextOffset), {
				csv: [header, ...last].join('\r\n'),
				totalRows: 5,
				exportedRows: 2,
			});
		});

		await scenario('OAuth PKCE with only the row read grant', async () => {
			await rowGrant(dataTableId);
			assert.deepEqual(await saved(), rows);
		});
	} finally {
		await operation('destructive', 'delete_data_table', { params: { dataTableId } });
		assert.equal((await instance.rest(path)).data.count, 0);
	}
}

async function readOnlyKey({ call, denied, tools }) {
	for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, true, tool.name);
	const { operations } = await call('discover_operations', { query: 'data_table' });
	assert.ok(operations.some((op) => op.name === 'export_data_table_csv'));
	assert.ok(operations.every((op) => op.risk === 'read'));
	await call('discover_operations', { name: 'import_data_table_csv' }, /not available/i);
	await denied('create_data_table', {
		body: { name: 'Not saved', columns: [{ name: 'item', type: 'string' }] },
	});
	await denied('create_workflow_from_code', { code: workflowCode(2) });
	assert.deepEqual((await call('list_data_tables')).data, []);
	assert.deepEqual((await call('get_workflows')).data, []);
}

async function rotateKey(client) {
	const { data } = await instance.rest('/rest/mcp/api-key/rotate', {
		method: 'POST',
		body: { preset: 'read-only' },
	});
	await assert.rejects(client.listTools(), { code: 401 });
	const fresh = await connectClient(instance, { token: data.apiKey });
	try {
		const api = await catalog(fresh.client);
		assert.ok(api.tools.some((tool) => tool.name === 'get_workflows'));
		await scenario('Read-only key hides and denies writes', async () => await readOnlyKey(api));
	} finally {
		await fresh.close();
	}
}

try {
	const connection = await connectClient(instance);
	try {
		const api = await catalog(connection.client);
		await scenario(
			'SDK, draft, stale edit, publication, archive, restore and deletion',
			async () => await workflows(api),
		);
		await scenario(
			'Data table, columns, filtered rows, wrong risk and cleanup',
			async () => await tables(api),
		);
		await scenario(
			'CSV import saves typed rows and cleanup succeeds',
			async () => await csvTable(api),
		);
		await scenario(
			'Key rotation revokes the old key and enables the new one',
			async () => await rotateKey(connection.client),
		);
	} finally {
		await connection.close();
	}
	const faults = suspiciousLogLines(instance);
	report.check('Server log is clean', faults.length === 0, faults.slice(0, 5));
} finally {
	await instance.stop();
}

process.exitCode = report.summary().length === 0 ? 0 : 1;
