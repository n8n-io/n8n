import {
	n,
	fields,
	when,
	cases,
	rl,
	cred,
	ph,
	ref,
	fromAi,
	workflow,
	resolveNodeSpec,
	formatNodeSpec,
	generateWorkflowCode,
	parseWorkflowCodeToBuilder,
	validateWorkflowBuilder,
	locateNodeDeclarations,
	type WorkflowJSON,
} from '../index';

describe('compact LLM-native SDK', () => {
	describe('resolveNodeSpec & formatNodeSpec', () => {
		it('resolves base, ai:, scoped, and discriminator specs', () => {
			expect(resolveNodeSpec('httpRequest@4.3')).toEqual({
				type: 'n8n-nodes-base.httpRequest',
				version: 4.3,
			});
			expect(resolveNodeSpec('httpRequest@4.3/POST')).toEqual({
				type: 'n8n-nodes-base.httpRequest',
				version: 4.3,
				defaultParams: { method: 'POST' },
			});
			expect(resolveNodeSpec('webhook@2.1/POST')).toEqual({
				type: 'n8n-nodes-base.webhook',
				version: 2.1,
				defaultParams: { httpMethod: 'POST' },
			});
			expect(resolveNodeSpec('slack@2.3/message:post')).toEqual({
				type: 'n8n-nodes-base.slack',
				version: 2.3,
				defaultParams: { resource: 'message', operation: 'post' },
			});
			expect(resolveNodeSpec('ai:agent@3.1')).toEqual({
				type: '@n8n/n8n-nodes-langchain.agent',
				version: 3.1,
			});
			expect(resolveNodeSpec('chatTrigger@1.4')).toEqual({
				type: '@n8n/n8n-nodes-langchain.chatTrigger',
				version: 1.4,
			});
			expect(resolveNodeSpec('emailSend@2.2/send')).toEqual({
				type: 'n8n-nodes-base.emailSend',
				version: 2.2,
				defaultParams: { operation: 'send' },
			});
			expect(resolveNodeSpec('code@2/runOnceForAllItems')).toEqual({
				type: 'n8n-nodes-base.code',
				version: 2,
				defaultParams: { mode: 'runOnceForAllItems' },
			});
			expect(resolveNodeSpec('@apify/n8n-nodes-apify.apify@1')).toEqual({
				type: '@apify/n8n-nodes-apify.apify',
				version: 1,
			});
		});

		it('formats node specs back to shortest canonical form', () => {
			expect(
				formatNodeSpec('n8n-nodes-base.slack', 2.3, { resource: 'message', operation: 'post' }),
			).toEqual({
				spec: 'slack@2.3/message:post',
				consumedKeys: ['resource', 'operation'],
			});
			expect(formatNodeSpec('n8n-nodes-base.httpRequest', 4.3, { method: 'GET' })).toEqual({
				spec: 'httpRequest@4.3/GET',
				consumedKeys: ['method'],
			});
			expect(formatNodeSpec('@n8n/n8n-nodes-langchain.agent', 3.1)).toEqual({
				spec: 'ai:agent@3.1',
				consumedKeys: [],
			});
		});
	});

	describe('n() unified factory', () => {
		it('auto-detects trigger nodes and expands creds + direct subnodes', () => {
			const trig = n('webhook@2.1/POST', 'Intake', { path: 'leads' });
			expect('isTrigger' in trig && trig.isTrigger).toBe(true);
			expect(trig.config.parameters).toEqual({ httpMethod: 'POST', path: 'leads' });

			const agent = n(
				'ai:agent@3.1',
				'Assistant',
				{ promptType: 'define', text: '={{ $json.msg }}' },
				{
					model: n(
						'ai:lmChatOpenAi@1.3',
						'OpenAI',
						{ model: rl('list', 'gpt-4.1-mini') },
						{ creds: { openAiApi: ['OpenAI', 'cred-1'] } },
					),
					tools: [
						n(
							'gmailTool@1',
							'send_email',
							{ sendTo: fromAi('to', 'Recipient') },
							{ creds: { gmailOAuth2: 'Gmail' } },
						),
					],
				},
			);

			const wf = workflow('Support Bot').to(trig).to(agent);
			const json = wf.toJSON();
			expect(json.id).toBe('support-bot');
			expect(json.name).toBe('Support Bot');
			expect(json.nodes).toHaveLength(4);
			const modelNode = json.nodes.find((nd) => nd.name === 'OpenAI');
			expect(modelNode?.credentials).toEqual({ openAiApi: { id: 'cred-1', name: 'OpenAI' } });
			expect(json.connections.OpenAI?.ai_languageModel?.[0]?.[0]?.node).toBe('Assistant');
			expect(json.connections.send_email?.ai_tool?.[0]?.[0]?.node).toBe('Assistant');
		});
	});

	describe('parameter shorthands: fields(), when(), cases()', () => {
		it('compiles fields() to canonical Set v3.4 parameters and passes validation', () => {
			const wf = workflow('Set Test')
				.to(n('manualTrigger@1', 'Start'))
				.to(
					n(
						'set@3.4',
						'Normalize',
						fields(
							{
								email: '={{ $json.email }}',
								score: ['={{ $json.score }}', 'number'],
								active: true,
								count: 5,
							},
							true,
						),
					),
				);

			const validation = wf.validate();
			expect(validation.errors).toEqual([]);
			const setNode = wf.toJSON().nodes.find((nd) => nd.name === 'Normalize');
			expect(setNode?.parameters).toEqual({
				mode: 'manual',
				includeOtherFields: true,
				assignments: {
					assignments: [
						{ id: 'email', name: 'email', value: '={{ $json.email }}', type: 'string' },
						{ id: 'score', name: 'score', value: '={{ $json.score }}', type: 'number' },
						{ id: 'active', name: 'active', value: true, type: 'boolean' },
						{ id: 'count', name: 'count', value: 5, type: 'number' },
					],
				},
			});
		});

		it('compiles when() and cases() cleanly and passes filterNodeValidator', () => {
			const wf = workflow('Routing Test')
				.to(n('manualTrigger@1', 'Start'))
				.to(n('if@2.2', 'Check Score', when('={{ $json.score }}', '>=', 80)))
				.onTrue(
					n(
						'switch@3.2',
						'Route Tier',
						cases(
							[
								['gold', '={{ $json.tier }}', 'eq', 'gold'],
								['silver', '={{ $json.tier }}', 'eq', 'silver'],
							],
							{ fallback: true },
						),
					).onCase!(0, n('noOp@1', 'Gold'))
						.onCase(1, n('noOp@1', 'Silver'))
						.onCase(2, n('noOp@1', 'Other')),
				)
				.onFalse(n('noOp@1', 'Low'));

			expect(cred('Team', 'id-1')).toMatchObject({
				__newCredential: true,
				name: 'Team',
				id: 'id-1',
			});

			const validation = wf.validate();
			expect(validation.errors).toEqual([]);
			const sw = wf.toJSON().nodes.find((nd) => nd.name === 'Route Tier');
			expect((sw?.parameters?.options as Record<string, unknown>)?.fallbackOutput).toBe('extra');
		});
	});

	describe('auto-looping SplitInBatches and string .group() members', () => {
		it('auto-loops .onEachBatch() linear body and resolves string group members', () => {
			const wf = workflow('Loop & Group')
				.to(n('manualTrigger@1', 'Start'))
				.to(n('httpRequest@4.3/GET', 'Fetch', { url: ph('API URL') }))
				.to(n('splitInBatches@3', 'Loop', { batchSize: 5 }))
				.onDone(n('noOp@1', 'Done'))
				.onEachBatch(n('httpRequest@4.3/POST', 'Process', { url: ref('Fetch', 'url') }))
				.group('Ingest', ['Fetch'], 'Fetches pending records');

			const json = wf.toJSON();
			expect(json.connections.Loop?.main?.[0]?.[0]?.node).toBe('Done');
			expect(json.connections.Loop?.main?.[1]?.[0]?.node).toBe('Process');
			expect(json.connections.Process?.main?.[0]?.[0]?.node).toBe('Loop');
			expect(json.nodeGroups).toHaveLength(1);
			expect(json.nodeGroups?.[0]?.name).toBe('Ingest');
			expect(json.nodeGroups?.[0]?.description).toBe('Fetches pending records');
			expect(json.nodeGroups?.[0]?.nodeIds).toHaveLength(1);
		});
	});

	describe('AST interpreter, imports, static array .join(), and locateNodeDeclarations', () => {
		it('parses full compact .workflow.ts code including import statements and static .join()', () => {
			const code = `import { workflow, n, fields, rl, cred } from '@n8n/workflow-sdk';

const prompt = ['Line 1', 'Line 2'].join('\\n');

export default workflow('Compact Parse')
  .to(n('manualTrigger@1', 'Start'))
  .to(n('set@3.4', 'Prepare', fields({ prompt })))
  .to(n('slack@2.3/message:post', 'Notify', { channel: rl('id', 'C1'), text: '={{ $json.prompt }}' }, { credentials: { slackApi: cred('Team') } }));
`;
			const builder = parseWorkflowCodeToBuilder(code);
			const result = validateWorkflowBuilder(builder, { lint: true, source: code });
			expect(result.valid).toBe(true);

			const json = builder.toJSON();
			expect(json.nodes).toHaveLength(3);
			const prep = json.nodes.find((nd) => nd.name === 'Prepare');
			expect(
				(prep?.parameters?.assignments as { assignments: Array<{ value: unknown }> })
					?.assignments?.[0]?.value,
			).toBe('Line 1\nLine 2');

			const locs = locateNodeDeclarations(code);
			expect(locs.map((l) => l.name)).toEqual(['Start', 'Prepare', 'Notify']);
		});

		it('supports const trigger = n(...) and .add(node.output(idx)).to(...) in interpreted code', () => {
			const code = `import { workflow, n } from '@n8n/workflow-sdk';

const trigger = n('chatTrigger@1.4', 'Chat');
const classify = n('textClassifier@1.1', 'Classify', { inputText: '={{ $json.chatInput }}' });

export default workflow('Classifier Flow')
  .to(trigger)
  .to(classify)
  .add(classify.output(0)).to(n('noOp@1', 'Cat A'))
  .add(classify.output(1)).to(n('noOp@1', 'Cat B'));
`;
			const json = parseWorkflowCodeToBuilder(code).toJSON();
			expect(json.nodes.find((nd) => nd.name === 'Chat')?.type).toBe(
				'@n8n/n8n-nodes-langchain.chatTrigger',
			);
			expect(json.connections.Classify?.main?.[0]?.[0]?.node).toBe('Cat A');
			expect(json.connections.Classify?.main?.[1]?.[0]?.node).toBe('Cat B');
		});

		it('roundtrips compact codegen cleanly on a multi-stage workflow', () => {
			const original: WorkflowJSON = {
				id: 'rt-test',
				name: 'RT Test',
				settings: { timezone: 'UTC' },
				nodes: [
					{
						id: 'a',
						name: 'Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2.1,
						position: [0, 0],
						parameters: { path: 'hook', httpMethod: 'POST' },
					},
					{
						id: 'b',
						name: 'Filter',
						type: 'n8n-nodes-base.filter',
						typeVersion: 2.2,
						position: [200, 0],
						parameters: {
							conditions: {
								options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
								conditions: [
									{
										id: 'c0',
										leftValue: '={{ $json.ok }}',
										operator: { type: 'boolean', operation: 'true', singleValue: true },
									},
								],
								combinator: 'and',
							},
						},
					},
				],
				connections: {
					Webhook: { main: [[{ node: 'Filter', type: 'main', index: 0 }]] },
				},
			};

			const code = generateWorkflowCode({ workflow: original, includePositions: false });
			expect(code).toContain("n('webhook@2.1/POST'");
			expect(code).toContain('when(');
			const parsed = parseWorkflowCodeToBuilder(code).toJSON();
			expect(parsed.nodes.map((nd) => nd.name)).toEqual(['Webhook', 'Filter']);
			expect(parsed.connections.Webhook?.main?.[0]?.[0]?.node).toBe('Filter');
		});
	});
});
