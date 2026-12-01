import type { WorkflowJSON } from '@n8n/workflow-sdk';

import {
	computeChangedNodeNames,
	downgradeUnchangedNodeBlockers,
	restoreAutoAttachedCredentials,
	findChangedNodeSettings,
} from '../workflow-node-diff';
import type { ValidationWarning } from '../workflow-validation-warnings';

type NodeJSON = WorkflowJSON['nodes'][number];

function makeWorkflow(
	nodes: NodeJSON[],
	connections: WorkflowJSON['connections'] = {},
): WorkflowJSON {
	return { name: 'Test', nodes, connections };
}

function makeComposeNode(overrides: Partial<NodeJSON> = {}): NodeJSON {
	return {
		id: 'node-2',
		name: 'Compose',
		type: 'n8n-nodes-base.code',
		typeVersion: 2,
		parameters: { jsCode: 'return [];' },
		position: [200, 0],
		...overrides,
	};
}

function makeNode(overrides: Partial<NodeJSON> = {}): NodeJSON {
	return {
		id: 'node-1',
		name: 'Send a message',
		type: 'n8n-nodes-base.gmail',
		typeVersion: 2.2,
		parameters: { options: {} },
		position: [0, 0],
		...overrides,
	};
}

describe('computeChangedNodeNames', () => {
	it('returns an empty list when every node matches the saved workflow', () => {
		const node = makeNode();
		expect(computeChangedNodeNames(makeWorkflow([node]), makeWorkflow([{ ...node }]))).toEqual([]);
	});

	it('reports nodes missing from the saved workflow as changed', () => {
		const saved = makeWorkflow([makeNode()]);
		const built = makeWorkflow([makeNode(), makeNode({ name: 'New Node' })]);
		expect(computeChangedNodeNames(built, saved)).toEqual(['New Node']);
	});

	it.each([
		['parameters', { parameters: { options: {}, sendTo: 'a@b.c' } }],
		['type', { type: 'n8n-nodes-base.telegram' }],
		['typeVersion', { typeVersion: 2.1 }],
		['credentials', { credentials: { gmailOAuth2: { id: '1', name: 'Gmail' } } }],
		['disabled', { disabled: true }],
	])('reports a node with a different %s as changed', (_field, override) => {
		const saved = makeWorkflow([makeNode()]);
		const built = makeWorkflow([makeNode(override)]);
		expect(computeChangedNodeNames(built, saved)).toEqual(['Send a message']);
	});

	it('ignores position changes', () => {
		const saved = makeWorkflow([makeNode({ position: [0, 0] })]);
		const built = makeWorkflow([makeNode({ position: [100, 200] })]);
		expect(computeChangedNodeNames(built, saved)).toEqual([]);
	});

	it('treats missing parameters and empty parameters as equal', () => {
		const saved = makeWorkflow([makeNode({ parameters: undefined })]);
		const built = makeWorkflow([makeNode({ parameters: {} })]);
		expect(computeChangedNodeNames(built, saved)).toEqual([]);
	});

	it('pairs a renamed node by id and reports it as changed', () => {
		const saved = makeWorkflow([makeNode()]);
		const built = makeWorkflow([makeNode({ name: 'Send email' })]);
		expect(computeChangedNodeNames(built, saved)).toEqual(['Send email']);
	});

	it('reports a node whose connections changed even when its parameters are identical', () => {
		// The previously disconnected node gets wired into the flow.
		const nodes = [makeComposeNode(), makeNode()];
		const saved = makeWorkflow(nodes, {});
		const built = makeWorkflow(nodes, {
			Compose: { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
		});
		expect(computeChangedNodeNames(built, saved).sort()).toEqual(['Compose', 'Send a message']);
	});

	it.each([
		[
			'after',
			{
				Compose: { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
				'Send a message': { main: [[{ node: 'Log', type: 'main', index: 0 }]] },
			},
		],
		[
			'before',
			{
				Compose: { main: [[{ node: 'Log', type: 'main', index: 0 }]] },
				Log: { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
			},
		],
	])('does not report connected nodes when a new node is added %s them', (_side, connections) => {
		const saved = makeWorkflow([makeComposeNode(), makeNode()], {
			Compose: { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
		});
		const built = makeWorkflow(
			[makeComposeNode(), makeNode(), makeComposeNode({ id: 'node-3', name: 'Log' })],
			connections,
		);
		expect(computeChangedNodeNames(built, saved)).toEqual(['Log']);
	});

	it('does not treat a neighbour rename as a connection change (id-space signatures)', () => {
		const saved = makeWorkflow([makeComposeNode(), makeNode()], {
			Compose: { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
		});
		const built = makeWorkflow([makeComposeNode({ name: 'Compose Update' }), makeNode()], {
			'Compose Update': { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
		});
		// Only the renamed node changed; its neighbour's wiring is identical in id-space.
		expect(computeChangedNodeNames(built, saved)).toEqual(['Compose Update']);
	});
});

describe('downgradeUnchangedNodeBlockers', () => {
	const blocker = (nodeName?: string, code = 'INVALID_PARAMETER'): ValidationWarning => ({
		code,
		message: `Node "${nodeName}": Type mismatches: "parameters.sendTo" (expected string, got undefined).`,
		nodeName,
	});

	it('downgrades INVALID_PARAMETER on nodes whose parameters match the saved workflow', () => {
		const node = makeNode();
		const result = downgradeUnchangedNodeBlockers(
			[blocker('Send a message')],
			makeWorkflow([node]),
			makeWorkflow([{ ...node }]),
		);

		expect(result[0].severity).toBe('informational');
		expect(result[0].message).toContain('pre-existing node');
	});

	it('keeps INVALID_PARAMETER blocking on nodes the build changed', () => {
		const saved = makeWorkflow([makeNode()]);
		const built = makeWorkflow([makeNode({ parameters: { options: {}, sendTo: 'x' } })]);
		const result = downgradeUnchangedNodeBlockers([blocker('Send a message')], built, saved);

		expect(result[0].severity).toBeUndefined();
	});

	it('keeps INVALID_PARAMETER blocking on new nodes', () => {
		const saved = makeWorkflow([]);
		const built = makeWorkflow([makeNode()]);
		const result = downgradeUnchangedNodeBlockers([blocker('Send a message')], built, saved);

		expect(result[0].severity).toBeUndefined();
	});

	it.each([
		'UNKNOWN_CONFIG_KEY',
		'ARRAY_INPUT_COLLAPSED_TO_FIRST_ITEM',
		'MISSING_REQUIRED_INPUT',
		'SWITCH_FALLBACK_OUTPUT_DISABLED',
	])('keeps %s blocking even on unchanged nodes', (code) => {
		const node = makeNode();
		const finding = blocker('Send a message', code);
		const result = downgradeUnchangedNodeBlockers(
			[finding],
			makeWorkflow([node]),
			makeWorkflow([{ ...node }]),
		);

		expect(result).toEqual([finding]);
	});

	it('returns warnings unchanged when there is no saved workflow', () => {
		const warnings = [blocker('Send a message')];
		expect(downgradeUnchangedNodeBlockers(warnings, makeWorkflow([makeNode()]), undefined)).toBe(
			warnings,
		);
	});

	it('still downgrades on a node renamed but otherwise identical (paired by id)', () => {
		// Schema validation only concerns parameters; a rename does not make the
		// node's saved parameter shape any less proven.
		const saved = makeWorkflow([makeNode()]);
		const built = makeWorkflow([makeNode({ name: 'Send email' })]);
		const result = downgradeUnchangedNodeBlockers([blocker('Send email')], built, saved);

		expect(result[0].severity).toBe('informational');
	});

	it('does not downgrade blockers on a node that was wired into the flow', () => {
		// A disconnected node pulled into the flow just became load-bearing, so
		// its parameter problems are real again and must stay blocking.
		const nodes = [makeComposeNode(), makeNode()];
		const saved = makeWorkflow(nodes, {});
		const built = makeWorkflow(nodes, {
			Compose: { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
		});
		const result = downgradeUnchangedNodeBlockers([blocker('Send a message')], built, saved);

		expect(result[0].severity).toBeUndefined();
	});

	it('does not compare credentials for the validation downgrade', () => {
		// Schema validation only concerns parameters; a restored credential must
		// not force strict validation back on for an otherwise untouched node.
		const saved = makeWorkflow([makeNode()]);
		const built = makeWorkflow([
			makeNode({ credentials: { gmailOAuth2: { id: '1', name: 'Gmail' } } }),
		]);
		const result = downgradeUnchangedNodeBlockers([blocker('Send a message')], built, saved);

		expect(result[0].severity).toBe('informational');
	});

	describe.each([
		{
			code: 'HARDCODED_CREDENTIALS',
			node: makeNode({
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
				parameters: {
					url: 'https://example.test/records',
					authentication: 'genericCredentialType',
					genericAuthType: 'httpHeaderAuth',
					sendHeaders: true,
					headerParameters: { parameters: [{ name: 'apikey', value: 'example-key' }] },
					options: { timeout: 1000 },
				},
				credentials: { httpHeaderAuth: { id: 'header-1', name: 'Request header' } },
			}),
		},
		{
			code: 'SWITCH_NO_OUTPUT_CONNECTIONS',
			node: makeNode({
				type: 'n8n-nodes-base.switch',
				typeVersion: 3.2,
				parameters: { mode: 'rules', rules: { values: [] }, options: {} },
			}),
		},
	])('$code on saved nodes', ({ code, node }) => {
		const nodeName = 'Send a message';
		const finding: ValidationWarning = {
			code,
			parameterPath:
				code === 'HARDCODED_CREDENTIALS' ? 'headerParameters.parameters[apikey]' : undefined,
			nodeName,
			message: 'Existing node requires configuration.',
			severity: 'warning',
		};

		it('allows an edit to a different node without hiding the existing finding', () => {
			const connections: WorkflowJSON['connections'] = {
				Compose: { main: [[{ node: nodeName, type: 'main', index: 0 }]] },
			};
			const saved = makeWorkflow([makeComposeNode(), node], connections);
			const built = makeWorkflow(
				[
					makeComposeNode({ parameters: { jsCode: 'return [{ json: { updated: true } }];' } }),
					node,
				],
				connections,
			);

			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([
				{
					...finding,
					severity: 'informational',
					message: expect.stringContaining('pre-existing node issue; not blocking this edit'),
				},
			]);
		});

		it.each([
			['identity', { id: 'new-node' }],
			['type', { type: 'n8n-nodes-base.noOp' }],
			['typeVersion', { typeVersion: 1 }],
		])('keeps the finding blocking when %s changes', (_field, overrides) => {
			const saved = makeWorkflow([node]);
			const built = makeWorkflow([{ ...node, ...overrides }]);

			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([finding]);
		});

		it('keeps the finding blocking when the node is enabled', () => {
			const saved = makeWorkflow([{ ...node, disabled: true }]);
			const built = makeWorkflow([{ ...node, disabled: false }]);

			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([finding]);
		});

		it('preserves an existing finding when an incoming connection is added', () => {
			const nodes = [makeComposeNode(), node];
			const saved = makeWorkflow(nodes);
			const built = makeWorkflow(nodes, {
				Compose: { main: [[{ node: nodeName, type: 'main', index: 0 }]] },
			});

			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([
				expect.objectContaining({ code, severity: 'informational' }),
			]);
		});

		it('only treats a removed output as a new Switch finding', () => {
			const nodes = [
				makeComposeNode(),
				node,
				makeNode({ id: 'destination', name: 'Destination', type: 'n8n-nodes-base.noOp' }),
			];
			const saved = makeWorkflow(nodes, {
				Compose: { main: [[{ node: nodeName, type: 'main', index: 0 }]] },
				[nodeName]: { main: [[{ node: 'Destination', type: 'main', index: 0 }]] },
			});
			const built = makeWorkflow(nodes, {
				Compose: { main: [[{ node: nodeName, type: 'main', index: 0 }]] },
			});

			const result = downgradeUnchangedNodeBlockers([finding], built, saved);
			expect(result).toEqual(
				code === 'SWITCH_NO_OUTPUT_CONNECTIONS'
					? [finding]
					: [expect.objectContaining({ code, severity: 'informational' })],
			);
		});

		it('preserves the finding when a node is inserted upstream', () => {
			const saved = makeWorkflow([makeComposeNode(), node], {
				Compose: { main: [[{ node: nodeName, type: 'main', index: 0 }]] },
			});
			const built = makeWorkflow(
				[...saved.nodes, makeNode({ id: 'set', name: 'Greeting', type: 'n8n-nodes-base.set' })],
				{
					Compose: { main: [[{ node: 'Greeting', type: 'main', index: 0 }]] },
					Greeting: { main: [[{ node: nodeName, type: 'main', index: 0 }]] },
				},
			);
			const result = downgradeUnchangedNodeBlockers([finding], built, saved);
			expect(result).toEqual([expect.objectContaining({ code, severity: 'informational' })]);
		});

		it('handles an upstream rename without node IDs', () => {
			const saved = makeWorkflow([makeComposeNode({ id: '' }), { ...node, id: '' }], {
				Compose: { main: [[{ node: nodeName, type: 'main', index: 0 }]] },
			});
			const built = makeWorkflow(
				[makeComposeNode({ id: '', name: 'Renamed' }), { ...node, id: '' }],
				{ Renamed: { main: [[{ node: nodeName, type: 'main', index: 0 }]] } },
			);
			const result = downgradeUnchangedNodeBlockers([finding], built, saved);
			expect(result).toEqual([expect.objectContaining({ code, severity: 'informational' })]);
		});

		it('keeps the finding blocking for a new node or a missing baseline', () => {
			const built = makeWorkflow([node]);

			expect(downgradeUnchangedNodeBlockers([finding], built, makeWorkflow([]))).toEqual([finding]);
			expect(downgradeUnchangedNodeBlockers([finding], built, undefined)).toEqual([finding]);
		});

		it('allows a rename and position change when identity and configuration are preserved', () => {
			const saved = makeWorkflow([node]);
			const built = makeWorkflow([{ ...node, name: 'Renamed', position: [100, 200] }]);

			expect(
				downgradeUnchangedNodeBlockers([{ ...finding, nodeName: 'Renamed' }], built, saved)[0]
					.severity,
			).toBe('informational');
		});

		it('pairs a node without an ID by name but does not infer a rename', () => {
			const saved = makeWorkflow([{ ...node, id: '' }]);
			const built = makeWorkflow([{ ...node, id: '' }]);
			expect(downgradeUnchangedNodeBlockers([finding], built, saved)[0].severity).toBe(
				'informational',
			);

			const renamed = makeWorkflow([{ ...node, id: '', name: 'Renamed' }]);
			const renamedFinding = { ...finding, nodeName: 'Renamed' };
			expect(downgradeUnchangedNodeBlockers([renamedFinding], renamed, saved)).toEqual([
				renamedFinding,
			]);
		});

		it('keeps a finding without a node name blocking', () => {
			const workflow = makeWorkflow([node]);
			const unnamedFinding = { ...finding, nodeName: undefined };

			expect(downgradeUnchangedNodeBlockers([unnamedFinding], workflow, workflow)).toEqual([
				unnamedFinding,
			]);
		});
	});

	describe('HTTP authentication changes', () => {
		const parameters = {
			url: 'https://example.test/records',
			sendHeaders: true,
			headerParameters: { parameters: [{ name: 'Authorization', value: 'example-value' }] },
			queryParameters: { parameters: [{ name: 'api_key', value: 'example-key' }] },
		};
		const node = makeNode({ type: 'n8n-nodes-base.httpRequest', parameters });
		const finding = {
			...blocker(node.name, 'HARDCODED_CREDENTIALS'),
			parameterPath: 'headerParameters.parameters[Authorization]',
		};
		const classify = (updated: NodeJSON, original = node) =>
			downgradeUnchangedNodeBlockers([finding], makeWorkflow([updated]), makeWorkflow([original]));

		it.each([
			{ options: { timeout: 2000 } },
			{ options: { response: { response: { responseFormat: 'text' } } } },
			{
				headerParameters: {
					parameters: [
						...parameters.headerParameters.parameters,
						{ name: 'Accept', value: 'application/json' },
					],
				},
			},
			{
				queryParameters: {
					parameters: [...parameters.queryParameters.parameters, { name: 'page', value: '2' }],
				},
			},
		])('preserves auth when unrelated request fields change: %j', (updated) => {
			expect(classify({ ...node, parameters: { ...parameters, ...updated } })).toEqual([
				expect.objectContaining({ code: finding.code, severity: 'informational' }),
			]);
		});

		it.each([
			{ url: 'https://other.example.test/records' },
			{ headerParameters: { parameters: [{ name: 'Authorization', value: 'changed' }] } },
			{ authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' },
			{ options: { proxy: 'http://proxy.example.test' } },
			{ options: { sendCredentialsOnCrossOriginRedirect: true } },
			{ options: { pagination: { pagination: { paginationMode: 'responseContainsNextURL' } } } },
		])('keeps changed auth or destination settings blocking: %j', (updated) => {
			expect(classify({ ...node, parameters: { ...parameters, ...updated } })).toEqual([finding]);
		});

		it.each([
			{
				parameterPath: 'headerParameters.parameters[apikey]',
				updated: {
					headerParameters: {
						parameters: [
							...parameters.headerParameters.parameters,
							{ name: 'apikey', value: 'added' },
						],
					},
				},
			},
			{
				parameterPath: 'queryParameters.parameters[api_key]',
				updated: { queryParameters: { parameters: [{ name: 'api_key', value: 'changed' }] } },
			},
		])(
			'keeps only the new or changed credential finding blocking: $parameterPath',
			({ parameterPath, updated }) => {
				const changedFinding = { ...finding, parameterPath };
				const result = downgradeUnchangedNodeBlockers(
					[finding, changedFinding],
					makeWorkflow([{ ...node, parameters: { ...parameters, ...updated } }]),
					makeWorkflow([node]),
				);
				expect(result).toEqual([
					expect.objectContaining({
						parameterPath: finding.parameterPath,
						severity: 'informational',
					}),
					changedFinding,
				]);
			},
		);

		it('allows enabling non-auth query fields for the first time', () => {
			const original = { ...node, parameters: { ...parameters, queryParameters: undefined } };
			const updated = {
				...original,
				parameters: {
					...original.parameters,
					sendQuery: true,
					queryParameters: { parameters: [{ name: 'page', value: '2' }] },
				},
			};
			expect(classify(updated, original)).toEqual([
				expect.objectContaining({ severity: 'informational' }),
			]);
		});

		it.each([undefined, 'options.timeout', 'headerParameters.parameters[Accept]'])(
			'does not exempt a finding without an auth parameter location: %s',
			(parameterPath) => {
				const original = {
					...node,
					parameters: {
						...parameters,
						headerParameters: {
							parameters: [
								...parameters.headerParameters.parameters,
								{ name: 'Accept', value: 'application/json' },
							],
						},
					},
				};
				const unknown = { ...finding, parameterPath };
				expect(
					downgradeUnchangedNodeBlockers(
						[unknown],
						makeWorkflow([original]),
						makeWorkflow([original]),
					),
				).toEqual([unknown]);
			},
		);

		it('keeps changes to the selected credential blocking', () => {
			expect(
				classify({ ...node, credentials: { httpHeaderAuth: { id: 'new', name: 'New' } } }),
			).toEqual([finding]);
		});

		it('keeps expression URLs blocking even when their text is unchanged', () => {
			const dynamic = { ...node, parameters: { ...parameters, url: '={{ $json.url }}' } };
			expect(classify(dynamic, dynamic)).toEqual([finding]);
		});

		it('allows adding a downstream node without changing authentication', () => {
			const saved = makeWorkflow([node]);
			const built = makeWorkflow([node, makeComposeNode()], {
				'Send a message': { main: [[{ node: 'Compose', type: 'main', index: 0 }]] },
			});
			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([
				expect.objectContaining({ code: finding.code, severity: 'informational' }),
			]);
		});
	});

	describe('PREFER_PREDEFINED_CREDENTIAL on saved nodes', () => {
		const nodeName = 'Fetch results';
		const parameters = {
			url: 'https://urlscan.io/api/v1/search/',
			authentication: 'genericCredentialType',
			genericAuthType: 'httpHeaderAuth',
			options: {},
		};
		const node = makeNode({
			id: 'http-1',
			name: nodeName,
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			parameters,
			credentials: { httpHeaderAuth: { id: 'stored-header-1', name: 'urlscan header' } },
		});
		const finding: ValidationWarning = {
			code: 'PREFER_PREDEFINED_CREDENTIAL',
			nodeName,
			message: 'This request targets a service with a dedicated n8n credential ("urlScanIoApi").',
		};
		const connections: WorkflowJSON['connections'] = {
			[nodeName]: { main: [[{ node: 'Compose', type: 'main', index: 0 }]] },
		};

		it('allows an edit to a different node', () => {
			const saved = makeWorkflow([node, makeComposeNode()], connections);
			const built = makeWorkflow(
				[
					node,
					makeComposeNode({ parameters: { jsCode: 'return [{ json: { updated: true } }];' } }),
				],
				connections,
			);

			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([
				{
					...finding,
					severity: 'informational',
					message: expect.stringContaining('pre-existing node issue; not blocking this edit'),
				},
			]);
		});

		it('allows a step added after the node', () => {
			const saved = makeWorkflow([node, makeComposeNode()], connections);
			const built = makeWorkflow([node, makeNode(), makeComposeNode()], {
				[nodeName]: { main: [[{ node: 'Send a message', type: 'main', index: 0 }]] },
				'Send a message': { main: [[{ node: 'Compose', type: 'main', index: 0 }]] },
			});

			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([
				expect.objectContaining({ code: finding.code, severity: 'informational' }),
			]);
		});

		it('treats settings saved as false like settings the code round trip omits', () => {
			const saved = makeWorkflow([
				{ ...node, executeOnce: false, retryOnFail: false, alwaysOutputData: false },
			]);

			expect(downgradeUnchangedNodeBlockers([finding], makeWorkflow([node]), saved)).toEqual([
				expect.objectContaining({ code: finding.code, severity: 'informational' }),
			]);
		});

		it.each([
			['note', { notes: 'Checked by the security team' }],
			['note display', { notesInFlow: true }],
			['webhook ID', { webhookId: 'new-webhook-id' }],
		])('allows an edit that changes only the %s', (_field, overrides) => {
			const saved = makeWorkflow([node]);
			const built = makeWorkflow([{ ...node, ...overrides }]);

			expect(downgradeUnchangedNodeBlockers([finding], built, saved)).toEqual([
				expect.objectContaining({ code: finding.code, severity: 'informational' }),
			]);
		});

		it('keeps the finding blocking for a new node', () => {
			const built = makeWorkflow([node]);

			expect(downgradeUnchangedNodeBlockers([finding], built, makeWorkflow([]))).toEqual([finding]);
		});

		it.each([
			['URL', { parameters: { ...parameters, url: 'https://urlscan.io/api/v1/scan/' } }],
			['auth type', { parameters: { ...parameters, genericAuthType: 'httpQueryAuth' } }],
			['credential', { credentials: { httpHeaderAuth: { id: 'stored-header-2', name: 'New' } } }],
			['credential removal', { credentials: undefined }],
			['name', { name: 'Fetch scan results' }],
			['disabled state', { disabled: true }],
			['execute-once setting', { executeOnce: true }],
			['retry count', { maxTries: 5 }],
		])('keeps the finding blocking when the %s changes', (_field, overrides) => {
			const saved = makeWorkflow([node]);
			const built = makeWorkflow([{ ...node, ...overrides }]);
			const builtFinding = { ...finding, nodeName: built.nodes[0].name };

			expect(downgradeUnchangedNodeBlockers([builtFinding], built, saved)).toEqual([builtFinding]);
		});

		it('keeps the finding blocking when the node is wired into the flow', () => {
			const nodes = [node, makeComposeNode()];
			const built = makeWorkflow(nodes, connections);

			expect(downgradeUnchangedNodeBlockers([finding], built, makeWorkflow(nodes))).toEqual([
				finding,
			]);
		});
	});

	it('keeps an existing missing-output finding when Switch rules change', () => {
		const node = makeNode({ type: 'n8n-nodes-base.switch', parameters: { mode: 'rules' } });
		const built = makeWorkflow([{ ...node, parameters: { mode: 'expression', output: 0 } }]);
		expect(
			downgradeUnchangedNodeBlockers(
				[blocker(node.name, 'SWITCH_NO_OUTPUT_CONNECTIONS')],
				built,
				makeWorkflow([node]),
			),
		).toEqual([
			expect.objectContaining({ code: 'SWITCH_NO_OUTPUT_CONNECTIONS', severity: 'informational' }),
		]);
	});

	describe('chat_model_validation', () => {
		const savedCredentials = { openAiApi: { id: 'cred-1', name: 'My OpenAI' } };
		const chatModel = (
			parameters: NodeJSON['parameters'],
			credentials: NodeJSON['credentials'] = savedCredentials,
		) =>
			makeNode({
				id: 'cm-1',
				name: 'OpenAI Chat Model',
				type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				parameters,
				credentials,
			});
		const saved = makeWorkflow([chatModel({ model: 'gpt-4o-mini' })]);
		const chatModelWarning: ValidationWarning = {
			code: 'chat_model_validation',
			message: 'OpenAI Chat Model: "gpt-4o-mini" isn\'t available with the connected credential.',
			nodeName: 'OpenAI Chat Model',
			parameterPath: 'model',
			severity: 'error',
		};
		const severityFor = (built: WorkflowJSON, authored?: WorkflowJSON) =>
			downgradeUnchangedNodeBlockers([chatModelWarning], built, saved, authored)[0].severity;

		it('downgrades the finding on an unchanged node', () => {
			const [result] = downgradeUnchangedNodeBlockers(
				[chatModelWarning],
				makeWorkflow([chatModel({ model: 'gpt-4o-mini' })]),
				saved,
			);
			expect(result.severity).toBe('informational');
			expect(result.message).toContain('pre-existing node issue; not blocking this edit');
		});

		it('downgrades the finding when the edit changes another parameter of the node', () => {
			const built = makeWorkflow([
				chatModel({ model: 'gpt-4o-mini', options: { temperature: 0.7 } }),
			]);
			expect(severityFor(built)).toBe('informational');
		});

		it('keeps the finding blocking when the edit changes the model', () => {
			expect(severityFor(makeWorkflow([chatModel({ model: 'gpt-5.4-mini' })]))).toBe('error');
		});

		it('keeps the finding blocking when the edit changes the credential', () => {
			const built = makeWorkflow([
				chatModel({ model: 'gpt-4o-mini' }, { openAiApi: { id: 'new-cred', name: 'New OpenAI' } }),
			]);
			expect(severityFor(built, built)).toBe('error');
		});

		it('downgrades the finding when only credential resolution changed the credential', () => {
			const authored = makeWorkflow([chatModel({ model: 'gpt-4o-mini' })]);
			const built = makeWorkflow([
				chatModel(
					{ model: 'gpt-4o-mini' },
					{ openAiApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true } },
				),
			]);
			expect(severityFor(built, authored)).toBe('informational');
		});

		describe('when the chat model feeds agents', () => {
			const agent = (id: string, name: string) =>
				makeNode({ id, name, type: '@n8n/n8n-nodes-langchain.agent', parameters: {} });
			const existingAgent = agent('agent-1', 'Support Agent');
			const newAgent = agent('agent-2', 'Triage Agent');
			const chatModelFeeds = (...agentNames: string[]): WorkflowJSON['connections'] => ({
				'OpenAI Chat Model': {
					ai_languageModel: [
						agentNames.map((node) => ({ node, type: 'ai_languageModel', index: 0 })),
					],
				},
			});
			const savedWithAgent = makeWorkflow(
				[chatModel({ model: 'gpt-4o-mini' }), existingAgent],
				chatModelFeeds('Support Agent'),
			);
			const severityAgainst = (built: WorkflowJSON) =>
				downgradeUnchangedNodeBlockers([chatModelWarning], built, savedWithAgent)[0].severity;

			it('keeps the finding blocking when the edit connects the chat model to a new agent', () => {
				const built = makeWorkflow(
					[chatModel({ model: 'gpt-4o-mini' }), existingAgent, newAgent],
					chatModelFeeds('Support Agent', 'Triage Agent'),
				);
				expect(severityAgainst(built)).toBe('error');
			});

			it('downgrades the finding when the edit adds a step after the agent', () => {
				const compose = makeComposeNode();
				const built = makeWorkflow([chatModel({ model: 'gpt-4o-mini' }), existingAgent, compose], {
					...chatModelFeeds('Support Agent'),
					'Support Agent': { main: [[{ node: 'Compose', type: 'main', index: 0 }]] },
				});
				expect(severityAgainst(built)).toBe('informational');
			});
		});

		it('keeps the finding blocking without a parameter path', () => {
			const built = makeWorkflow([chatModel({ model: 'gpt-4o-mini' })]);
			const [result] = downgradeUnchangedNodeBlockers(
				[{ ...chatModelWarning, parameterPath: undefined }],
				built,
				saved,
			);
			expect(result.severity).toBe('error');
		});
	});
});

describe('restoreAutoAttachedCredentials', () => {
	const savedCredentials = { openAiApi: { id: 'cred-1', name: 'My OpenAI' } };
	const gatewayCredentials = {
		openAiApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
	};
	const chatModel = (credentials: NodeJSON['credentials']) =>
		makeNode({
			id: 'cm-1',
			name: 'OpenAI Chat Model',
			type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
			parameters: { model: 'gpt-4o-mini', options: { temperature: 0.7 } },
			credentials,
		});
	const finding = (parameterPath: string): ValidationWarning => ({
		code: 'chat_model_validation',
		message: 'OpenAI Chat Model: finding',
		nodeName: 'OpenAI Chat Model',
		parameterPath,
		severity: 'error',
	});
	const restore = (parameterPath: string) => {
		const workflow = makeWorkflow([chatModel(gatewayCredentials)]);
		const authoredWorkflow = makeWorkflow([chatModel(savedCredentials)]);
		const savedWorkflow = makeWorkflow([chatModel(savedCredentials)]);
		const findings = [finding(parameterPath)];
		const restored = restoreAutoAttachedCredentials({
			workflow,
			authoredWorkflow,
			savedWorkflow,
			findings,
			downgraded: downgradeUnchangedNodeBlockers(
				findings,
				workflow,
				savedWorkflow,
				authoredWorkflow,
			),
		});
		return { restored, credentials: workflow.nodes[0].credentials };
	};

	it('gives back the saved credentials when the credential cannot reach the model', () => {
		expect(restore('model')).toEqual({
			restored: ['OpenAI Chat Model'],
			credentials: savedCredentials,
		});
	});

	it('keeps the attached credentials when the finding is about a parameter the model rejects', () => {
		expect(restore('options.temperature')).toEqual({
			restored: [],
			credentials: gatewayCredentials,
		});
	});
});

describe('findChangedNodeSettings', () => {
	const savedSettings: Array<[keyof NodeJSON, NodeJSON[keyof NodeJSON]]> = [
		['onError', 'continueRegularOutput'],
		['executeOnce', true],
		['retryOnFail', true],
		['maxTries', 5],
		['waitBetweenTries', 2000],
		['alwaysOutputData', true],
		['extendsCredential', 'gmailOAuth2'],
		['notes', 'Sends the weekly digest'],
		['notesInFlow', true],
		['webhookId', 'saved-webhook-id'],
	];

	it.each(savedSettings)('reports a node that dropped %s', (field, value) => {
		const saved = makeWorkflow([makeNode({ [field]: value })]);
		const built = makeWorkflow([makeNode()]);

		expect(findChangedNodeSettings(built, saved)).toEqual([
			{ nodeName: 'Send a message', settings: [{ field, saved: value, built: undefined }] },
		]);
		// Setup scope stays as it is: the node is still not a changed node.
		expect(computeChangedNodeNames(built, saved)).toEqual([]);
	});

	it('reports a setting whose value changed', () => {
		const saved = makeWorkflow([makeNode({ onError: 'continueRegularOutput' })]);
		const built = makeWorkflow([makeNode({ onError: 'stopWorkflow' })]);

		expect(findChangedNodeSettings(built, saved)).toEqual([
			{
				nodeName: 'Send a message',
				settings: [{ field: 'onError', saved: 'continueRegularOutput', built: 'stopWorkflow' }],
			},
		]);
	});

	it('treats a false boolean setting and an absent one as equal', () => {
		const saved = makeWorkflow([makeNode({ executeOnce: false, alwaysOutputData: false })]);
		const built = makeWorkflow([makeNode()]);

		expect(findChangedNodeSettings(built, saved)).toEqual([]);
	});

	it('returns no findings when every setting is kept', () => {
		const settings = Object.fromEntries(savedSettings);
		const saved = makeWorkflow([makeNode(settings)]);
		const built = makeWorkflow([makeNode(settings)]);

		expect(findChangedNodeSettings(built, saved)).toEqual([]);
	});

	it('ignores a node that matches no saved node by ID', () => {
		const saved = makeWorkflow([makeNode({ onError: 'continueRegularOutput' })]);
		const built = makeWorkflow([makeNode({ id: 'new-node' })]);

		expect(findChangedNodeSettings(built, saved)).toEqual([]);
	});
});
