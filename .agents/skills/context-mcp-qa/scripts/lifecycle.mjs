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

	return { call, operation };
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

async function rotateKey(client) {
	const { data } = await instance.rest('/rest/mcp/api-key/rotate', { method: 'POST' });
	await assert.rejects(client.listTools(), { code: 401 });
	const fresh = await connectClient(instance, { token: data.apiKey });
	try {
		const { tools } = await fresh.client.listTools();
		assert.ok(tools.some((tool) => tool.name === 'get_workflows'));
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
