import { parseWorkflowCode, parseWorkflowCodeToBuilder } from './parse-workflow-code';
import { registerNodeVersions, resetNodeVersions } from '../node-versions';
import type { WorkflowJSON } from '../types/base';
import {
	getSchemaBaseDirs,
	setSchemaBaseDirs,
} from '../validation/node-parameter-schema/schema-validator';

describe('parseWorkflowCodeToBuilder', () => {
	describe('SDK builder code', () => {
		it('should return a WorkflowBuilder from SDK workflow() calls', () => {
			const code = `export default workflow('test-id', 'My Workflow')
				.add(trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: {} }))
			`;

			const builder = parseWorkflowCodeToBuilder(code);

			expect(typeof builder.regenerateNodeIds).toBe('function');
			expect(typeof builder.validate).toBe('function');
			expect(typeof builder.toJSON).toBe('function');

			const json = builder.toJSON();
			expect(json.name).toBe('My Workflow');
			expect(json.nodes).toHaveLength(1);
		});

		it('should parse SDK code using nodeJson()', () => {
			const code = `
				const telegramTrigger = trigger({
					type: 'n8n-nodes-base.telegramTrigger',
					version: 1,
					config: { name: 'Telegram Trigger', parameters: {} }
				});
				const setChat = node({
					type: 'n8n-nodes-base.set',
					version: 3.4,
					config: {
						name: 'Set Chat',
						parameters: { chatId: nodeJson(telegramTrigger, 'message.chat.id') }
					}
				});
				export default workflow('test-id', 'My Workflow').add(telegramTrigger).to(setChat);
			`;

			const builder = parseWorkflowCodeToBuilder(code);
			const json = builder.toJSON();
			const setNode = json.nodes.find((node) => node.name === 'Set Chat');

			expect(setNode?.parameters?.chatId).toBe(
				"={{ $('Telegram Trigger').item.json.message.chat.id }}",
			);
		});
	});

	describe('plain object code (WorkflowJSON)', () => {
		it('should convert a plain object with nodes array into a WorkflowBuilder', () => {
			const code = `
				const myFlow = {
					name: 'TEST',
					nodes: [
						{
							id: 'sticky-test',
							name: 'Test Note',
							type: 'n8n-nodes-base.stickyNote',
							typeVersion: 1,
							position: [100, 100],
							parameters: { content: 'Hello', height: 200, width: 300, color: 3 }
						}
					],
					connections: {}
				};
				export default myFlow;
			`;

			const builder = parseWorkflowCodeToBuilder(code);

			expect(typeof builder.regenerateNodeIds).toBe('function');
			expect(typeof builder.validate).toBe('function');
			expect(typeof builder.toJSON).toBe('function');

			builder.regenerateNodeIds();
			const json = builder.toJSON();
			expect(json.name).toBe('TEST');
			expect(json.nodes).toHaveLength(1);
			expect(json.nodes[0].type).toBe('n8n-nodes-base.stickyNote');
		});

		it('should convert a directly exported object literal', () => {
			const code = `export default {
				name: 'Direct Export',
				nodes: [
					{
						id: 'node-1',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {}
					}
				],
				connections: {}
			}`;

			const builder = parseWorkflowCodeToBuilder(code);
			builder.regenerateNodeIds();

			const json = builder.toJSON();
			expect(json.name).toBe('Direct Export');
			expect(json.nodes).toHaveLength(1);
		});

		it('should handle a plain object with multiple nodes', () => {
			const code = `export default {
				name: 'Multi Node',
				nodes: [
					{
						id: 'trigger-1',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {}
					},
					{
						id: 'set-1',
						name: 'Set',
						type: 'n8n-nodes-base.set',
						typeVersion: 3.4,
						position: [200, 0],
						parameters: {}
					}
				],
				connections: {
					'Manual Trigger': {
						main: [[{ node: 'Set', type: 'main', index: 0 }]]
					}
				}
			}`;

			const builder = parseWorkflowCodeToBuilder(code);
			builder.regenerateNodeIds();

			const json = builder.toJSON();
			expect(json.nodes).toHaveLength(2);
			expect(json.connections).toBeDefined();
		});

		it('should handle a plain object with empty nodes array', () => {
			const code = "export default { name: 'Empty', nodes: [], connections: {} }";

			const builder = parseWorkflowCodeToBuilder(code);
			builder.regenerateNodeIds();

			const json = builder.toJSON();
			expect(json.name).toBe('Empty');
			expect(json.nodes).toHaveLength(0);
		});
	});

	describe('invalid exports', () => {
		it('should throw for a number export', () => {
			expect(() => parseWorkflowCodeToBuilder('export default 42')).toThrow(
				'Code must export a workflow built with the workflow() SDK function.',
			);
		});

		it('should throw for a string export', () => {
			expect(() => parseWorkflowCodeToBuilder("export default 'hello'")).toThrow(
				'Code must export a workflow built with the workflow() SDK function.',
			);
		});

		it('should throw for an object without nodes', () => {
			expect(() => parseWorkflowCodeToBuilder("export default { foo: 'bar' }")).toThrow(
				'Code must export a workflow built with the workflow() SDK function.',
			);
		});

		it('should throw for a boolean export', () => {
			expect(() => parseWorkflowCodeToBuilder('export default true')).toThrow(
				'Code must export a workflow built with the workflow() SDK function.',
			);
		});
	});

	describe('compact call form', () => {
		const versions = {
			'n8n-nodes-base.manualTrigger': 1,
			'n8n-nodes-base.httpRequest': 4.3,
			'n8n-nodes-base.if': 2.2,
			'n8n-nodes-base.set': 3.4,
			'n8n-nodes-base.slack': 2.3,
			'n8n-nodes-base.gmail': 2.1,
			'n8n-nodes-base.merge': 3.2,
			'n8n-nodes-base.switch': 3.2,
			'n8n-nodes-base.splitInBatches': 3,
			'n8n-nodes-base.noOp': 1,
			'@n8n/n8n-nodes-langchain.agent': 3,
			'@n8n/n8n-nodes-langchain.lmChatOpenAi': 1.3,
			'@n8n/n8n-nodes-langchain.outputParserStructured': 1.3,
		};
		let originalSchemaDirs: string[];

		beforeEach(() => {
			// The versions come from this test only, not from definition dirs.
			originalSchemaDirs = getSchemaBaseDirs();
			setSchemaBaseDirs([]);
			resetNodeVersions();
			registerNodeVersions(versions);
		});

		afterEach(() => {
			setSchemaBaseDirs(originalSchemaDirs);
			resetNodeVersions();
		});

		const nodeNamed = (json: WorkflowJSON, name: string) => {
			const found = json.nodes.find((node) => node.name === name);
			if (!found) throw new Error(`No node named "${name}"`);
			return found;
		};

		it('parses a linear chain with short types and default versions', () => {
			const code = `
				const start = trigger('manualTrigger', 'Start');
				const fetchData = node('httpRequest', 'Fetch Data', { method: 'GET', url: 'https://x.io' }, {
					credentials: { httpHeaderAuth: newCredential('API', 'id1') },
				});
				const notify = node('slack', 'Notify', { text: expr('{{ $json.title }}') }, { version: 2.2, executeOnce: true });
				export default workflow('My Workflow').add(start).to(fetchData).to(notify);
			`;

			const json = parseWorkflowCode(code);

			expect(json.id).toBe('my-workflow');
			expect(json.name).toBe('My Workflow');
			expect(
				json.nodes.map(({ name, type, typeVersion, parameters }) => ({
					name,
					type,
					typeVersion,
					parameters,
				})),
			).toEqual([
				{ name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, parameters: {} },
				{
					name: 'Fetch Data',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.3,
					parameters: { method: 'GET', url: 'https://x.io' },
				},
				{
					name: 'Notify',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.2,
					parameters: { text: '={{ $json.title }}' },
				},
			]);
			expect(nodeNamed(json, 'Fetch Data').credentials).toEqual({
				httpHeaderAuth: { id: 'id1', name: 'API' },
			});
			expect(nodeNamed(json, 'Notify').executeOnce).toBe(true);
			expect(json.connections).toEqual({
				Start: { main: [[{ node: 'Fetch Data', type: 'main', index: 0 }]] },
				'Fetch Data': { main: [[{ node: 'Notify', type: 'main', index: 0 }]] },
			});
		});

		it('parses the short workflow() form with settings', () => {
			const code = `
				export default workflow('Daily Report (EU)', { executionOrder: 'v1', timezone: 'Europe/Berlin' })
					.add(trigger('manualTrigger', 'Start'));
			`;

			const json = parseWorkflowCode(code);

			expect(json.id).toBe('daily-report-eu');
			expect(json.name).toBe('Daily Report (EU)');
			expect(json.settings).toEqual({ executionOrder: 'v1', timezone: 'Europe/Berlin' });
			expect(json.nodes).toHaveLength(1);
		});

		it('gives the same node ids on every parse of the short workflow() form', () => {
			const code = "export default workflow('My Workflow').add(trigger('manualTrigger', 'Start'));";

			const nodeIds = (json: WorkflowJSON) => json.nodes.map((node) => node.id);
			const builder = () => {
				const parsed = parseWorkflowCodeToBuilder(code);
				parsed.regenerateNodeIds();
				return parsed.toJSON();
			};

			expect(nodeIds(builder())).toEqual(nodeIds(builder()));
		});

		it('parses an IF node with a bare conditions array and both branches', () => {
			const code = `
				const start = trigger('manualTrigger', 'Start');
				const check = ifElse('Check Valid', {
					conditions: [
						{ leftValue: expr('{{ $json.status }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'active' },
						{ leftValue: expr('{{ $json.email }}'), operator: { type: 'string', operation: 'notEmpty' } },
					],
				});
				const yes = node('noOp', 'Yes');
				const no = node('noOp', 'No');
				export default workflow('IF Flow').add(start).to(check.onTrue(yes).onFalse(no));
			`;

			const json = parseWorkflowCode(code);
			const check = nodeNamed(json, 'Check Valid');

			expect(check.type).toBe('n8n-nodes-base.if');
			expect(check.typeVersion).toBe(2.2);
			expect(check.parameters).toEqual({
				conditions: {
					options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
					conditions: [
						{
							leftValue: '={{ $json.status }}',
							operator: { type: 'string', operation: 'equals' },
							rightValue: 'active',
						},
						{
							leftValue: '={{ $json.email }}',
							operator: { type: 'string', operation: 'notEmpty', singleValue: true },
						},
					],
					combinator: 'and',
				},
			});
			expect(json.connections['Check Valid']).toEqual({
				main: [[{ node: 'Yes', type: 'main', index: 0 }], [{ node: 'No', type: 'main', index: 0 }]],
			});
		});

		it('parses a Set node with a bare assignments array without ids', () => {
			const code = `
				const fields = node('set', 'Fields', {
					assignments: [
						{ name: 'status', value: 'done' },
						{ name: 'count', value: 3 },
						{ name: 'total', value: expr('{{ $json.a + 1 }}'), type: 'number' },
					],
					options: {},
				});
				export default workflow('Set Flow').add(trigger('manualTrigger', 'Start')).to(fields);
			`;

			const fields = nodeNamed(parseWorkflowCode(code), 'Fields');

			expect(fields.typeVersion).toBe(3.4);
			expect(fields.parameters).toEqual({
				assignments: {
					assignments: [
						{ id: 'status', name: 'status', value: 'done', type: 'string' },
						{ id: 'count', name: 'count', value: 3, type: 'number' },
						{ id: 'total', name: 'total', value: '={{ $json.a + 1 }}', type: 'number' },
					],
				},
				options: {},
			});
		});

		it('parses an AI agent with subnodes', () => {
			const code = `
				const model = languageModel('langchain.lmChatOpenAi', 'OpenAI Model', { model: { mode: 'id', value: 'gpt-4.1-mini' } }, {
					credentials: { openAiApi: newCredential('OpenAI') },
				});
				const sendMail = tool('gmailTool', 'Send Mail', { sendTo: fromAi('to', 'The recipient') });
				const parser = outputParser('langchain.outputParserStructured', 'Parser', { schemaType: 'manual' });
				const agent = node('langchain.agent', 'Agent', { promptType: 'define', text: expr('{{ $json.chatInput }}') }, {
					subnodes: { model, tools: [sendMail], outputParser: parser },
				});
				export default workflow('Agent Flow').add(trigger('manualTrigger', 'Start')).to(agent);
			`;

			const json = parseWorkflowCode(code);

			expect(json.nodes.map((node) => [node.name, node.type, node.typeVersion])).toEqual(
				expect.arrayContaining([
					['Agent', '@n8n/n8n-nodes-langchain.agent', 3],
					['OpenAI Model', '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3],
					// A tool variant has the version of its base node.
					['Send Mail', 'n8n-nodes-base.gmailTool', 2.1],
					['Parser', '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3],
				]),
			);
			expect(json.nodes).toHaveLength(5);
			// The serializer marks the resource locator.
			expect(nodeNamed(json, 'OpenAI Model').parameters).toEqual({
				model: { __rl: true, mode: 'id', value: 'gpt-4.1-mini' },
			});
			expect(nodeNamed(json, 'Send Mail').parameters?.sendTo).toMatch(/^=\{\{ .*\$fromAI\('to'/);
			expect(json.connections['OpenAI Model']).toEqual({
				ai_languageModel: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]],
			});
			expect(json.connections['Send Mail']).toEqual({
				ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]],
			});
			expect(json.connections.Parser).toEqual({
				ai_outputParser: [[{ node: 'Agent', type: 'ai_outputParser', index: 0 }]],
			});
			expect(json.connections.Start).toEqual({
				main: [[{ node: 'Agent', type: 'main', index: 0 }]],
			});
		});

		it('parses Switch, Merge and Split In Batches in the compact form', () => {
			const code = `
				const start = trigger('manualTrigger', 'Start');
				const route = switchCase('Route', {
					rules: {
						rules: [
							{ conditions: [{ leftValue: expr('{{ $json.kind }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'a' }] },
							{ conditions: [{ leftValue: expr('{{ $json.kind }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'b' }] },
						],
					},
				});
				const a = node('noOp', 'A');
				const b = node('noOp', 'B');
				const combine = merge('Combine', { mode: 'append' });
				const loop = node('splitInBatches', 'Loop', { batchSize: 10 });
				const work = node('noOp', 'Work');
				export default workflow('Control Flow')
					.add(start)
					.to(route.onCase(0, a).onCase(1, b))
					.add(a.to(combine.input(0)))
					.add(b.to(combine.input(1)))
					.add(combine)
					.to(splitInBatches(loop).onEachBatch(work.to(nextBatch(loop))));
			`;

			const json = parseWorkflowCode(code);
			const rules = nodeNamed(json, 'Route').parameters?.rules as { values: unknown[] };

			expect(nodeNamed(json, 'Route').type).toBe('n8n-nodes-base.switch');
			// `rules.rules` is a slip for `rules.values` from Switch v3 on.
			expect(rules.values).toHaveLength(2);
			expect(rules.values[0]).toMatchObject({ conditions: { combinator: 'and' } });
			expect(nodeNamed(json, 'Combine')).toMatchObject({
				type: 'n8n-nodes-base.merge',
				typeVersion: 3.2,
				parameters: { mode: 'append' },
			});
			expect(json.connections.A).toEqual({ main: [[{ node: 'Combine', type: 'main', index: 0 }]] });
			expect(json.connections.B).toEqual({ main: [[{ node: 'Combine', type: 'main', index: 1 }]] });
			expect(json.connections.Combine).toEqual({
				main: [[{ node: 'Loop', type: 'main', index: 0 }]],
			});
			expect(json.connections.Loop).toEqual({
				main: [[], [{ node: 'Work', type: 'main', index: 0 }]],
			});
			expect(json.connections.Work).toEqual({ main: [[{ node: 'Loop', type: 'main', index: 0 }]] });
		});

		it('parses the compact form and the object form in the same file', () => {
			const code = `
				const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
				const next = node('noOp', 'Next', { parameters: { note: 'config in the parameters position' }, executeOnce: true });
				export default workflow('wf-id', 'Mixed').add(start).to(next);
			`;

			const json = parseWorkflowCode(code);

			expect(json.id).toBe('wf-id');
			expect(nodeNamed(json, 'Next')).toMatchObject({
				parameters: { note: 'config in the parameters position' },
				executeOnce: true,
			});
		});

		it('reports a clear error for an unknown node type without a version', () => {
			const code = "export default workflow('W').add(node('notARealNode', 'Oops'));";

			expect(() => parseWorkflowCode(code)).toThrow(
				"cannot find the default version of node type 'n8n-nodes-base.notARealNode'",
			);
		});

		it('reports a clear error for parameters that are not an object', () => {
			const code = "export default workflow('W').add(node('noOp', 'Oops', 'not parameters'));";

			expect(() => parseWorkflowCode(code)).toThrow(
				'node() parameters must be an object, but received string',
			);
		});
	});

	describe('resource limits', () => {
		it('should surface a resource-limit violation as a SyntaxError', () => {
			const doublings = 25;
			const lines = ['const a0 = [1];'];

			for (let i = 1; i <= doublings; i++) {
				lines.push(`const a${i} = [...a${i - 1}, ...a${i - 1}];`);
			}

			lines.push(`export default a${doublings};`);
			const code = lines.join('\n');

			// Match the specific message, not just SyntaxError: exporting a bare
			// array is also invalid on its own (wrong export type), so asserting
			// only the error class would pass even if the resource limit were
			// never enforced.
			expect(() => parseWorkflowCodeToBuilder(code)).toThrow(/too much data/);
		});
	});
});
