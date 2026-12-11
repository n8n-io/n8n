import {
	canUseCompactSyntax,
	compactParameters,
	fixedTypeFactory,
	formatCompactNodeCall,
} from './compact-syntax';
import { generateWorkflowCode, type GenerateWorkflowCodeOptions } from './index';
import { parseWorkflowCode } from './parse-workflow-code';
import { registerNodeVersions, resetNodeVersions } from '../node-versions';
import type { NodeJSON, WorkflowJSON } from '../types/base';
import {
	getSchemaBaseDirs,
	setSchemaBaseDirs,
} from '../validation/node-parameter-schema/schema-validator';

type AiConnection =
	| 'ai_languageModel'
	| 'ai_tool'
	| 'ai_outputParser'
	| 'ai_memory'
	| 'ai_embedding'
	| 'ai_vectorStore';

function makeNode(
	name: string,
	type: string,
	typeVersion: number,
	extra: Partial<NodeJSON> = {},
): NodeJSON {
	return { id: `id-${name}`, name, type, typeVersion, position: [0, 0], parameters: {}, ...extra };
}

function main(...targets: Array<string | [node: string, index: number]>) {
	return targets.map((target) => {
		const [node, index] = typeof target === 'string' ? [target, 0] : target;
		return { node, type: 'main' as const, index };
	});
}

function ai(type: AiConnection, parent: string) {
	return { [type]: [[{ node: parent, type, index: 0 }]] };
}

function compact(
	workflow: WorkflowJSON,
	options: Omit<GenerateWorkflowCodeOptions, 'workflow' | 'syntax'> = {},
): string {
	return generateWorkflowCode({ workflow, syntax: 'compact', ...options });
}

/** The chained calls on the workflow: `.add(...)`, `.to(...)` and the lines that continue them. */
function wiring(code: string): string {
	return code.slice(code.indexOf('\n', code.lastIndexOf('export default ')));
}

/** Parse code and drop what differs on every run or between the two workflow() forms. */
function parseComparable(code: string) {
	const { id: _workflowId, ...json } = parseWorkflowCode(code);
	const nameById = new Map(json.nodes.map((node) => [node.id, node.name]));
	return {
		...json,
		nodes: json.nodes.map(({ id: _id, ...node }) => node),
		// Node ids are new on every parse, so compare the members of a group by name.
		nodeGroups: json.nodeGroups?.map((group) => ({
			...group,
			nodeIds: group.nodeIds.map((nodeId) => nameById.get(nodeId)),
		})),
	};
}

/** The compact code must build the same workflow as the object code. */
function expectSameWorkflowAsObjectSyntax(workflow: WorkflowJSON, compactCode: string) {
	const objectCode = generateWorkflowCode(workflow);
	expect(parseComparable(compactCode)).toEqual(parseComparable(objectCode));
}

const START = makeNode('Start', 'n8n-nodes-base.manualTrigger', 1);

const FILTER_OPTIONS = { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 };

const STATUS_CONDITION = {
	leftValue: '={{ $json.status }}',
	operator: { type: 'string', operation: 'equals' },
	rightValue: 'active',
};

describe('generateWorkflowCode with compact syntax', () => {
	let originalSchemaDirs: string[];

	beforeEach(() => {
		// No definition dirs: a version default can come from this test only.
		originalSchemaDirs = getSchemaBaseDirs();
		setSchemaBaseDirs([]);
		resetNodeVersions();
	});

	afterEach(() => {
		setSchemaBaseDirs(originalSchemaDirs);
		resetNodeVersions();
	});

	describe('default syntax', () => {
		const workflow: WorkflowJSON = {
			id: 'wf-1',
			name: 'My Workflow',
			nodes: [
				START,
				makeNode('Check', 'n8n-nodes-base.if', 2.2, {
					parameters: {
						conditions: {
							options: FILTER_OPTIONS,
							conditions: [STATUS_CONDITION],
							combinator: 'and',
						},
					},
				}),
				makeNode('Sheet', 'n8n-nodes-base.googleSheets', 4.5, {
					parameters: { documentId: { __rl: true, mode: 'id', value: 'abc' } },
				}),
			],
			connections: {
				Start: { main: [main('Check')] },
				Check: { main: [main('Sheet')] },
			},
		};

		it('keeps the object syntax when `syntax` is not set or is `object`', () => {
			const byDefault = generateWorkflowCode(workflow);

			expect(generateWorkflowCode({ workflow })).toBe(byDefault);
			expect(generateWorkflowCode({ workflow, syntax: 'object' })).toBe(byDefault);
			expect(byDefault).toContain("type: 'n8n-nodes-base.if',");
			expect(byDefault).toContain("const wf = workflow('wf-1', 'My Workflow');");
			expect(byDefault).toContain('export default wf\n');
		});

		it('never drops parameter fields in the object syntax', () => {
			const code = generateWorkflowCode({
				workflow,
				syntax: 'object',
				isLatestVersion: () => true,
			});

			expect(code).toContain(
				"options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }",
			);
			expect(code).toContain("combinator: 'and'");
			expect(code).toContain("documentId: { __rl: true, mode: 'id', value: 'abc' }");
			// `isLatestVersion` applies to the compact syntax only.
			expect(code).toContain('version: 2.2');
		});
	});

	describe('node calls', () => {
		const workflow: WorkflowJSON = {
			id: 'my-workflow',
			name: 'My Workflow',
			nodes: [
				START,
				makeNode('Fetch Data', 'n8n-nodes-base.httpRequest', 4.3, {
					parameters: { method: 'GET', url: 'https://x.io' },
					credentials: { httpHeaderAuth: { id: 'id1', name: 'API' } },
				}),
			],
			connections: { Start: { main: [main('Fetch Data')] } },
		};

		it('writes type, name, parameters and options as arguments', () => {
			const code = compact(workflow);

			expect(code).toBe(
				[
					"const start = trigger('manualTrigger', 'Start', {}, { version: 1 });",
					'',
					"const fetch_Data = node('httpRequest', 'Fetch Data', { method: 'GET', url: 'https://x.io' }, { version: 4.3, credentials: { httpHeaderAuth: newCredential('API', 'id1') } });",
					'',
					"export default workflow('My Workflow')",
					'  .add(start)',
					'  .to(fetch_Data)',
				].join('\n'),
			);
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});

		it('leaves out the version that `isLatestVersion` accepts, and then empty arguments', () => {
			const isLatestVersion = vi.fn(() => true);

			const code = compact(workflow, { isLatestVersion });

			expect(code).toContain("const start = trigger('manualTrigger', 'Start');");
			expect(code).toContain(
				"const fetch_Data = node('httpRequest', 'Fetch Data', { method: 'GET', url: 'https://x.io' }, { credentials: { httpHeaderAuth: newCredential('API', 'id1') } });",
			);
			expect(code).not.toContain('version');
			// The callback gets the full node type and the version as a number.
			expect(isLatestVersion).toHaveBeenCalledWith('n8n-nodes-base.manualTrigger', 1);
			expect(isLatestVersion).toHaveBeenCalledWith('n8n-nodes-base.httpRequest', 4.3);

			registerNodeVersions({
				'n8n-nodes-base.manualTrigger': 1,
				'n8n-nodes-base.httpRequest': 4.3,
			});
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});

		it('keeps the version of a node that is not on the latest version', () => {
			const code = compact(workflow, {
				isLatestVersion: (type, version) =>
					type === 'n8n-nodes-base.httpRequest' && version === 4.3,
			});

			expect(code).toContain(
				"const start = trigger('manualTrigger', 'Start', {}, { version: 1 });",
			);
			expect(code).toContain(
				"node('httpRequest', 'Fetch Data', { method: 'GET', url: 'https://x.io' }, { credentials:",
			);
		});

		it('writes `{}` for empty parameters when options follow', () => {
			const code = compact({
				name: 'W',
				nodes: [makeNode('Nothing', 'n8n-nodes-base.noOp', 1, { executeOnce: true })],
				connections: {},
			});

			expect(code).toContain("node('noOp', 'Nothing', {}, { version: 1, executeOnce: true })");
		});

		it('shortens base and langchain node types and keeps other types', () => {
			const workflowWithTypes: WorkflowJSON = {
				name: 'W',
				nodes: [
					makeNode('Agent', '@n8n/n8n-nodes-langchain.agent', 3),
					makeNode('Custom', 'n8n-nodes-community.custom', 1),
					makeNode('Webhook', 'n8n-nodes-base.webhook', 2, { webhookId: 'hook-1' }),
				],
				connections: {},
			};

			const code = compact(workflowWithTypes);

			expect(code).toContain("node('langchain.agent', 'Agent', {}, { version: 3 })");
			expect(code).toContain("node('n8n-nodes-community.custom', 'Custom', {}, { version: 1 })");
			expect(code).toContain(
				"trigger('webhook', 'Webhook', {}, { version: 2, webhookId: 'hook-1' })",
			);
			expectSameWorkflowAsObjectSyntax(workflowWithTypes, code);
		});

		it('puts every other config key in the options, in a stable order', () => {
			const workflowWithOptions: WorkflowJSON = {
				name: 'W',
				nodes: [
					makeNode('Busy', 'n8n-nodes-base.httpRequest', 4.3, {
						parameters: { url: 'https://x.io' },
						credentials: { httpHeaderAuth: { id: 'id1', name: 'API' } },
						position: [100, 200],
						disabled: true,
						notes: "It's a note",
						notesInFlow: true,
						executeOnce: true,
						retryOnFail: true,
						maxTries: 3,
						waitBetweenTries: 1000,
						alwaysOutputData: true,
						onError: 'continueRegularOutput',
					}),
				],
				connections: {},
			};

			const code = compact(workflowWithOptions, { includeNodeIds: true });

			expect(code).toContain(
				"node('httpRequest', 'Busy', { url: 'https://x.io' }, { version: 4.3, id: 'id-Busy', credentials: { httpHeaderAuth: newCredential('API', 'id1') }, position: [100, 200], disabled: true, notes: 'It\\'s a note', notesInFlow: true, executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 1000, alwaysOutputData: true, onError: 'continueRegularOutput' })",
			);
			expectSameWorkflowAsObjectSyntax(workflowWithOptions, code);
		});

		it('escapes quotes in names and keeps multi-line parameters readable', () => {
			const workflowWithCode: WorkflowJSON = {
				name: "Bob's Flow",
				nodes: [
					makeNode("Bob's Code", 'n8n-nodes-base.code', 2, {
						parameters: { jsCode: 'const a = 1;\nreturn [{ json: { a } }];' },
					}),
				],
				connections: {},
			};

			const code = compact(workflowWithCode);

			expect(code).toBe(
				[
					"const bob_s_Code = node('code', 'Bob\\'s Code', {",
					'  jsCode: `const a = 1;',
					'return [{ json: { a } }];`',
					'}, { version: 2 });',
					'',
					"export default workflow('Bob\\'s Flow')",
					'  .add(bob_s_Code)',
				].join('\n'),
			);
			expectSameWorkflowAsObjectSyntax(workflowWithCode, code);
		});

		it('writes a node without a name as type, parameters and options', () => {
			const code = compact({
				name: 'W',
				nodes: [
					{ ...makeNode('', 'n8n-nodes-base.noOp', 1), name: undefined },
					{
						...makeNode('', 'n8n-nodes-base.set', 3.4, { parameters: { mode: 'raw' } }),
						name: undefined,
					},
				],
				connections: {},
			});

			expect(code).toContain("node('noOp', {}, { version: 1 })");
			expect(code).toContain("node('set', { mode: 'raw' }, { version: 3.4 })");
			expect(parseWorkflowCode(code).nodes.map((node) => node.type)).toEqual([
				'n8n-nodes-base.noOp',
				'n8n-nodes-base.set',
			]);
		});
	});

	describe('positions and ids', () => {
		const workflow: WorkflowJSON = {
			name: 'W',
			nodes: [
				makeNode('Start', 'n8n-nodes-base.manualTrigger', 1, { position: [10, 20] }),
				makeNode('Agent', '@n8n/n8n-nodes-langchain.agent', 3, { position: [200, 20] }),
				makeNode('Model', '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, { position: [200, 220] }),
			],
			connections: {
				Start: { main: [main('Agent')] },
				Model: ai('ai_languageModel', 'Agent'),
			},
		};

		it('writes positions by default and no ids', () => {
			const code = compact(workflow);

			expect(code).toContain(
				"trigger('manualTrigger', 'Start', {}, { version: 1, position: [10, 20] })",
			);
			expect(code).toContain(
				"languageModel('langchain.lmChatOpenAi', 'Model', {}, { version: 1.3, position: [200, 220] })",
			);
			expect(code).not.toContain('id:');
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});

		it('leaves positions out when `includePositions` is false', () => {
			const code = compact(workflow, { includePositions: false });

			expect(code).not.toContain('position');
			expect(code).toContain("trigger('manualTrigger', 'Start', {}, { version: 1 })");
		});

		it('writes the node ids after the version when `includeNodeIds` is on', () => {
			const code = compact(workflow, { includeNodeIds: true, includePositions: false });

			expect(code).toContain(
				"trigger('manualTrigger', 'Start', {}, { version: 1, id: 'id-Start' })",
			);
			expect(code).toContain(
				"languageModel('langchain.lmChatOpenAi', 'Model', {}, { version: 1.3, id: 'id-Model' })",
			);
			expect(
				parseWorkflowCode(code)
					.nodes.map((node) => node.id)
					.sort(),
			).toEqual(['id-Agent', 'id-Model', 'id-Start']);
		});

		it('writes positions, ids and nothing else when the versions are the latest', () => {
			const code = compact(workflow, {
				includeNodeIds: true,
				isLatestVersion: () => true,
			});

			expect(code).toContain(
				"trigger('manualTrigger', 'Start', {}, { id: 'id-Start', position: [10, 20] })",
			);
		});
	});

	describe('AI nodes', () => {
		const workflow: WorkflowJSON = {
			name: 'Agent Flow',
			nodes: [
				START,
				makeNode('Agent', '@n8n/n8n-nodes-langchain.agent', 3, {
					parameters: { text: '={{ $json.chatInput }}' },
					credentials: { someApi: { id: 'c9', name: 'Some' } },
				}),
				makeNode('OpenAI Model', '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, {
					parameters: { model: { __rl: true, mode: 'id', value: 'gpt-4.1-mini' } },
					credentials: { openAiApi: { id: 'c1', name: 'OpenAI' } },
				}),
				makeNode('Send Mail', 'n8n-nodes-base.gmailTool', 2.1, {
					parameters: { sendTo: { __rl: true, mode: 'id', value: 'a@b.c' } },
				}),
				makeNode('Calculator', '@n8n/n8n-nodes-langchain.toolCalculator', 1),
				makeNode('Parser', '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, {
					parameters: { schemaType: 'manual' },
				}),
				makeNode('Memory', '@n8n/n8n-nodes-langchain.memoryBufferWindow', 1.3),
			],
			connections: {
				Start: { main: [main('Agent')] },
				'OpenAI Model': ai('ai_languageModel', 'Agent'),
				'Send Mail': ai('ai_tool', 'Agent'),
				Calculator: ai('ai_tool', 'Agent'),
				Parser: ai('ai_outputParser', 'Agent'),
				Memory: ai('ai_memory', 'Agent'),
			},
		};

		it('writes subnodes with their factories and attaches them in the options', () => {
			const code = compact(workflow);

			expect(code).toContain(
				"const openAI_Model = languageModel('langchain.lmChatOpenAi', 'OpenAI Model', { model: { mode: 'id', value: 'gpt-4.1-mini' } }, { version: 1.3, credentials: { openAiApi: newCredential('OpenAI', 'c1') } });",
			);
			expect(code).toContain(
				"const send_Mail = tool('gmailTool', 'Send Mail', { sendTo: { mode: 'id', value: 'a@b.c' } }, { version: 2.1 });",
			);
			expect(code).toContain(
				"const calculator = tool('langchain.toolCalculator', 'Calculator', {}, { version: 1 });",
			);
			expect(code).toContain(
				"const parser = outputParser('langchain.outputParserStructured', 'Parser', { schemaType: 'manual' }, { version: 1.3 });",
			);
			expect(code).toContain(
				"const memory_node = memory('langchain.memoryBufferWindow', 'Memory', {}, { version: 1.3 });",
			);
			expect(code).toContain(
				"const agent = node('langchain.agent', 'Agent', { text: expr('{{ $json.chatInput }}') }, { version: 3, credentials: { someApi: newCredential('Some', 'c9') }, subnodes: { model: openAI_Model, tools: [send_Mail, calculator], outputParser: parser, memory: memory_node } });",
			);
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});

		it('builds the resource locator flag again for nodes and subnodes', () => {
			const parsed = parseWorkflowCode(compact(workflow));
			const parametersOf = (name: string) =>
				parsed.nodes.find((node) => node.name === name)?.parameters;

			expect(parametersOf('OpenAI Model')).toEqual({
				model: { __rl: true, mode: 'id', value: 'gpt-4.1-mini' },
			});
			expect(parametersOf('Send Mail')).toEqual({
				sendTo: { __rl: true, mode: 'id', value: 'a@b.c' },
			});
			expect(parsed.connections['OpenAI Model']).toEqual(ai('ai_languageModel', 'Agent'));
		});

		it('always writes the name of a subnode, also the default name', () => {
			const workflowWithDefaultName: WorkflowJSON = {
				name: 'W',
				nodes: [
					makeNode('Agent', '@n8n/n8n-nodes-langchain.agent', 3),
					makeNode('Lm Chat Open AI', '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3),
				],
				connections: { 'Lm Chat Open AI': ai('ai_languageModel', 'Agent') },
			};

			// The object syntax leaves a default name out.
			expect(generateWorkflowCode(workflowWithDefaultName)).not.toContain(
				"name: 'Lm Chat Open AI'",
			);
			expect(compact(workflowWithDefaultName)).toContain(
				"languageModel('langchain.lmChatOpenAi', 'Lm Chat Open AI', {}, { version: 1.3 })",
			);
		});

		it('writes nested subnodes', () => {
			const workflowWithNestedSubnodes: WorkflowJSON = {
				name: 'W',
				nodes: [
					makeNode('Agent', '@n8n/n8n-nodes-langchain.agent', 3),
					makeNode('Store', '@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.3, {
						parameters: { mode: 'retrieve-as-tool' },
					}),
					makeNode('Embeddings', '@n8n/n8n-nodes-langchain.embeddingsOpenAi', 1.2),
				],
				connections: {
					Store: ai('ai_tool', 'Agent'),
					Embeddings: ai('ai_embedding', 'Store'),
				},
			};

			const code = compact(workflowWithNestedSubnodes);

			expect(code).toContain(
				"const embeddings_node = embedding('langchain.embeddingsOpenAi', 'Embeddings', {}, { version: 1.2 });",
			);
			expect(code).toContain(
				"= tool('langchain.vectorStoreInMemory', 'Store', { mode: 'retrieve-as-tool' }, { version: 1.3, subnodes: { embedding: embeddings_node } });",
			);
			expectSameWorkflowAsObjectSyntax(workflowWithNestedSubnodes, code);
		});
	});

	describe('IF', () => {
		const workflow: WorkflowJSON = {
			id: 'wf-if',
			name: 'IF Flow',
			nodes: [
				START,
				makeNode('Check Valid', 'n8n-nodes-base.if', 2.2, {
					parameters: {
						conditions: {
							options: FILTER_OPTIONS,
							conditions: [
								STATUS_CONDITION,
								{
									leftValue: '={{ $json.email }}',
									rightValue: '',
									operator: { type: 'string', operation: 'notEmpty', singleValue: true },
								},
							],
							combinator: 'and',
						},
					},
				}),
				makeNode('Yes', 'n8n-nodes-base.noOp', 1),
				makeNode('No', 'n8n-nodes-base.noOp', 1),
			],
			connections: {
				Start: { main: [main('Check Valid')] },
				'Check Valid': { main: [main('Yes'), main('No')] },
			},
		};

		it('writes ifElse() with the bare conditions array and keeps the wiring', () => {
			const code = compact(workflow);

			expect(code).toContain(
				"const check_Valid = ifElse('Check Valid', { conditions: [{ leftValue: expr('{{ $json.status }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'active' }, { leftValue: expr('{{ $json.email }}'), rightValue: '', operator: { type: 'string', operation: 'notEmpty' } }] }, { version: 2.2 });",
			);
			expect(code).toContain('  .to(check_Valid.onTrue(yes).onFalse(no))');
			expect(wiring(code)).toBe(wiring(generateWorkflowCode(workflow)));
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});

		it('builds the dropped filter fields again', () => {
			const parsed = parseWorkflowCode(compact(workflow));

			expect(parsed.nodes.find((node) => node.name === 'Check Valid')?.parameters).toEqual(
				workflow.nodes[1].parameters,
			);
		});

		it('keeps filter options that are not the default, the `or` combinator and other flags', () => {
			const looseOptions = { ...FILTER_OPTIONS, typeValidation: 'loose' };
			const unusual = [
				{
					leftValue: '={{ $json.a }}',
					rightValue: 'x',
					operator: { type: 'string', operation: 'exists', singleValue: true },
				},
			];
			const code = compact({
				name: 'W',
				nodes: [
					makeNode('Loose', 'n8n-nodes-base.if', 2.2, {
						parameters: {
							conditions: {
								options: looseOptions,
								conditions: [STATUS_CONDITION],
								combinator: 'and',
							},
						},
					}),
					makeNode('Any', 'n8n-nodes-base.filter', 2.2, {
						parameters: {
							conditions: {
								options: FILTER_OPTIONS,
								conditions: [STATUS_CONDITION],
								combinator: 'or',
							},
						},
					}),
					makeNode('Unusual', 'n8n-nodes-base.if', 2.2, {
						parameters: {
							conditions: { options: FILTER_OPTIONS, conditions: unusual, combinator: 'and' },
						},
					}),
					makeNode('Old', 'n8n-nodes-base.if', 1, {
						parameters: {
							conditions: { dateTime: [{ value1: '={{ $json.a }}', value2: 'x' }] },
							combineOperation: 'any',
						},
					}),
				],
				connections: {},
			});

			expect(code).toContain(
				"ifElse('Loose', { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, conditions: [",
			);
			expect(code).toContain("node('filter', 'Any', { conditions: { conditions: [");
			expect(code).toContain("], combinator: 'or' } }, { version: 2.2 })");
			// The SDK does not add `singleValue` when a right value is set, so the flag stays.
			expect(code).toContain(
				"operator: { type: 'string', operation: 'exists', singleValue: true }",
			);
			expect(code).toContain(
				"ifElse('Old', { conditions: { dateTime: [{ value1: expr('{{ $json.a }}'), value2: 'x' }] }, combineOperation: 'any' }, { version: 1 })",
			);
		});
	});

	describe('Switch and Merge', () => {
		const rule = (value: number, combinator: string) => ({
			conditions: {
				options: FILTER_OPTIONS,
				conditions: [
					{
						leftValue: '={{ $json.a }}',
						rightValue: value,
						operator: { type: 'number', operation: 'equals' },
					},
				],
				combinator,
			},
		});
		const workflow: WorkflowJSON = {
			id: 'wf-1',
			name: 'Switch',
			nodes: [
				START,
				makeNode('Route', 'n8n-nodes-base.switch', 3.2, {
					parameters: { rules: { values: [rule(1, 'and'), rule(2, 'or')] }, options: {} },
				}),
				makeNode('A', 'n8n-nodes-base.noOp', 1),
				makeNode('B', 'n8n-nodes-base.noOp', 1),
				makeNode('Combine', 'n8n-nodes-base.merge', 3.2, {
					parameters: { mode: 'combine' },
					position: [600, 0],
				}),
				makeNode('End', 'n8n-nodes-base.noOp', 1),
			],
			connections: {
				Start: { main: [main('Route')] },
				Route: { main: [main('A'), main('B')] },
				A: { main: [main('Combine')] },
				B: { main: [main(['Combine', 1])] },
				Combine: { main: [main('End')] },
			},
		};

		it('writes switchCase() and collapses the conditions of each rule', () => {
			const code = compact(workflow);

			expect(code).toContain(
				"const route = switchCase('Route', { rules: { values: [{ conditions: [{ leftValue: expr('{{ $json.a }}'), rightValue: 1, operator: { type: 'number', operation: 'equals' } }] }, { conditions: { conditions: [{ leftValue: expr('{{ $json.a }}'), rightValue: 2, operator: { type: 'number', operation: 'equals' } }], combinator: 'or' } }] }, options: {} }, { version: 3.2 });",
			);
			expect(code).toContain('  .to(route.onCase(0, a).onCase(1, b))');
		});

		it('writes merge() and keeps the `.input(n)` wiring', () => {
			const code = compact(workflow);

			expect(code).toContain(
				"const combine = merge('Combine', { mode: 'combine' }, { version: 3.2, position: [600, 0] });",
			);
			expect(code).toContain('  .add(a.to(combine.input(0)))');
			expect(code).toContain('  .add(b.to(combine.input(1)))');
			expect(wiring(code)).toBe(wiring(generateWorkflowCode(workflow)));
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});

		it('writes merge() without arguments when nothing is left', () => {
			const code = compact(
				{
					name: 'W',
					nodes: [{ ...makeNode('', 'n8n-nodes-base.merge', 3.2), name: undefined }],
					connections: {},
				},
				{ isLatestVersion: () => true },
			);

			expect(code).toContain('merge()');
		});

		it('leaves the rules of Switch v2 as they are', () => {
			const code = compact({
				name: 'W',
				nodes: [
					makeNode('Old Route', 'n8n-nodes-base.switch', 2, {
						parameters: { rules: { rules: [{ operation: 'equal', value2: 'x' }] } },
					}),
				],
				connections: {},
			});

			expect(code).toContain(
				"switchCase('Old Route', { rules: { rules: [{ operation: 'equal', value2: 'x' }] } }, { version: 2 })",
			);
		});
	});

	describe('Split In Batches', () => {
		const workflow: WorkflowJSON = {
			id: 'loop',
			name: 'Loop',
			nodes: [
				START,
				makeNode('Loop', 'n8n-nodes-base.splitInBatches', 3, { parameters: { batchSize: 10 } }),
				makeNode('Work', 'n8n-nodes-base.noOp', 1),
				makeNode('Done', 'n8n-nodes-base.noOp', 1),
			],
			connections: {
				Start: { main: [main('Loop')] },
				Loop: { main: [main('Done'), main('Work')] },
				Work: { main: [main('Loop')] },
			},
		};

		it('declares the loop node with node() and keeps the splitInBatches() wiring', () => {
			const code = compact(workflow);

			// `splitInBatches(loop)` and `nextBatch(loop)` take a node instance.
			expect(code).toContain(
				"const loop = node('splitInBatches', 'Loop', { batchSize: 10 }, { version: 3 });",
			);
			expect(code).toContain('  .to(splitInBatches(loop)');
			expect(code).toContain('    .to(nextBatch(loop)))');
			expect(code).toContain('  .onDone(done))');
			expect(wiring(code)).toBe(wiring(generateWorkflowCode(workflow)));
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});
	});

	describe('parameter shorthands', () => {
		it('writes the bare assignments array without the ids and types that the SDK fills in', () => {
			const workflow: WorkflowJSON = {
				name: 'W',
				nodes: [
					makeNode('Fields', 'n8n-nodes-base.set', 3.4, {
						parameters: {
							assignments: {
								assignments: [
									{ id: 'status', name: 'status', value: 'done', type: 'string' },
									{ id: 'b6a8e0f1-uuid', name: 'count', value: 3, type: 'number' },
									{ id: 'total', name: 'total', value: '={{ $json.a + 1 }}', type: 'number' },
								],
							},
							options: {},
						},
					}),
				],
				connections: {},
			};

			const code = compact(workflow);

			expect(code).toContain(
				"node('set', 'Fields', { assignments: [{ name: 'status', value: 'done' }, { id: 'b6a8e0f1-uuid', name: 'count', value: 3 }, { name: 'total', value: expr('{{ $json.a + 1 }}'), type: 'number' }], options: {} }, { version: 3.4 })",
			);
			expect(parseWorkflowCode(code).nodes[0].parameters).toEqual(workflow.nodes[0].parameters);
		});

		it('leaves the assignments of Set before v3.3 as they are', () => {
			const assignments = {
				assignments: [{ id: 'a', name: 'a', value: 'x', type: 'string' }],
			};

			const code = compact({
				name: 'W',
				nodes: [makeNode('Fields', 'n8n-nodes-base.set', 3.2, { parameters: { assignments } })],
				connections: {},
			});

			expect(code).toContain(
				"{ assignments: { assignments: [{ id: 'a', name: 'a', value: 'x', type: 'string' }] } }",
			);
		});

		it('drops `__rl: true` only where the serializer adds it again', () => {
			const workflow: WorkflowJSON = {
				name: 'W',
				nodes: [
					makeNode('Sheet', 'n8n-nodes-base.googleSheets', 4.5, {
						parameters: {
							documentId: { __rl: true, mode: 'list', value: 'doc', cachedResultName: 'Doc' },
							nested: { sheetName: { __rl: true, value: 'gid=0', mode: 'id' } },
							// Not a resource locator without the flag: `mode` is missing.
							partial: { __rl: true, value: 'x' },
							notTrue: { __rl: false, mode: 'id', value: 'x' },
							// The serializer does not flag a resource locator that is an array item.
							list: [{ __rl: true, mode: 'id', value: 'x' }],
						},
					}),
				],
				connections: {},
			};

			const code = compact(workflow);

			expect(code).toContain("documentId: { mode: 'list', value: 'doc', cachedResultName: 'Doc' }");
			expect(code).toContain("nested: { sheetName: { value: 'gid=0', mode: 'id' } }");
			expect(code).toContain("partial: { __rl: true, value: 'x' }");
			expect(code).toContain("notTrue: { __rl: false, mode: 'id', value: 'x' }");
			expect(code).toContain("list: [{ __rl: true, mode: 'id', value: 'x' }]");
			expect(parseWorkflowCode(code).nodes[0].parameters).toEqual(workflow.nodes[0].parameters);
		});
	});

	describe('workflow()', () => {
		const workflowWith = (extra: Partial<WorkflowJSON>): WorkflowJSON => ({
			name: 'My Workflow',
			nodes: [START],
			connections: {},
			...extra,
		});

		it('writes the short form when the workflow has no id', () => {
			const code = compact(workflowWith({}));

			expect(code).toContain("export default workflow('My Workflow')\n  .add(start)");
			expect(code).not.toContain('const wf');
			expect(parseWorkflowCode(code)).toMatchObject({ id: 'my-workflow', name: 'My Workflow' });
		});

		it('writes the short form when the short form derives the same id', () => {
			const code = compact(workflowWith({ id: 'my-workflow' }));

			expect(code).toContain("export default workflow('My Workflow')\n");
			expect(parseWorkflowCode(code).id).toBe('my-workflow');
		});

		it('keeps an id that the short form does not derive', () => {
			const code = compact(workflowWith({ id: 'aBc123XyZ' }));

			expect(code).toContain("export default workflow('aBc123XyZ', 'My Workflow')\n");
			expect(parseWorkflowCode(code)).toMatchObject({ id: 'aBc123XyZ', name: 'My Workflow' });
		});

		it('keeps the settings in both forms', () => {
			const settings = { executionOrder: 'v1' as const, timezone: 'Europe/Berlin' };
			const short = compact(workflowWith({ settings }));
			const long = compact(workflowWith({ id: 'aBc123XyZ', settings }));

			expect(short).toContain(
				"export default workflow('My Workflow', { executionOrder: 'v1', timezone: 'Europe/Berlin' })",
			);
			expect(long).toContain(
				"export default workflow('aBc123XyZ', 'My Workflow', { executionOrder: 'v1', timezone: 'Europe/Berlin' })",
			);
			expect(parseWorkflowCode(short).settings).toEqual(settings);
			expect(parseWorkflowCode(long).settings).toEqual(settings);
		});

		it('writes the short form for a name without letters or digits', () => {
			const code = compact(workflowWith({ name: '???', id: 'workflow' }));

			expect(code).toContain("export default workflow('???')\n");
			expect(parseWorkflowCode(code)).toMatchObject({ id: 'workflow', name: '???' });
		});

		it('writes an empty workflow', () => {
			expect(compact({ id: 'x1', name: 'Empty', nodes: [], connections: {} })).toBe(
				"export default workflow('x1', 'Empty')",
			);
		});
	});

	describe('other elements', () => {
		it('keeps sticky notes, node groups and error handlers as they are', () => {
			const workflow: WorkflowJSON = {
				id: 'wf-1',
				name: 'W',
				nodes: [
					START,
					makeNode('Risky', 'n8n-nodes-base.httpRequest', 4.3, {
						parameters: { url: 'https://x.io' },
						onError: 'continueErrorOutput',
						position: [200, 0],
					}),
					makeNode('Recover', 'n8n-nodes-base.noOp', 1, { position: [400, 100] }),
					makeNode('Note', 'n8n-nodes-base.stickyNote', 1, {
						parameters: { content: '## Hello', width: 300, height: 200 },
						position: [100, -50],
					}),
				],
				connections: {
					Start: { main: [main('Risky')] },
					Risky: { main: [[], main('Recover')] },
				},
				nodeGroups: [{ id: 'g1', name: 'Fetching', nodeIds: ['id-Risky', 'id-Recover'] }],
			};

			const code = compact(workflow);
			const objectCode = generateWorkflowCode(workflow);

			expect(code).toContain(
				"sticky('## Hello', [risky, recover], { name: 'Note', width: 300, height: 200, position: [100, -50] })",
			);
			expect(code).toContain('  .to(risky\n  .onError(recover))');
			expect(code).toContain(".group('Fetching', [risky, recover])");
			expect(wiring(code)).toBe(wiring(objectCode));
			expectSameWorkflowAsObjectSyntax(workflow, code);
		});

		it('writes the output sample and its comments in the options', () => {
			const workflow: WorkflowJSON = {
				name: 'W',
				nodes: [START, makeNode('Fetch', 'n8n-nodes-base.httpRequest', 4.3)],
				connections: { Start: { main: [main('Fetch')] } },
			};
			const executionSchema = [
				{
					nodeName: 'Fetch',
					schema: {
						type: 'object' as const,
						path: '',
						value: [{ type: 'string' as const, key: 'title', value: 'Hello', path: 'title' }],
					},
				},
			];

			const plain = compact(workflow, { executionSchema, valuesExcluded: false });
			const annotated = compact(workflow, {
				executionSchema,
				valuesExcluded: true,
				pinnedNodes: ['Fetch'],
			});

			expect(plain).toContain(
				"const fetch = node('httpRequest', 'Fetch', {}, { version: 4.3, output: [{ title: 'Hello' }] });",
			);
			expect(annotated).toContain(
				[
					"const fetch = node('httpRequest', 'Fetch', {}, {",
					'  version: 4.3,',
					'  // Output values redacted',
					'  // Data is pinned. User must unpin node for real data',
					"  output: [{ title: '' }]",
					'});',
				].join('\n'),
			);
			expect(parseWorkflowCode(annotated).nodes).toHaveLength(2);
			expect(parseWorkflowCode(plain).pinData).toEqual(
				parseWorkflowCode(
					generateWorkflowCode({ workflow, executionSchema, valuesExcluded: false }),
				).pinData,
			);
		});

		it('writes expression annotations and execution status comments', () => {
			const workflow: WorkflowJSON = {
				name: 'W',
				nodes: [
					START,
					makeNode('Fields', 'n8n-nodes-base.set', 3.4, {
						parameters: { options: {}, value: '={{ $json.name }}' },
					}),
				],
				connections: { Start: { main: [main('Fields')] } },
			};

			const code = compact(workflow, {
				expressionValues: {
					Fields: [{ expression: '={{ $json.name }}', resolvedValue: 'Ada' }],
				},
				executionData: {
					runData: {
						Fields: [
							{
								startTime: 0,
								executionTime: 1,
								executionIndex: 0,
								executionStatus: 'success',
								source: [],
							},
						],
					},
				},
			});

			expect(code).toContain(
				[
					'/**',
					' * @nodeExecutionStatus success',
					' */',
					"const fields = node('set', 'Fields', {",
					'  options: {},',
					'  /** @example "Ada" */',
					"  value: expr('{{ $json.name }}')",
					'}, { version: 3.4 });',
				].join('\n'),
			);
			expect(parseWorkflowCode(code).nodes[1].parameters).toEqual(workflow.nodes[1].parameters);
		});
	});

	describe('nodes that need the object form', () => {
		it('keeps options when a parameter is named `parameters`', () => {
			const workflow: WorkflowJSON = {
				name: 'W',
				nodes: [
					makeNode('Custom', 'n8n-nodes-community.custom', 1, {
						parameters: { parameters: { a: 1 }, other: true },
					}),
				],
				connections: {},
			};
			registerNodeVersions({ 'n8n-nodes-community.custom': 1 });

			// Without options, the factory would read the parameters as a node config.
			const code = compact(workflow, { isLatestVersion: () => true });

			expect(code).toContain(
				"node('n8n-nodes-community.custom', 'Custom', { parameters: { a: 1 }, other: true }, { version: 1 })",
			);
			expect(parseWorkflowCode(code).nodes[0].parameters).toEqual(workflow.nodes[0].parameters);
		});

		it('writes the object form for parameters that are not an object', () => {
			const code = compact({
				name: 'W',
				nodes: [
					makeNode('Odd', 'n8n-nodes-base.noOp', 1, {
						parameters: ['a'] as unknown as NodeJSON['parameters'],
					}),
					makeNode('Fine', 'n8n-nodes-base.noOp', 1),
				],
				connections: {},
			});

			expect(code).toContain("type: 'n8n-nodes-base.noOp'");
			expect(code).toContain("config: { name: 'Odd', parameters: ['a'] }");
			expect(code).toContain("node('noOp', 'Fine', {}, { version: 1 })");
		});

		it('writes the object form for a merge without a name whose parameters read as the object form', () => {
			const code = compact({
				name: 'W',
				nodes: [
					{
						...makeNode('', 'n8n-nodes-base.merge', 3.2, { parameters: { config: { a: 1 } } }),
						name: undefined,
					},
				],
				connections: {},
			});

			expect(code).toContain(
				'merge({\n  version: 3.2,\n  config: { parameters: { config: { a: 1 } } }\n})',
			);
			expect(parseWorkflowCode(code).nodes[0].parameters).toEqual({ config: { a: 1 } });
		});
	});
});

describe('compact syntax helpers', () => {
	describe('fixedTypeFactory', () => {
		it('knows the factories of IF, Switch and Merge', () => {
			expect(fixedTypeFactory('n8n-nodes-base.if')).toBe('ifElse');
			expect(fixedTypeFactory('n8n-nodes-base.switch')).toBe('switchCase');
			expect(fixedTypeFactory('n8n-nodes-base.merge')).toBe('merge');
		});

		it('has no factory for other types, also not for Split In Batches', () => {
			expect(fixedTypeFactory('n8n-nodes-base.splitInBatches')).toBeUndefined();
			expect(fixedTypeFactory('n8n-nodes-base.set')).toBeUndefined();
			expect(fixedTypeFactory('constructor')).toBeUndefined();
		});
	});

	describe('canUseCompactSyntax', () => {
		it('accepts object parameters and missing parameters', () => {
			expect(canUseCompactSyntax(makeNode('A', 'n8n-nodes-base.set', 3.4), false)).toBe(true);
			expect(
				canUseCompactSyntax(
					{ ...makeNode('A', 'n8n-nodes-base.set', 3.4), parameters: undefined },
					false,
				),
			).toBe(true);
		});

		it('rejects parameters that are not an object', () => {
			const withParameters = (parameters: unknown) =>
				({ ...makeNode('A', 'n8n-nodes-base.set', 3.4), parameters }) as NodeJSON;

			expect(canUseCompactSyntax(withParameters(['a']), false)).toBe(false);
			expect(canUseCompactSyntax(withParameters('text'), false)).toBe(false);
		});

		it('rejects a fixed-type node without a name when its parameters read as the object form', () => {
			const merge = (name: string | undefined, parameters: NodeJSON['parameters']) => ({
				...makeNode('', 'n8n-nodes-base.merge', 3.2, { parameters }),
				name,
			});

			expect(canUseCompactSyntax(merge(undefined, { config: {} }), true)).toBe(false);
			expect(canUseCompactSyntax(merge(undefined, { version: 2 }), true)).toBe(false);
			expect(canUseCompactSyntax(merge('Named', { config: {} }), true)).toBe(true);
			expect(canUseCompactSyntax(merge(undefined, { mode: 'combine' }), true)).toBe(true);
			expect(canUseCompactSyntax(merge(undefined, {}), true)).toBe(true);
			// A factory with a type argument reads the type first, so there is no doubt.
			expect(canUseCompactSyntax(merge(undefined, { config: {} }), false)).toBe(true);
		});
	});

	describe('compactParameters', () => {
		it('returns the parameters of other nodes unchanged', () => {
			const parameters = { url: 'https://x.io', options: { timeout: 10 }, list: [1, { a: null }] };

			expect(compactParameters('n8n-nodes-base.httpRequest', 4.3, parameters)).toEqual(parameters);
		});

		it('does not change the input', () => {
			const parameters = {
				documentId: { __rl: true, mode: 'id', value: 'abc' },
				conditions: { options: FILTER_OPTIONS, conditions: [STATUS_CONDITION], combinator: 'and' },
			};
			const before = JSON.stringify(parameters);

			compactParameters('n8n-nodes-base.if', 2.2, parameters);

			expect(JSON.stringify(parameters)).toBe(before);
		});

		it('combines the shorthands of a node with the resource locator flag', () => {
			expect(
				compactParameters('n8n-nodes-base.if', 2.2, {
					documentId: { __rl: true, mode: 'id', value: 'abc' },
					conditions: {
						options: FILTER_OPTIONS,
						conditions: [STATUS_CONDITION],
						combinator: 'and',
					},
				}),
			).toEqual({
				documentId: { mode: 'id', value: 'abc' },
				conditions: [STATUS_CONDITION],
			});
		});
	});

	describe('formatCompactNodeCall', () => {
		const call = {
			factory: 'node',
			fixedType: false,
			type: 'n8n-nodes-base.httpRequest',
			name: 'Fetch',
			version: 4.3,
			options: [],
			indent: 0,
		};

		it('writes the shortest call for each set of arguments', () => {
			const latest = () => true;

			expect(formatCompactNodeCall(call)).toBe(
				"node('httpRequest', 'Fetch', {}, { version: 4.3 })",
			);
			expect(formatCompactNodeCall({ ...call, isLatestVersion: latest })).toBe(
				"node('httpRequest', 'Fetch')",
			);
			expect(formatCompactNodeCall({ ...call, name: undefined, isLatestVersion: latest })).toBe(
				"node('httpRequest')",
			);
			expect(
				formatCompactNodeCall({
					...call,
					parameters: { url: 'x' },
					parametersCode: "{ url: 'x' }",
					isLatestVersion: latest,
				}),
			).toBe("node('httpRequest', 'Fetch', { url: 'x' })");
			expect(
				formatCompactNodeCall({ ...call, options: ['executeOnce: true'], isLatestVersion: latest }),
			).toBe("node('httpRequest', 'Fetch', {}, { executeOnce: true })");
		});

		it('leaves the type out for a factory with a fixed type', () => {
			expect(
				formatCompactNodeCall({
					...call,
					factory: 'ifElse',
					fixedType: true,
					type: 'n8n-nodes-base.if',
					name: 'Check',
					version: 2.2,
				}),
			).toBe("ifElse('Check', {}, { version: 2.2 })");
		});

		it('keeps the version when the parameters could be read as a node config', () => {
			const parameters = { parameters: { a: 1 } };
			const input = {
				...call,
				parameters,
				parametersCode: '{ parameters: { a: 1 } }',
				isLatestVersion: () => true,
			};

			expect(formatCompactNodeCall(input)).toBe(
				"node('httpRequest', 'Fetch', { parameters: { a: 1 } }, { version: 4.3 })",
			);
			// Other options already keep the options argument in place.
			expect(formatCompactNodeCall({ ...input, options: ['executeOnce: true'] })).toBe(
				"node('httpRequest', 'Fetch', { parameters: { a: 1 } }, { executeOnce: true })",
			);
		});

		it('puts each option on its own line when an option spans lines', () => {
			expect(
				formatCompactNodeCall({
					...call,
					indent: 1,
					options: ['executeOnce: true', '// A comment\n    output: [{ a: 1 }]'],
				}),
			).toBe(
				[
					"node('httpRequest', 'Fetch', {}, {",
					'    version: 4.3,',
					'    executeOnce: true,',
					'    // A comment',
					'    output: [{ a: 1 }]',
					'  })',
				].join('\n'),
			);
		});
	});
});
