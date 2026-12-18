import { ExecuteContext } from 'n8n-core';
import type { INode } from 'n8n-workflow';
import { createRunExecutionData, Workflow } from 'n8n-workflow';
import { expect, it } from 'vitest';

import { parityAdditionalData } from './additional-data';
import { parityNodeTypes } from './node-registry';

it('runs all-items code once when the input is empty', async () => {
	const node: INode = {
		id: 'code',
		name: 'Code',
		type: 'n8n-nodes-base.code',
		typeVersion: 2,
		position: [0, 0],
		parameters: {},
	};
	const workflow = new Workflow({
		nodes: [node],
		connections: {},
		active: false,
		nodeTypes: parityNodeTypes,
	});
	const data = { main: [[]] };
	const context = new ExecuteContext(
		workflow,
		node,
		parityAdditionalData('1'),
		'trigger',
		createRunExecutionData(),
		0,
		[],
		data,
		{ node, data, source: null },
		[],
	);

	const outcome = await context.startJob(
		'javascript',
		{
			nodeMode: 'runOnceForAllItems',
			code: 'return [{ json: { count: items.length, values: $input.all() } }];',
		},
		0,
	);

	expect(outcome).toEqual({ ok: true, result: [{ json: { count: 0, values: [] } }] });
});
