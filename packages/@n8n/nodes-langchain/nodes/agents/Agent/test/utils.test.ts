import { ExecuteContext, SupplyDataContext } from 'n8n-core';
import { NodeOperationError, Workflow } from 'n8n-workflow';
import type { IExecuteFunctions, INode, INodeTypes, ISupplyDataFunctions } from 'n8n-workflow';

import { Agent } from '../Agent.node';
import { isExecuteFunctions } from '../agents/utils';
import { assertToolsAgentMode, getInputs } from '../utils';

describe('assertToolsAgentMode', () => {
	const createContext = (parameters: INode['parameters'], typeVersion = 1.6) =>
		({
			getNode: () => ({
				id: 'test-node',
				name: 'AI Agent',
				type: '@n8n/n8n-nodes-langchain.agent',
				typeVersion,
				position: [0, 0],
				parameters,
			}),
		}) as unknown as IExecuteFunctions;

	it('should not throw when the agent parameter is unset from version 1.6 onwards', () => {
		expect(() => assertToolsAgentMode(createContext({}))).not.toThrow();
		expect(() => assertToolsAgentMode(createContext({ agent: '' }))).not.toThrow();
	});

	it('should throw when the agent parameter is unset up to version 1.5', () => {
		expect(() => assertToolsAgentMode(createContext({}, 1.5))).toThrow(
			'The "Conversational Agent" mode is no longer available',
		);
		expect(() => assertToolsAgentMode(createContext({ agent: '' }, 1.5))).toThrow(
			'The "Conversational Agent" mode is no longer available',
		);
	});

	it('should not throw for the tools agent', () => {
		expect(() => assertToolsAgentMode(createContext({ agent: 'toolsAgent' }))).not.toThrow();
	});

	it('should not throw for versions 2 and above', () => {
		expect(() => assertToolsAgentMode(createContext({}, 2.2))).not.toThrow();
	});

	it.each([
		['conversationalAgent', 'Conversational Agent'],
		['openAiFunctionsAgent', 'OpenAI Functions Agent'],
		['planAndExecuteAgent', 'Plan and Execute Agent'],
		['reActAgent', 'ReAct Agent'],
		['sqlAgent', 'SQL Agent'],
	])('should throw for the %s mode', (agent, displayName) => {
		const context = createContext({ agent });

		expect(() => assertToolsAgentMode(context)).toThrow(NodeOperationError);
		expect(() => assertToolsAgentMode(context)).toThrow(
			`The "${displayName}" mode is no longer available`,
		);
	});
});

describe('AgentV2 legacy mode preservation', () => {
	const agentType = new Agent();
	const nodeTypes = {
		getByNameAndVersion: (_name: string, version?: number) => agentType.getNodeType(version),
	} as unknown as INodeTypes;

	const buildWorkflowNode = (typeVersion: number, parameters: INode['parameters']) => {
		const workflow = new Workflow({
			id: 'test-workflow',
			nodes: [
				{
					id: 'test-node',
					name: 'AI Agent',
					type: '@n8n/n8n-nodes-langchain.agent',
					typeVersion,
					position: [0, 0],
					parameters,
				},
			],
			connections: {},
			active: false,
			nodeTypes,
		});

		return workflow.nodes['AI Agent'];
	};

	it.each([
		[1.3, 'reActAgent', 'ReAct Agent'],
		[1.5, 'openAiFunctionsAgent', 'OpenAI Functions Agent'],
		[1.6, 'reActAgent', 'ReAct Agent'],
		[1.7, 'sqlAgent', 'SQL Agent'],
		[1.7, 'planAndExecuteAgent', 'Plan and Execute Agent'],
		[1.9, 'conversationalAgent', 'Conversational Agent'],
	])(
		'preserves %s mode "%s" through Workflow parameter normalization and throws %s',
		(typeVersion, agent, displayName) => {
			const normalizedNode = buildWorkflowNode(typeVersion, { agent });

			expect(normalizedNode.parameters.agent).toBe(agent);
			expect(() =>
				assertToolsAgentMode({ getNode: () => normalizedNode } as unknown as IExecuteFunctions),
			).toThrow(`The "${displayName}" mode is no longer available`);
		},
	);

	it('allows v1.6+ Tools Agent workflows without a saved agent parameter', () => {
		const normalizedNode = buildWorkflowNode(1.7, {});

		expect(() =>
			assertToolsAgentMode({ getNode: () => normalizedNode } as unknown as IExecuteFunctions),
		).not.toThrow();
	});

	it('does not add the legacy agent parameter to v2.0+ nodes', () => {
		const normalizedNode = buildWorkflowNode(2, {});

		expect(normalizedNode.parameters).not.toHaveProperty('agent');
	});
});

describe('getInputs', () => {
	it('should include all inputs when no flags are set to false', () => {
		const inputs = getInputs(true, true, true);
		expect(inputs).toEqual([
			'main',
			{
				type: 'ai_languageModel',
				displayName: 'Chat Model',
				required: true,
				maxConnections: 1,
				filter: {
					excludedNodes: [
						'@n8n/n8n-nodes-langchain.lmCohere',
						'@n8n/n8n-nodes-langchain.lmOllama',
						'@n8n/n8n-nodes-langchain.lmOpenHuggingFaceInference',
					],
				},
			},
			{
				type: 'ai_languageModel',
				displayName: 'Fallback Model',
				required: true,
				maxConnections: 1,
				filter: {
					excludedNodes: [
						'@n8n/n8n-nodes-langchain.lmCohere',
						'@n8n/n8n-nodes-langchain.lmOllama',
						'@n8n/n8n-nodes-langchain.lmOpenHuggingFaceInference',
					],
				},
			},
			{
				type: 'ai_memory',
				displayName: 'Memory',
				maxConnections: 1,
			},
			{
				type: 'ai_tool',
				displayName: 'Tool',
			},
			{
				type: 'ai_outputParser',
				displayName: 'Output Parser',
				maxConnections: 1,
			},
		]);
	});

	it('should exclude Output Parser when hasOutputParser is false', () => {
		const inputs = getInputs(true, false, true);
		expect(inputs).toEqual([
			'main',
			{
				type: 'ai_languageModel',
				displayName: 'Chat Model',
				required: true,
				maxConnections: 1,
				filter: {
					excludedNodes: [
						'@n8n/n8n-nodes-langchain.lmCohere',
						'@n8n/n8n-nodes-langchain.lmOllama',
						'@n8n/n8n-nodes-langchain.lmOpenHuggingFaceInference',
					],
				},
			},
			{
				type: 'ai_languageModel',
				displayName: 'Fallback Model',
				required: true,
				maxConnections: 1,
				filter: {
					excludedNodes: [
						'@n8n/n8n-nodes-langchain.lmCohere',
						'@n8n/n8n-nodes-langchain.lmOllama',
						'@n8n/n8n-nodes-langchain.lmOpenHuggingFaceInference',
					],
				},
			},
			{
				type: 'ai_memory',
				displayName: 'Memory',
				maxConnections: 1,
			},
			{
				type: 'ai_tool',
				displayName: 'Tool',
			},
		]);
	});

	it('should exclude Fallback Model when needsFallback is false', () => {
		const inputs = getInputs(true, true, false);
		expect(inputs).toEqual([
			'main',
			{
				type: 'ai_languageModel',
				displayName: 'Chat Model',
				required: true,
				maxConnections: 1,
				filter: {
					excludedNodes: [
						'@n8n/n8n-nodes-langchain.lmCohere',
						'@n8n/n8n-nodes-langchain.lmOllama',
						'@n8n/n8n-nodes-langchain.lmOpenHuggingFaceInference',
					],
				},
			},
			{
				type: 'ai_memory',
				displayName: 'Memory',
				maxConnections: 1,
			},
			{
				type: 'ai_tool',
				displayName: 'Tool',
			},
			{
				type: 'ai_outputParser',
				displayName: 'Output Parser',
				maxConnections: 1,
			},
		]);
	});

	it('should include main input when hasMainInput is true', () => {
		const inputs = getInputs(true, true, true);
		expect(inputs[0]).toBe('main');
	});

	it('should exclude main input when hasMainInput is false', () => {
		const inputs = getInputs(false, true, true);
		expect(inputs).not.toContain('main');
	});

	it('should handle all flags set to false', () => {
		const inputs = getInputs(false, false, false);
		expect(inputs).toEqual([
			{
				type: 'ai_languageModel',
				displayName: 'Chat Model',
				required: true,
				maxConnections: 1,
				filter: {
					excludedNodes: [
						'@n8n/n8n-nodes-langchain.lmCohere',
						'@n8n/n8n-nodes-langchain.lmOllama',
						'@n8n/n8n-nodes-langchain.lmOpenHuggingFaceInference',
					],
				},
			},
			{
				type: 'ai_memory',
				displayName: 'Memory',
				maxConnections: 1,
			},
			{
				type: 'ai_tool',
				displayName: 'Tool',
			},
		]);
	});
});

describe('isExecuteFunctions', () => {
	// Asserted against the real context classes, not stand-ins: the predicate is duck-typed,
	// so it silently inverts if `cloneWith` is ever hoisted onto a shared base class. These
	// two cases fail if that happens. Constructing either class needs the whole execution
	// engine, so only the prototype chain (all `in` looks at) is built.

	it('should return false for a sub-node context', () => {
		const context = Object.create(SupplyDataContext.prototype) as ISupplyDataFunctions;

		expect(isExecuteFunctions(context)).toBe(false);
	});

	it('should return true for a top-level execute context', () => {
		const context = Object.create(ExecuteContext.prototype) as IExecuteFunctions;

		expect(isExecuteFunctions(context)).toBe(true);
	});
});
