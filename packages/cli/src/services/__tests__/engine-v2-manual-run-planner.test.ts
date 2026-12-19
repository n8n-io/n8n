import { NotImplementedError } from '@n8n/errors';
import { V1WorkflowConverter } from '@n8n/node-engine-compatibility';
import type {
	IConnections,
	IDataObject,
	INode,
	INodeExecutionData,
	INodeType,
	IPinData,
	IRunData,
	ITaskData,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { NodeTypes } from '@/node-types';
import { EngineV2ManualRunPlanner } from '@/services/engine-v2-manual-run-planner';

const node = (
	id: string,
	name: string,
	type = 'n8n-nodes-base.set',
	extra: Partial<INode> = {},
): INode => ({
	id,
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	...extra,
});

const TRIGGER = node('t-uuid', 'Trigger', 'n8n-nodes-base.manualTrigger');
const A = node('a-uuid', 'A');
const B = node('b-uuid', 'B');
const C = node('c-uuid', 'C');

/** Trigger -> A -> B -> C */
const chain = (...pairs: Array<[INode, INode]>): IConnections =>
	Object.fromEntries(
		pairs.map(([from, to]) => [
			from.name,
			{ main: [[{ node: to.name, type: NodeConnectionTypes.Main, index: 0 }]] },
		]),
	);

const CHAIN = chain([TRIGGER, A], [A, B], [B, C]);

function workflow(overrides: Partial<IWorkflowBase> = {}): IWorkflowBase {
	return {
		id: 'wf-1',
		name: 'Test',
		active: false,
		isArchived: false,
		nodes: [TRIGGER, A, B, C],
		connections: CHAIN,
		settings: { engineType: 'v2' },
		...overrides,
	} as IWorkflowBase;
}

const item = (json: IDataObject): INodeExecutionData => ({ json });

function taskData(
	items: INodeExecutionData[],
	slots?: { done: INodeExecutionData[]; loop: INodeExecutionData[] },
): ITaskData {
	return {
		startTime: 0,
		executionTime: 0,
		executionIndex: 0,
		source: [],
		data: { main: slots ? [slots.done, slots.loop] : [items] },
	};
}

/** Run data of a full run: one pass per node, each with one item naming the node. */
function fullRunData(...nodes: INode[]): IRunData {
	return Object.fromEntries(nodes.map((n) => [n.name, [taskData([item({ from: n.name })])]]));
}

function runData(
	overrides: Partial<IWorkflowExecutionDataProcess> = {},
): IWorkflowExecutionDataProcess {
	return {
		executionMode: 'manual',
		workflowData: workflow(),
		...overrides,
	};
}

const nodeNames = (plan: { workflow: IWorkflowBase }) => plan.workflow.nodes.map((n) => n.name);

const AGENT = node('agent-uuid', 'Agent', '@n8n/n8n-nodes-langchain.agent');
const TOOL = node('tool-uuid', 'Tool', 'n8n-nodes-base.httpRequestTool');
const MODEL = node('model-uuid', 'Model', '@n8n/n8n-nodes-langchain.lmChatOpenAi');

/** Trigger -> Agent -> A, with Tool on the agent's ai_tool input and Model on its ai_languageModel input. */
function agentWorkflow(extraNodes: INode[] = []): IWorkflowBase {
	const subNode = (from: INode, type: 'ai_tool' | 'ai_languageModel') => ({
		[from.name]: { [type]: [[{ node: AGENT.name, type, index: 0 }]] },
	});
	return workflow({
		nodes: [TRIGGER, AGENT, A, TOOL, MODEL, ...extraNodes],
		connections: {
			...chain([TRIGGER, AGENT], [AGENT, A]),
			...subNode(TOOL, NodeConnectionTypes.AiTool),
			...subNode(MODEL, NodeConnectionTypes.AiLanguageModel),
			...Object.assign({}, ...extraNodes.map((n) => subNode(n, NodeConnectionTypes.AiTool))),
		},
	});
}

const convert = (plan: { workflow: IWorkflowBase; triggerName: string }) =>
	new V1WorkflowConverter().convert(plan.workflow, plan.triggerName, {
		allowNonTriggerRoot: true,
	});

describe('EngineV2ManualRunPlanner', () => {
	const nodeTypes = mock<NodeTypes>();
	let planner: EngineV2ManualRunPlanner;

	beforeEach(() => {
		// Trigger detection reads the node type group; parameters stay as given.
		nodeTypes.getByNameAndVersion.mockImplementation((type) =>
			mock<INodeType>({
				description: { group: type.endsWith('Trigger') ? ['trigger'] : [], properties: [] },
			}),
		);
		planner = new EngineV2ManualRunPlanner(nodeTypes);
	});

	describe('applies', () => {
		it('is false for a full manual run from the trigger', () => {
			expect(planner.applies(runData({ triggerToStartFrom: { name: TRIGGER.name } }))).toBe(false);
		});

		it('is false when only the trigger is pinned', () => {
			const pinData: IPinData = { [TRIGGER.name]: [item({ pinned: true })] };
			expect(
				planner.applies(runData({ triggerToStartFrom: { name: TRIGGER.name }, pinData })),
			).toBe(false);
		});

		it.each([
			{ name: 'run data', data: { runData: fullRunData(TRIGGER, A) } },
			{
				name: 'a destination',
				data: { destinationNode: { nodeName: B.name, mode: 'inclusive' as const } },
			},
			{
				name: 'a pinned non-trigger node',
				data: { pinData: { [A.name]: [item({ pinned: true })] } },
			},
			{
				name: 'only an AI tool pinned',
				data: {
					workflowData: agentWorkflow(),
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: { [TOOL.name]: [item({ pinned: true })] },
				},
			},
		])('is true for a manual run with $name', ({ data }) => {
			expect(planner.applies(runData(data))).toBe(true);
		});

		it('is true for a manual run with an AI tool pinned only in the workflow', () => {
			const data = runData({
				workflowData: { ...agentWorkflow(), pinData: { [TOOL.name]: [item({ pinned: true })] } },
				triggerToStartFrom: { name: TRIGGER.name },
			});

			expect(planner.applies(data)).toBe(true);
		});

		it('is false for a manual run with only a disabled AI tool pinned in the workflow', () => {
			const disabledTool = node('off-uuid', 'Disabled Tool', TOOL.type, { disabled: true });
			const data = runData({
				workflowData: {
					...agentWorkflow([disabledTool]),
					pinData: { [disabledTool.name]: [item({ pinned: true })] },
				},
				triggerToStartFrom: { name: TRIGGER.name },
			});

			expect(planner.applies(data)).toBe(false);
		});

		it('is false outside manual mode', () => {
			expect(
				planner.applies(runData({ executionMode: 'trigger', pinData: { [A.name]: [item({})] } })),
			).toBe(false);
		});

		it.each(['trigger', 'evaluation'] as const)(
			'is false for a %s run with a pinned AI tool',
			(executionMode) => {
				const pinData = { [TOOL.name]: [item({ pinned: true })] };
				const data = runData({
					executionMode,
					workflowData: { ...agentWorkflow(), pinData },
					triggerToStartFrom: { name: TRIGGER.name },
					pinData,
				});

				expect(planner.applies(data)).toBe(false);
			},
		);
	});

	describe('a run to a destination', () => {
		it('trims the workflow to the nodes between the trigger and the destination', () => {
			const plan = planner.plan(
				runData({
					destinationNode: { nodeName: B.name, mode: 'inclusive' },
					runData: fullRunData(TRIGGER, A, B, C),
				}),
			);

			expect(nodeNames(plan)).toEqual([TRIGGER.name, A.name, B.name]);
			expect(plan.workflow.connections).toEqual(chain([TRIGGER, A], [A, B]));
			expect(plan.triggerName).toBe(TRIGGER.name);
		});

		it('seeds the nodes before the destination from their run data and takes the trigger payload from it', () => {
			const plan = planner.plan(
				runData({
					destinationNode: { nodeName: B.name, mode: 'inclusive' },
					runData: fullRunData(TRIGGER, A, B, C),
				}),
			);

			expect(plan.triggerOutputs).toEqual([[item({ from: TRIGGER.name })]]);
			expect(plan.seeded).toEqual([
				{ nodeId: A.id, iteration: 0, outputs: [[item({ from: A.name })]] },
			]);
			// The run data the run starts from, for the editor: the nodes that do not run again.
			expect(Object.keys(plan.runData)).toEqual([TRIGGER.name, A.name]);
		});

		it('seeds nothing after a dirty node', () => {
			const plan = planner.plan(
				runData({
					destinationNode: { nodeName: C.name, mode: 'inclusive' },
					runData: fullRunData(TRIGGER, A, B, C),
					dirtyNodeNames: [A.name],
				}),
			);

			expect(plan.seeded).toEqual([]);
		});

		it('reruns everything after a node without run data instead of seeding it', () => {
			// B never ran, so v1 starts at B and drops what lies after it: C's results
			// are not reused even though the caller still holds them.
			const plan = planner.plan(
				runData({
					destinationNode: { nodeName: C.name, mode: 'inclusive' },
					runData: fullRunData(TRIGGER, A, C),
				}),
			);

			expect(plan.seeded.map((seed) => seed.nodeId)).toEqual([A.id]);
			// B and C stay in the run: they are what reruns.
			expect(nodeNames(plan)).toEqual([TRIGGER.name, A.name, B.name, C.name]);
		});

		it('lets pinned data win over run data', () => {
			const plan = planner.plan(
				runData({
					destinationNode: { nodeName: B.name, mode: 'inclusive' },
					runData: fullRunData(TRIGGER, A, B),
					pinData: { [A.name]: [item({ pinned: true })] },
				}),
			);

			expect(plan.seeded).toEqual([
				{
					nodeId: A.id,
					iteration: 0,
					outputs: [[{ json: { pinned: true }, pairedItem: { item: 0 } }]],
				},
			]);
		});

		it('seeds outputs that contain binary data as they are', () => {
			// The reference points at the file of the run that wrote it, as in v1.
			const file = {
				data: '',
				mimeType: 'text/plain',
				id: 'filesystem-v2:workflows/wf-1/executions/old/binary_data/f',
			};
			const withBinary = {
				...fullRunData(TRIGGER, A, B),
				[A.name]: [taskData([{ json: {}, binary: { data: file } }])],
			};

			const plan = planner.plan(
				runData({ destinationNode: { nodeName: B.name, mode: 'inclusive' }, runData: withBinary }),
			);

			expect(plan.seeded).toEqual([
				{ nodeId: A.id, iteration: 0, outputs: [[{ json: {}, binary: { data: file } }]] },
			]);
		});

		it('drops the destination for an exclusive run and runs its parent', () => {
			// B has no run data, so it runs; C is what the caller does not want run.
			const plan = planner.plan(
				runData({
					destinationNode: { nodeName: C.name, mode: 'exclusive' },
					runData: fullRunData(TRIGGER, A),
				}),
			);

			expect(nodeNames(plan)).toEqual([TRIGGER.name, A.name, B.name]);
			expect(plan.seeded).toEqual([
				{ nodeId: A.id, iteration: 0, outputs: [[item({ from: A.name })]] },
			]);
		});

		it('roots the run at the nearest node with run data when the trigger is disabled', () => {
			const plan = planner.plan(
				runData({
					workflowData: workflow({ nodes: [{ ...TRIGGER, disabled: true }, A, B, C] }),
					destinationNode: { nodeName: C.name, mode: 'inclusive' },
					runData: fullRunData(A, B, C),
				}),
			);

			expect(plan.triggerName).toBe(A.name);
			expect(plan.triggerOutputs).toEqual([[item({ from: A.name })]]);
			expect(nodeNames(plan)).toEqual([A.name, B.name, C.name]);
			expect(plan.seeded).toEqual([
				{ nodeId: B.id, iteration: 0, outputs: [[item({ from: B.name })]] },
			]);
		});

		it('refuses a disabled destination', () => {
			expect(() =>
				planner.plan(
					runData({
						workflowData: workflow({ nodes: [TRIGGER, A, { ...B, disabled: true }, C] }),
						destinationNode: { nodeName: B.name, mode: 'inclusive' },
						runData: fullRunData(TRIGGER, A),
					}),
				),
			).toThrow(/Cannot execute a disabled node/);
		});
	});

	describe('a full run with pinned nodes', () => {
		it('keeps the whole workflow and seeds the pinned nodes', () => {
			const plan = planner.plan(
				runData({
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: { [B.name]: [item({ pinned: true })] },
				}),
			);

			expect(nodeNames(plan)).toEqual([TRIGGER.name, A.name, B.name, C.name]);
			expect(plan.triggerOutputs).toEqual([[{ json: {} }]]);
			expect(plan.seeded).toEqual([
				{
					nodeId: B.id,
					iteration: 0,
					outputs: [[{ json: { pinned: true }, pairedItem: { item: 0 } }]],
				},
			]);
		});

		it('pairs each pinned item with the input item of the same index, keeping lineage it already has', () => {
			const plan = planner.plan(
				runData({
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: {
						[B.name]: [item({ i: 0 }), { json: { i: 1 }, pairedItem: { item: 5 } }, item({ i: 2 })],
					},
				}),
			);

			expect(plan.seeded[0].outputs[0].map((i) => i.pairedItem)).toEqual([
				{ item: 0 },
				{ item: 5 },
				{ item: 2 },
			]);
		});

		it('prefers the fired trigger payload over pinned data on the trigger', () => {
			const plan = planner.plan(
				runData({
					triggerToStartFrom: { name: TRIGGER.name, data: taskData([item({ fired: true })]) },
					pinData: { [TRIGGER.name]: [item({ pinned: true })], [A.name]: [item({ a: 1 })] },
				}),
			);

			expect(plan.triggerOutputs).toEqual([[item({ fired: true })]]);
		});
	});

	describe('pinned AI tools of the nodes that run', () => {
		const pinned = (seed: { outputs: INodeExecutionData[][] }) => seed.outputs;
		/** The ids of the converted graph's nodes without edges: the tools the engine spawns. */
		const nodesWithoutEdges = (plan: { workflow: IWorkflowBase; triggerName: string }) => {
			const graph = convert(plan);
			const connected = new Set(graph.edges.flatMap((edge) => [edge.from, edge.to]));
			return graph.nodes
				.filter((n) => n.type !== 'trigger' && !connected.has(n.id))
				.map((n) => n.id);
		};

		it('seeds a pinned AI tool with all its pinned items, pairing each item that has no paired item with item 0', () => {
			const plan = planner.plan(
				runData({
					workflowData: agentWorkflow(),
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: {
						[TOOL.name]: [
							item({ i: 0 }),
							item({ i: 1 }),
							{ json: { i: 2 }, pairedItem: { item: 5 } },
						],
					},
				}),
			);

			expect(plan.seeded).toEqual([
				{
					nodeId: TOOL.id,
					iteration: 0,
					outputs: [
						[
							{ json: { i: 0 }, pairedItem: { item: 0 } },
							{ json: { i: 1 }, pairedItem: { item: 0 } },
							{ json: { i: 2 }, pairedItem: { item: 5 } },
						],
					],
				},
			]);
			expect(nodesWithoutEdges(plan)).toEqual([TOOL.id]);
		});

		it('seeds no pinned inline sub-node and no pinned disabled tool', () => {
			const disabledTool = node('off-uuid', 'Disabled Tool', TOOL.type, { disabled: true });
			const plan = planner.plan(
				runData({
					workflowData: agentWorkflow([disabledTool]),
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: {
						[A.name]: [item({ a: 1 })],
						[MODEL.name]: [item({ m: 1 })],
						[disabledTool.name]: [item({ d: 1 })],
					},
				}),
			);

			// A has edges, so it is a graph seed, paired with the input of the same index.
			expect(plan.seeded).toEqual([
				{ nodeId: A.id, iteration: 0, outputs: [[{ json: { a: 1 }, pairedItem: { item: 0 } }]] },
			]);
			expect(nodesWithoutEdges(plan)).toEqual([TOOL.id]);
		});

		it('seeds no pinned trigger', () => {
			const plan = planner.plan(
				runData({
					workflowData: workflow({ nodes: [TRIGGER, A], connections: chain([TRIGGER, A]) }),
					pinData: { [TRIGGER.name]: [item({ t: 1 })], [A.name]: [item({ a: 1 })] },
				}),
			);

			expect(plan.seeded.map((seed) => seed.nodeId)).toEqual([A.id]);
		});

		it('seeds a tool named after an object property only from its own pin', () => {
			const ownKeyTool = { ...TOOL, name: 'constructor' };
			const withOwnKeyTool = (pinData: IPinData) =>
				runData({
					workflowData: workflow({
						nodes: [TRIGGER, AGENT, ownKeyTool],
						connections: {
							...chain([TRIGGER, AGENT]),
							[ownKeyTool.name]: {
								ai_tool: [[{ node: AGENT.name, type: NodeConnectionTypes.AiTool, index: 0 }]],
							},
						},
					}),
					triggerToStartFrom: { name: TRIGGER.name },
					pinData,
				});

			expect(planner.plan(withOwnKeyTool({})).seeded).toEqual([]);
			expect(planner.plan(withOwnKeyTool({ constructor: [item({ c: 1 })] })).seeded).toEqual([
				{
					nodeId: TOOL.id,
					iteration: 0,
					outputs: [[{ json: { c: 1 }, pairedItem: { item: 0 } }]],
				},
			]);
		});

		it('seeds a pinned tool of an agent that is itself a tool', () => {
			const TOOL_AGENT = node(
				'tool-agent-uuid',
				'Tool Agent',
				'@n8n/n8n-nodes-langchain.agentTool',
			);
			const INNER = node('inner-uuid', 'Inner Tool', TOOL.type);
			const plan = planner.plan(
				runData({
					workflowData: workflow({
						nodes: [TRIGGER, AGENT, A, TOOL_AGENT, INNER],
						connections: {
							...chain([TRIGGER, AGENT], [AGENT, A]),
							[TOOL_AGENT.name]: {
								ai_tool: [[{ node: AGENT.name, type: NodeConnectionTypes.AiTool, index: 0 }]],
							},
							[INNER.name]: {
								ai_tool: [[{ node: TOOL_AGENT.name, type: NodeConnectionTypes.AiTool, index: 0 }]],
							},
						},
					}),
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: { [INNER.name]: [item({ inner: true })] },
				}),
			);

			expect(plan.seeded.map((seed) => seed.nodeId)).toEqual([INNER.id]);
			expect(nodesWithoutEdges(plan)).toEqual(expect.arrayContaining([INNER.id]));
		});

		it('seeds no pinned tool of an agent that the run does not reach', () => {
			// Trigger -> A, and a second branch Other Trigger -> Agent with the tool.
			const OTHER = node('other-uuid', 'Other Trigger', 'n8n-nodes-base.manualTrigger');
			const base = agentWorkflow();
			const plan = planner.plan(
				runData({
					workflowData: {
						...base,
						nodes: [...base.nodes, OTHER],
						connections: {
							...base.connections,
							...chain([TRIGGER, A], [OTHER, AGENT]),
						},
					},
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: { [TOOL.name]: [item({ pinned: true })] },
				}),
			);

			expect(plan.seeded).toEqual([]);
			expect(nodesWithoutEdges(plan)).toEqual([]);
		});

		it('seeds a tool that only the workflow pins', () => {
			const data = runData({
				workflowData: { ...agentWorkflow(), pinData: { [TOOL.name]: [item({ pinned: true })] } },
				triggerToStartFrom: { name: TRIGGER.name },
			});

			expect(planner.applies(data)).toBe(true);
			expect(planner.plan(data).seeded.map(pinned)).toEqual([
				[[{ json: { pinned: true }, pairedItem: { item: 0 } }]],
			]);
		});

		it("lets the run's empty pinned data win over the workflow's pinned data", () => {
			const plan = planner.plan(
				runData({
					workflowData: { ...agentWorkflow(), pinData: { [TOOL.name]: [item({ pinned: true })] } },
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: {},
				}),
			);

			expect(plan.seeded).toEqual([]);
		});

		it('seeds a pinned tool of an agent inside a loop once, at iteration 0', () => {
			const LOOP = node('l-uuid', 'Loop', 'n8n-nodes-base.splitInBatches', { typeVersion: 3 });
			// Trigger -> Loop; the loop slot -> Agent -> Loop; the done slot -> A.
			const plan = planner.plan(
				runData({
					workflowData: workflow({
						nodes: [TRIGGER, LOOP, AGENT, A, TOOL],
						connections: {
							...chain([TRIGGER, LOOP], [AGENT, LOOP]),
							[LOOP.name]: {
								main: [
									[{ node: A.name, type: NodeConnectionTypes.Main, index: 0 }],
									[{ node: AGENT.name, type: NodeConnectionTypes.Main, index: 0 }],
								],
							},
							[TOOL.name]: {
								ai_tool: [[{ node: AGENT.name, type: NodeConnectionTypes.AiTool, index: 0 }]],
							},
						},
					}),
					triggerToStartFrom: { name: TRIGGER.name },
					pinData: { [TOOL.name]: [item({ pinned: true })] },
				}),
			);

			expect(plan.seeded).toEqual([
				{
					nodeId: TOOL.id,
					iteration: 0,
					outputs: [[{ json: { pinned: true }, pairedItem: { item: 0 } }]],
				},
			]);
			expect(nodesWithoutEdges(plan)).toEqual([TOOL.id]);
		});
	});

	describe('refusals', () => {
		const LOOP = node('l-uuid', 'Loop', 'n8n-nodes-base.splitInBatches');
		/** Trigger -> Loop; Loop's done slot -> B; Loop's loop slot -> A -> Loop */
		const loopWorkflow = workflow({
			nodes: [TRIGGER, LOOP, A, B],
			connections: {
				...chain([TRIGGER, LOOP], [A, LOOP]),
				[LOOP.name]: {
					main: [
						[{ node: B.name, type: NodeConnectionTypes.Main, index: 0 }],
						[{ node: A.name, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
			},
		});

		/** Run data of a loop that ran `passes` passes over one item each, then fired its done slot. */
		function loopRunData(passes: number): IRunData {
			const batchRuns = Array.from({ length: passes }, (_, i) =>
				taskData([item({ pass: i })], { done: [], loop: [item({ pass: i })] }),
			);
			const done = { done: Array.from({ length: passes }, (_, i) => item({ pass: i })), loop: [] };
			return {
				...fullRunData(TRIGGER),
				[LOOP.name]: [...batchRuns, taskData([], done)],
				[A.name]: Array.from({ length: passes }, (_, i) => taskData([item({ pass: i, a: true })])),
			};
		}

		it('seeds every pass of a finished loop when the destination lies after it', () => {
			const plan = planner.plan(
				runData({
					workflowData: loopWorkflow,
					destinationNode: { nodeName: B.name, mode: 'inclusive' },
					runData: loopRunData(2),
				}),
			);

			expect(plan.seeded).toEqual([
				{ nodeId: LOOP.id, iteration: 0, outputs: [[], [item({ pass: 0 })]] },
				{ nodeId: LOOP.id, iteration: 1, outputs: [[], [item({ pass: 1 })]] },
				{ nodeId: LOOP.id, iteration: 2, outputs: [[item({ pass: 0 }), item({ pass: 1 })], []] },
				{ nodeId: A.id, iteration: 0, outputs: [[item({ pass: 0, a: true })]] },
				{ nodeId: A.id, iteration: 1, outputs: [[item({ pass: 1, a: true })]] },
			]);
		});

		it('seeds nothing of a loop that has not run', () => {
			const plan = planner.plan(
				runData({
					workflowData: loopWorkflow,
					destinationNode: { nodeName: B.name, mode: 'inclusive' },
					runData: fullRunData(TRIGGER),
				}),
			);

			expect(plan.seeded).toEqual([]);
		});

		it('reruns a loop that did not finish instead of seeding it', () => {
			// v1 restarts an unfinished loop from its entry and drops its run data,
			// so nothing in the loop is reused.
			const unfinished = loopRunData(2);
			unfinished[LOOP.name] = unfinished[LOOP.name].slice(0, 2);
			unfinished[A.name] = unfinished[A.name].slice(0, 1);

			const plan = planner.plan(
				runData({
					workflowData: loopWorkflow,
					destinationNode: { nodeName: B.name, mode: 'inclusive' },
					runData: unfinished,
				}),
			);

			expect(plan.seeded).toEqual([]);
			expect(nodeNames(plan)).toEqual([TRIGGER.name, LOOP.name, A.name, B.name]);
		});

		it('refuses a loop member that did not run on every pass', () => {
			const skipped = loopRunData(2);
			skipped[A.name] = skipped[A.name].slice(0, 1);

			expect(() =>
				planner.plan(
					runData({
						workflowData: loopWorkflow,
						destinationNode: { nodeName: B.name, mode: 'inclusive' },
						runData: skipped,
					}),
				),
			).toThrow(/"A" ran 1 times in the loop at "Loop", which ran 2 passes/);
		});

		it.each([
			{ name: 'a loop member', pinned: A },
			{ name: 'the node that heads a loop', pinned: LOOP },
		])('refuses pinned data on $name', ({ pinned }) => {
			const plan = () =>
				planner.plan(
					runData({
						workflowData: loopWorkflow,
						triggerToStartFrom: { name: TRIGGER.name },
						pinData: { [pinned.name]: [item({ pinned: true })] },
					}),
				);

			expect(plan).toThrow(NotImplementedError);
			expect(plan).toThrow(`"${pinned.name}" has pinned data inside a loop`);
		});

		it('seeds a pinned parent when the run to its child drops the cycle through that child', () => {
			// Trigger -> A -> B -> A. A run to B keeps one pass: the subgraph has no
			// edge back to A, and the engine runs the same subgraph, so A is no loop
			// member in the run that is planned.
			const plan = planner.plan(
				runData({
					workflowData: workflow({
						nodes: [TRIGGER, A, B],
						connections: chain([TRIGGER, A], [A, B], [B, A]),
					}),
					destinationNode: { nodeName: B.name, mode: 'inclusive' },
					runData: fullRunData(TRIGGER),
					pinData: { [A.name]: [item({ pinned: true })] },
				}),
			);

			expect(plan.seeded.map((s) => s.nodeId)).toEqual([A.id]);
			expect(plan.workflow.connections[B.name]).toBeUndefined();
		});

		it('refuses to seed a node that ran more than once', () => {
			const twice = {
				...fullRunData(TRIGGER, A, B),
				[A.name]: [taskData([item({})]), taskData([item({})])],
			};

			const plan = () =>
				planner.plan(
					runData({ destinationNode: { nodeName: B.name, mode: 'inclusive' }, runData: twice }),
				);

			expect(plan).toThrow(NotImplementedError);
			expect(plan).toThrow(/"A" ran more than once/);
		});

		it('refuses a disabled named trigger', () => {
			expect(() =>
				planner.plan(
					runData({
						workflowData: workflow({ nodes: [{ ...TRIGGER, disabled: true }, A, B, C] }),
						triggerToStartFrom: { name: TRIGGER.name },
					}),
				),
			).toThrow(/Cannot start from a disabled trigger/);
		});

		it('refuses run data without a destination', () => {
			expect(() => planner.plan(runData({ runData: fullRunData(TRIGGER, A) }))).toThrow(
				/needs a destination node/,
			);
		});
	});
});
