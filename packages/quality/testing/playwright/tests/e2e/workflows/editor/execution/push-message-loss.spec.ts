import { nanoid } from 'nanoid';
import type { IConnections, INode } from 'n8n-workflow';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

/**
 * The editor gets each execution push message once. These tests break the
 * push socket in the browser and check that the editor repairs the canvas.
 *
 * Workflow: Trigger -> Fast (2 s) -> After Fast, and Trigger -> Slow (12 s).
 * Slow keeps the run going, so `executionFinished` cannot hide a stuck
 * spinner on Fast before the assertion runs. Slow must outlast the repair
 * window, or the test passes without the repair.
 *
 * The lost run-end test has its own workflow without Slow: it needs no other
 * running node.
 */

const TRIGGER = 'Trigger';
const FAST = 'Fast';
const AFTER_FAST = 'After Fast';
const SLOW = 'Slow';

/** Time the editor gets to repair a node state before the test calls it stuck. Must stay below Slow. */
const REPAIR_WINDOW_MS = 5_000;

/** The silence timer of the editor is 10 s. The run-end repair needs a longer window. */
const RUN_END_REPAIR_WINDOW_MS = 15_000;

// Fast and Slow must run at the same time. The engine default is one step at a time.
// The Slow of an earlier test can still hold a slot, so two slots are not enough.
test.use({ capability: { env: { N8N_ENGINE_STEP_CONCURRENCY: '4' } } });

function sleepCode(ms: number): string {
	return `await new Promise((resolve) => setTimeout(resolve, ${ms}));\nreturn $input.all();`;
}

function codeNode(name: string, jsCode: string, position: [number, number]): INode {
	return {
		id: nanoid(),
		name,
		type: 'n8n-nodes-base.code',
		typeVersion: 2,
		position,
		parameters: { jsCode },
	};
}

function triggerNode(): INode {
	return {
		id: nanoid(),
		name: TRIGGER,
		type: 'n8n-nodes-base.manualTrigger',
		typeVersion: 1,
		position: [0, 200],
		parameters: {},
	};
}

const nodes: INode[] = [
	triggerNode(),
	codeNode(FAST, sleepCode(2_000), [250, 100]),
	codeNode(AFTER_FAST, 'return $input.all();', [500, 100]),
	codeNode(SLOW, sleepCode(12_000), [250, 300]),
];

/** No Slow branch, so the run ends when After Fast ends. */
const shortNodes: INode[] = [
	triggerNode(),
	codeNode(FAST, sleepCode(2_000), [250, 100]),
	codeNode(AFTER_FAST, 'return $input.all();', [500, 100]),
];

const connections: IConnections = {
	[TRIGGER]: {
		main: [
			[
				{ node: FAST, type: 'main', index: 0 },
				{ node: SLOW, type: 'main', index: 0 },
			],
		],
	},
	[FAST]: { main: [[{ node: AFTER_FAST, type: 'main', index: 0 }]] },
};

const shortConnections: IConnections = {
	[TRIGGER]: { main: [[{ node: FAST, type: 'main', index: 0 }]] },
	[FAST]: { main: [[{ node: AFTER_FAST, type: 'main', index: 0 }]] },
};

type PushFrame = {
	type: string;
	data?: { nodeName?: string; sequenceNumber?: number };
};

/** What a push filter does with one server message. */
type FrameAction =
	| { action: 'forward' }
	| { action: 'drop' }
	| { action: 'replace'; frame: PushFrame }
	| { action: 'cut-socket' };

type PushFilter = (frame: PushFrame) => FrameAction;

function parseFrame(message: string | Buffer): PushFrame | undefined {
	const text = typeof message === 'string' ? message : message.toString('utf8');
	try {
		return JSON.parse(text) as PushFrame;
	} catch {
		return undefined;
	}
}

/**
 * Puts a filter between the n8n push socket and the page. Call it before the
 * page opens the editor. Returns how many push sockets the page opened.
 */
async function filterPushMessages(n8n: n8nPage, filter: PushFilter) {
	let socketsOpened = 0;
	await n8n.page.routeWebSocket(/\/rest\/push/, (ws) => {
		socketsOpened++;
		const server = ws.connectToServer();
		server.onMessage((message) => {
			const frame = parseFrame(message);
			const result = frame ? filter(frame) : { action: 'forward' as const };
			switch (result.action) {
				case 'forward':
					return ws.send(message);
				case 'drop':
					return;
				case 'replace':
					return ws.send(JSON.stringify(result.frame));
				case 'cut-socket':
					// The message goes nowhere, as on a real network drop.
					void server.close();
					void ws.close({ code: 1006 });
					return;
			}
		});
	});
	return { socketsOpened: () => socketsOpened };
}

function isFastResult(frame: PushFrame): boolean {
	return (
		frame.data?.nodeName === FAST &&
		(frame.type === 'nodeExecuteAfter' || frame.type === 'nodeExecuteAfterData')
	);
}

async function openAndRun(
	n8n: n8nPage,
	workflow: { nodes: INode[]; connections: IConnections } = { nodes, connections },
) {
	const { id } = await n8n.api.workflows.createWorkflow({
		name: `CAP-45 push loss ${nanoid()}`,
		nodes: workflow.nodes,
		connections: workflow.connections,
		pinData: {},
	});
	await n8n.start.fromExistingWorkflow(id);
	await n8n.canvas.clickExecuteWorkflowButton();
	await expect(n8n.canvas.getNodeRunningStatusIndicator(FAST)).toBeVisible();
}

test.describe(
	'Missed execution push messages v2 engine',
	{
		tag: '@engine:v2-only',
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test.setTimeout(120_000);

		test('updates the canvas on time when no message is lost', async ({ n8n }) => {
			await openAndRun(n8n);

			// The same checks as the loss tests, so their failures come from the loss alone.
			await expect(n8n.canvas.getNodeSuccessStatusIndicator(AFTER_FAST)).toBeVisible({
				timeout: 8_000,
			});
			await expect(n8n.canvas.getNodeRunningStatusIndicator(FAST)).toBeHidden({
				timeout: REPAIR_WINDOW_MS,
			});
			// Slow still runs, so executionFinished did not clear Fast.
			await expect(n8n.canvas.getNodeRunningStatusIndicator(SLOW)).toBeVisible();

			await openAndRun(n8n, { nodes: shortNodes, connections: shortConnections });
			await expect(n8n.canvas.getNodeSuccessStatusIndicator(AFTER_FAST)).toBeVisible({
				timeout: 8_000,
			});
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden({
				timeout: RUN_END_REPAIR_WINDOW_MS,
			});
		});

		test('stops the spinner of a node when its finished message is lost', async ({ n8n }) => {
			await filterPushMessages(n8n, (frame) =>
				isFastResult(frame) ? { action: 'drop' } : { action: 'forward' },
			);

			await openAndRun(n8n);

			// The backend moved on: the child of Fast finished.
			await expect(n8n.canvas.getNodeSuccessStatusIndicator(AFTER_FAST)).toBeVisible({
				timeout: 8_000,
			});
			// The editor got a gap in sequenceNumber and should repair Fast.
			await expect(n8n.canvas.getNodeRunningStatusIndicator(FAST)).toBeHidden({
				timeout: REPAIR_WINDOW_MS,
			});
		});

		test('stops the spinner of a node when its finished message is lost without a sequence gap', async ({
			n8n,
		}) => {
			// Drop the result of Fast and renumber the rest, so the editor sees a
			// complete sequence, as when an event is lost before the main numbers it.
			let dropped = 0;
			const numbers: number[] = [];
			await filterPushMessages(n8n, (frame) => {
				if (isFastResult(frame)) {
					if (frame.type === 'nodeExecuteAfter') dropped++;
					return { action: 'drop' };
				}
				const sequenceNumber = frame.data?.sequenceNumber;
				if (typeof sequenceNumber !== 'number') return { action: 'forward' };
				numbers.push(sequenceNumber - dropped);
				return {
					action: 'replace',
					frame: { ...frame, data: { ...frame.data, sequenceNumber: sequenceNumber - dropped } },
				};
			});

			await openAndRun(n8n);

			await expect(n8n.canvas.getNodeSuccessStatusIndicator(AFTER_FAST)).toBeVisible({
				timeout: 8_000,
			});
			expect(numbers, 'the editor saw no gap').toEqual(numbers.map((_, index) => index));
			await expect(n8n.canvas.getNodeRunningStatusIndicator(FAST)).toBeHidden({
				timeout: REPAIR_WINDOW_MS,
			});
		});

		test('stops the spinner of a node that finished while the push connection was down', async ({
			n8n,
		}) => {
			let cut = false;
			const push = await filterPushMessages(n8n, (frame) => {
				if (!cut && frame.type === 'nodeExecuteAfter' && frame.data?.nodeName === FAST) {
					cut = true;
					return { action: 'cut-socket' };
				}
				return { action: 'forward' };
			});

			await openAndRun(n8n);

			// The editor reconnects by itself.
			await expect.poll(() => push.socketsOpened(), { timeout: 8_000 }).toBeGreaterThan(1);
			// After the reconnect the editor fetches the execution and should repair Fast.
			await expect(n8n.canvas.getNodeRunningStatusIndicator(FAST)).toBeHidden({
				timeout: REPAIR_WINDOW_MS,
			});
		});

		test('ends the run when its finished message is lost', async ({ n8n }) => {
			await filterPushMessages(n8n, (frame) =>
				frame.type === 'executionFinished' ? { action: 'drop' } : { action: 'forward' },
			);

			await openAndRun(n8n, { nodes: shortNodes, connections: shortConnections });

			// The run is executing, so the Stop button is there.
			await expect(n8n.canvas.stopExecutionButton()).toBeVisible();
			// Every node finished.
			await expect(n8n.canvas.getNodeSuccessStatusIndicator(AFTER_FAST)).toBeVisible({
				timeout: 8_000,
			});
			// The run should not stay "executing" with nothing left to run.
			await expect(n8n.canvas.stopExecutionButton()).toBeHidden({
				timeout: RUN_END_REPAIR_WINDOW_MS,
			});
		});
	},
);
