#!/usr/bin/env node
/**
 * Baseline MCP sweep and a template for scenario scripts: access gates,
 * handshake, every tool's schema, one real tool call and the server log.
 *
 *   node .agents/skills/context-mcp-qa/scripts/smoke.mjs
 *
 * Exit code 0 when every check passed, 1 otherwise.
 */
import {
	connectClient,
	createReport,
	modernRequest,
	rawMcp,
	schemaErrors,
	startInstance,
	suspiciousLogLines,
} from './harness.mjs';

const report = createReport();
const instance = await startInstance({ enableMcp: false });

try {
	// Access gates need bare requests: a client would only report "failed".
	for (const httpMethod of ['POST', 'GET', 'HEAD']) {
		const res = await rawMcp(instance, { httpMethod, method: 'tools/list', token: null });
		report.check(
			`MCP off: ${httpMethod} is hidden`,
			res.status === 404 && !res.headers.get('www-authenticate'),
			`status ${res.status}`,
		);
	}

	await instance.setMcpAccess(true);

	const anonymous = await rawMcp(instance, { method: 'tools/list', token: null });
	report.check(
		'MCP on: no token is refused with a pointer to the auth metadata',
		anonymous.status === 401 &&
			anonymous.headers.get('www-authenticate')?.includes('resource_metadata'),
		`status ${anonymous.status}, www-authenticate: ${anonymous.headers.get('www-authenticate')}`,
	);
	const get = await rawMcp(instance, { httpMethod: 'GET' });
	report.check('MCP on: GET is not allowed', get.status === 405, `status ${get.status}`);

	// Everything a normal client does goes through the real client.
	const { client, protocolVersion, close } = await connectClient(instance);
	report.check('Client handshake', Boolean(protocolVersion), `protocol ${protocolVersion}`);

	const { tools } = await client.listTools();
	report.check('tools/list returns tools', tools.length > 0, `${tools.length} tools`);
	const loose = tools.filter(
		(t) => t.outputSchema && t.outputSchema.additionalProperties !== false,
	);
	report.check(
		'Every outputSchema is closed (additionalProperties: false)',
		loose.length === 0,
		loose.map((t) => t.name),
	);

	const workflow = await instance.createWorkflow({
		name: 'MCP QA smoke',
		nodes: [
			{
				id: 'trigger',
				name: 'Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
		],
		connections: {},
	});
	const search = tools.find((t) => t.name === 'search_workflows');
	if (report.check('search_workflows is offered', Boolean(search))) {
		// The client itself rejects a result that breaks the tool's outputSchema.
		const result = await client.callTool({ name: 'search_workflows', arguments: {} });
		report.check(
			'search_workflows finds the new workflow',
			!result.isError && JSON.stringify(result.structuredContent).includes(workflow.id),
			result.isError ? result.content : undefined,
		);
		report.check(
			'search_workflows result matches its outputSchema',
			schemaErrors(search.outputSchema, result.structuredContent).length === 0,
			schemaErrors(search.outputSchema, result.structuredContent),
		);
	}

	const unknown = await client
		.callTool({ name: 'no_such_tool', arguments: {} })
		.then((result) => (result.isError ? 'tool error' : 'accepted'))
		.catch((error) => `protocol error ${error.code}`);
	report.check('Unknown tool is refused', unknown !== 'accepted', unknown);

	await close();

	// The newest protocol revision, which the client above does not speak yet.
	const modern = modernRequest('tools/call', { name: 'search_workflows', arguments: {} });
	const modernCall = await rawMcp(instance, modern);
	report.check(
		'2026-07-28: tools/call works',
		modernCall.status === 200 && Boolean(modernCall.body?.result?.structuredContent),
		`status ${modernCall.status}`,
	);
	const mismatch = await rawMcp(instance, {
		...modern,
		headers: { ...modern.headers, 'mcp-name': 'get_workflow_details' },
	});
	report.check(
		'2026-07-28: Mcp-Name that disagrees with the body is refused',
		mismatch.body?.error?.code === -32020,
		`status ${mismatch.status}, error ${mismatch.body?.error?.code}`,
	);

	const faults = suspiciousLogLines(instance);
	report.check('Server log is clean', faults.length === 0, faults.slice(0, 5));
} finally {
	await instance.stop();
}

process.exit(report.summary().length === 0 ? 0 : 1);
