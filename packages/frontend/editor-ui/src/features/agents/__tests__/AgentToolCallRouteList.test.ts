import { AGENT_BUDGET_SPENT_DETAIL, AGENT_MODEL_FAILED_DETAIL } from '@n8n/api-types';
import { describe, it, expect } from 'vitest';
import { waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import AgentToolCallRouteIcon from '../components/AgentToolCallRouteIcon.vue';
import AgentToolCallRouteList from '../components/AgentToolCallRouteList.vue';
import AgentToolCallRouteRow from '../components/AgentToolCallRouteRow.vue';
import type {
	AgentToolCallRouteItem,
	ToolCallReason,
	ToolCallRoute,
	ToolCallSimulation,
} from '../toolCallSimulation.types';

const renderIcon = createComponentRenderer(AgentToolCallRouteIcon);
const renderRow = createComponentRenderer(AgentToolCallRouteRow);
const renderList = createComponentRenderer(AgentToolCallRouteList);

const ROUTE_LABELS: Record<ToolCallRoute, string> = {
	simulated: 'Simulated',
	simulated_made_up: 'Simulated (made up)',
	blocked: 'Blocked',
};

const SIMULATOR_GAP_LABEL = 'Not supported yet';

/** The label a call shows: a simulator gap gets its own, so it does not read as blocked. */
function labelFor(route: ToolCallRoute, reason: ToolCallReason) {
	return route === 'blocked' && reason === 'unsupported_by_simulator'
		? SIMULATOR_GAP_LABEL
		: ROUTE_LABELS[route];
}

function variantFor(route: ToolCallRoute, reason: ToolCallReason) {
	return route === 'blocked' && reason === 'unsupported_by_simulator' ? 'simulator_gap' : route;
}

const REASON_TEXT: Record<ToolCallReason, string> = {
	served_from_world: 'The simulation answered from its test data and earlier calls in this test.',
	invented_by_llm:
		"The agent's model made up this reply, which uses its tokens or credits. It isn't based on any real data.",
	unsupported_by_simulator:
		"The simulator can't handle this call yet. This is a gap in the simulator, not an error in your agent.",
	simulator_unavailable: "The simulator didn't respond, so this call didn't run.",
	not_simulatable: "This kind of tool can't be simulated yet, so this call didn't run.",
};

/** Every route with each reason the backend pairs it with. */
const ROUTE_REASON_PAIRS: Array<[ToolCallRoute, ToolCallReason]> = [
	['simulated', 'served_from_world'],
	['simulated_made_up', 'invented_by_llm'],
	['blocked', 'unsupported_by_simulator'],
	['blocked', 'simulator_unavailable'],
	['blocked', 'not_simulatable'],
];

/** A made-up reply and a blocked call stay marked while collapsed. */
const MARKED_WHEN_COLLAPSED: Array<[ToolCallRoute, ToolCallReason]> = [
	['simulated_made_up', 'invented_by_llm'],
	['blocked', 'simulator_unavailable'],
	['blocked', 'not_simulatable'],
];

/** A simulated call and a simulator gap show their icon only when expanded. */
const UNMARKED_WHEN_COLLAPSED: Array<[ToolCallRoute, ToolCallReason]> = [
	['simulated', 'served_from_world'],
	['blocked', 'unsupported_by_simulator'],
];

const BLOCKED_NEXT_STEPS = {
	unsupported_by_simulator:
		'Keep testing the rest of your agent. This call runs for real once the agent is published.',
	simulator_unavailable: 'Send your message again in a moment.',
	not_simulatable:
		"Check this tool's setup before you publish. It runs for real once the agent is published.",
} satisfies Partial<Record<ToolCallReason, string>>;

const FALLBACK_NEXT_STEP = 'Nothing was sent. Keep testing the rest of your agent.';

const LONG_TOOL_NAME =
	'google_sheets_append_row_to_the_quarterly_customer_feedback_spreadsheet_for_the_emea_region_v2';

function callWith(simulation?: ToolCallSimulation, toolName = 'Send Slack message') {
	const call: AgentToolCallRouteItem = { toolCallId: 'call-1', toolName };
	if (simulation) call.simulation = simulation;
	return { call };
}

/** A wire value that may be newer than this client. */
function unknownSimulation(route: string, reason: string): ToolCallSimulation {
	return { route, reason } as unknown as ToolCallSimulation;
}

/** Opens a row with a click and returns its details. */
async function expand(container: Element) {
	const user = userEvent.setup();
	const row = within(container as HTMLElement);
	await user.click(row.getByTestId('agent-tool-call-route-toggle'));
	const details = row.getByTestId('agent-tool-call-route-details');
	await waitFor(() => expect(details).toBeVisible());
	return details;
}

describe('AgentToolCallRouteIcon', () => {
	it.each(ROUTE_REASON_PAIRS)(
		'names the icon of a %s call (%s) for screen readers',
		(route, reason) => {
			const { getByRole } = renderIcon({ props: { simulation: { route, reason } } });

			const icon = getByRole('img', { name: labelFor(route, reason) });
			expect(icon).toHaveAttribute('data-route', route);
			expect(icon).toHaveAttribute('data-variant', variantFor(route, reason));
			// Icon only: no visible text.
			expect(icon).toHaveTextContent('');
		},
	);

	it('shows a simulator gap with its own icon and label, not as blocked', () => {
		const gap = renderIcon({
			props: { simulation: { route: 'blocked', reason: 'unsupported_by_simulator' } },
		});
		expect(gap.queryByRole('img', { name: 'Blocked' })).not.toBeInTheDocument();
		const blocked = renderIcon({
			props: { simulation: { route: 'blocked', reason: 'not_simulatable' } },
		});

		const gapIcon = gap.getByRole('img', { name: SIMULATOR_GAP_LABEL });
		const blockedIcon = blocked.getByRole('img', { name: 'Blocked' });
		expect(gapIcon).toHaveAttribute('data-variant', 'simulator_gap');
		expect(blockedIcon).toHaveAttribute('data-variant', 'blocked');
		expect(gapIcon.className).not.toBe(blockedIcon.className);
		expect(gapIcon.innerHTML).not.toBe(blockedIcon.innerHTML);
	});

	it('shows the route label in a tooltip on hover', async () => {
		const user = userEvent.setup();
		const { getByTestId } = renderIcon({
			props: { simulation: { route: 'simulated_made_up', reason: 'invented_by_llm' } },
		});

		await user.hover(getByTestId('agent-tool-call-route-icon'));

		await waitFor(() =>
			expect(document.querySelector('[data-test-id="tooltip-content"]')).toHaveTextContent(
				'Simulated (made up)',
			),
		);
	});

	it.each(['future_route', 'constructor', 'toString', 'simulator_gap'])(
		'renders nothing for a route this client does not know (%s)',
		(route) => {
			const { queryByTestId } = renderIcon({
				props: { simulation: unknownSimulation(route, 'served_from_world') },
			});

			expect(queryByTestId('agent-tool-call-route-icon')).not.toBeInTheDocument();
		},
	);
});

describe('AgentToolCallRouteRow', () => {
	it.each(ROUTE_REASON_PAIRS)('is collapsed by default for a %s call (%s)', (route, reason) => {
		const { getByTestId } = renderRow({
			props: callWith({ route, reason, detail: 'Some detail.' }),
		});

		expect(getByTestId('agent-tool-call-route-toggle')).toHaveAttribute('aria-expanded', 'false');
		expect(getByTestId('agent-tool-call-route-details')).not.toBeVisible();
	});

	it.each(MARKED_WHEN_COLLAPSED)(
		'marks a %s call (%s) with an icon when collapsed',
		(route, reason) => {
			const { getByTestId, getByRole } = renderRow({ props: callWith({ route, reason }) });

			const toggle = getByTestId('agent-tool-call-route-toggle');
			const label = labelFor(route, reason);
			expect(within(toggle).getByRole('img', { name: label })).toBeInTheDocument();
			expect(toggle).not.toHaveTextContent(label);
			// The label is part of the row's name, so it is read with the tool name.
			expect(getByRole('button', { name: `Send Slack message ${label}` })).toBeInTheDocument();
		},
	);

	it.each(UNMARKED_WHEN_COLLAPSED)(
		'shows no route icon for a %s call (%s) until it is expanded',
		async (route, reason) => {
			const { container, getByTestId, getByRole } = renderRow({
				props: callWith({ route, reason }),
			});

			const toggle = getByTestId('agent-tool-call-route-toggle');
			expect(within(toggle).queryByTestId('agent-tool-call-route-icon')).not.toBeInTheDocument();
			expect(getByRole('button', { name: 'Send Slack message' })).toBeInTheDocument();

			await expand(container);

			expect(
				within(toggle).getByRole('img', { name: labelFor(route, reason) }),
			).toBeInTheDocument();
		},
	);

	it.each(ROUTE_REASON_PAIRS)('explains a %s call (%s) when expanded', async (route, reason) => {
		const { container } = renderRow({ props: callWith({ route, reason }) });

		const details = await expand(container);

		expect(within(details).getByTestId('agent-tool-call-route-details-label')).toHaveTextContent(
			labelFor(route, reason),
		);
		expect(within(details).getByTestId('agent-tool-call-route-reason')).toHaveTextContent(
			REASON_TEXT[reason],
		);
	});

	it.each(Object.entries(BLOCKED_NEXT_STEPS))(
		'says what to do next for a call blocked for %s',
		async (reason, nextStep) => {
			const { container } = renderRow({
				props: callWith({ route: 'blocked', reason: reason as ToolCallReason }),
			});

			const details = await expand(container);

			expect(within(details).getByTestId('agent-tool-call-route-next-step')).toHaveTextContent(
				nextStep,
			);
		},
	);

	it.each([
		['a failed model', AGENT_MODEL_FAILED_DETAIL],
		['a spent budget', AGENT_BUDGET_SPENT_DETAIL],
	])('shows only the detail of %s, not the generic advice to try again', async (_case, text) => {
		// The first call after a lost world has its message in front of the detail.
		const detail = `This test world is new. ${text}`;
		const { container } = renderRow({
			props: callWith({ route: 'blocked', reason: 'simulator_unavailable', detail }),
		});

		const details = await expand(container);

		expect(within(details).getByText(detail)).toBeInTheDocument();
		expect(within(details).queryByText('Send your message again in a moment.')).toBeNull();
	});

	it('keeps the next step of a failure that only passes with time', async () => {
		const { container } = renderRow({
			props: callWith({
				route: 'blocked',
				reason: 'simulator_unavailable',
				detail: 'The test world is full.',
			}),
		});

		const details = await expand(container);

		expect(within(details).getByText('Send your message again in a moment.')).toBeInTheDocument();
	});

	it.each<[string, ToolCallSimulation, boolean]>([
		[
			'in place of the test world',
			{
				route: 'simulated_made_up',
				reason: 'invented_by_llm',
				fallbackReason: 'gym_unsupported_tool',
			},
			true,
		],
		[
			'in a chat that announced it',
			{ route: 'simulated_made_up', reason: 'invented_by_llm' },
			false,
		],
		['never', { route: 'simulated', reason: 'served_from_world' }, false],
	])('says on the closed row that the model of the agent answered %s', (_, simulation, shown) => {
		const { queryByText } = renderRow({ props: callWith(simulation) });

		expect(queryByText("Made up by the agent's model") !== null).toBe(shown);
	});

	it.each(['simulated', 'simulated_made_up'] as const)(
		'gives no next step for a %s call',
		async (route) => {
			const { container } = renderRow({
				props: callWith({ route, reason: 'served_from_world' }),
			});

			const details = await expand(container);

			expect(
				within(details).queryByTestId('agent-tool-call-route-next-step'),
			).not.toBeInTheDocument();
		},
	);

	it('makes clear that a made-up reply is not based on real data', async () => {
		const { container } = renderRow({
			props: callWith({ route: 'simulated_made_up', reason: 'invented_by_llm' }),
		});

		const details = await expand(container);

		expect(details).toHaveTextContent('Simulated (made up)');
		expect(details).toHaveTextContent("It isn't based on any real data.");
	});

	it('says a simulator gap is not an agent error, collapsed and expanded', async () => {
		const { container, getByRole, queryByRole } = renderRow({
			props: callWith({ route: 'blocked', reason: 'unsupported_by_simulator' }),
		});

		expect(queryByRole('img', { name: 'Blocked' })).not.toBeInTheDocument();

		const details = await expand(container);

		expect(
			getByRole('button', { name: `Send Slack message ${SIMULATOR_GAP_LABEL}` }),
		).toBeInTheDocument();
		expect(queryByRole('img', { name: 'Blocked' })).not.toBeInTheDocument();

		expect(within(details).getByTestId('agent-tool-call-route-details-label')).toHaveTextContent(
			SIMULATOR_GAP_LABEL,
		);
		expect(details).toHaveTextContent(
			'This is a gap in the simulator, not an error in your agent.',
		);
	});

	it('shows the detail from the backend', async () => {
		const { container } = renderRow({
			props: callWith({
				route: 'blocked',
				reason: 'not_simulatable',
				detail: '  Custom code tools cannot run in a test run yet.  ',
			}),
		});

		const details = await expand(container);

		expect(within(details).getByTestId('agent-tool-call-route-detail')).toHaveTextContent(
			'Custom code tools cannot run in a test run yet.',
		);
	});

	it('omits the detail when it is blank', async () => {
		const { container } = renderRow({
			props: callWith({ route: 'blocked', reason: 'not_simulatable', detail: '   ' }),
		});

		const details = await expand(container);

		expect(within(details).queryByTestId('agent-tool-call-route-detail')).not.toBeInTheDocument();
	});

	it('links the toggle to the details it controls', async () => {
		const { container, getByTestId } = renderRow({
			props: callWith({ route: 'simulated', reason: 'served_from_world' }),
		});

		const toggle = getByTestId('agent-tool-call-route-toggle');
		const controls = toggle.getAttribute('aria-controls');
		expect(controls).toBeTruthy();
		// The controlled element exists while collapsed too.
		expect(document.getElementById(controls ?? '')).toBe(
			getByTestId('agent-tool-call-route-details'),
		);

		const details = await expand(container);

		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		expect(toggle).toHaveAttribute('aria-controls', details.id);
	});

	it('keeps the toggle as a non-submit button', () => {
		const { getByTestId } = renderRow({
			props: callWith({ route: 'simulated', reason: 'served_from_world' }),
		});

		expect(getByTestId('agent-tool-call-route-toggle')).toHaveAttribute('type', 'button');
	});

	it('collapses again on a second click', async () => {
		const user = userEvent.setup();
		const { container, getByTestId, queryByTestId } = renderRow({
			props: callWith({ route: 'simulated', reason: 'served_from_world' }),
		});

		const details = await expand(container);
		await user.click(getByTestId('agent-tool-call-route-toggle'));

		expect(getByTestId('agent-tool-call-route-toggle')).toHaveAttribute('aria-expanded', 'false');
		await waitFor(() => expect(details).not.toBeVisible());
		// A simulated call loses its icon again when it closes.
		expect(queryByTestId('agent-tool-call-route-icon')).not.toBeInTheDocument();
	});

	it.each([
		['Enter', '{Enter}'],
		['Space', ' '],
	])('expands and collapses with %s', async (_name, key) => {
		const user = userEvent.setup();
		const { getByTestId } = renderRow({
			props: callWith({ route: 'blocked', reason: 'simulator_unavailable' }),
		});

		await user.tab();
		const toggle = getByTestId('agent-tool-call-route-toggle');
		const details = getByTestId('agent-tool-call-route-details');
		expect(toggle).toHaveFocus();

		await user.keyboard(key);
		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await waitFor(() => expect(details).toBeVisible());
		expect(getByTestId('agent-tool-call-route-next-step')).toHaveTextContent(
			BLOCKED_NEXT_STEPS.simulator_unavailable,
		);

		await user.keyboard(key);
		expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await waitFor(() => expect(details).not.toBeVisible());
	});

	it('is not expandable and shows no icon without a simulation result', () => {
		const { getByTestId, queryByTestId, queryByRole } = renderRow({ props: callWith() });

		expect(getByTestId('agent-tool-call-route-tool-name')).toHaveTextContent('Send Slack message');
		expect(queryByTestId('agent-tool-call-route-toggle')).not.toBeInTheDocument();
		expect(queryByRole('button')).not.toBeInTheDocument();
		expect(queryByTestId('agent-tool-call-route-icon')).not.toBeInTheDocument();
	});

	it('becomes expandable when a pending call gets its result', async () => {
		const { queryByTestId, getByTestId, rerender } = renderRow({ props: callWith() });
		expect(queryByTestId('agent-tool-call-route-toggle')).not.toBeInTheDocument();

		await rerender(callWith({ route: 'simulated_made_up', reason: 'invented_by_llm' }));

		expect(getByTestId('agent-tool-call-route-toggle')).toHaveAttribute('aria-expanded', 'false');
		expect(getByTestId('agent-tool-call-route-icon')).toBeInTheDocument();
	});

	it.each(['future_route', 'constructor', 'toString', 'simulator_gap'])(
		'is not expandable and shows no icon for a route this client does not know (%s)',
		(route) => {
			const { getByTestId, queryByTestId } = renderRow({
				props: callWith(unknownSimulation(route, 'served_from_world')),
			});

			expect(getByTestId('agent-tool-call-route-tool-name')).toHaveTextContent(
				'Send Slack message',
			);
			expect(getByTestId('agent-tool-call-route-row')).not.toHaveAttribute('data-route');
			expect(queryByTestId('agent-tool-call-route-toggle')).not.toBeInTheDocument();
			expect(queryByTestId('agent-tool-call-route-icon')).not.toBeInTheDocument();
		},
	);

	it('keeps the route for a reason this client does not know', async () => {
		const { container } = renderRow({
			props: callWith(unknownSimulation('simulated', 'future_reason')),
		});

		const details = await expand(container);

		expect(within(details).getByTestId('agent-tool-call-route-details-label')).toHaveTextContent(
			'Simulated',
		);
		expect(within(details).queryByTestId('agent-tool-call-route-reason')).not.toBeInTheDocument();
	});

	it.each(['reason_from_a_newer_server', 'constructor', 'toString', 'served_from_world'])(
		'falls back to the generic next step for a blocked call with reason %s',
		async (reason) => {
			const { container, getByRole } = renderRow({
				props: callWith(unknownSimulation('blocked', reason)),
			});

			// Nothing ran, so the mark shows before the row is opened.
			expect(getByRole('img', { name: 'Blocked' })).toBeInTheDocument();
			const details = await expand(container);

			expect(within(details).getByTestId('agent-tool-call-route-next-step')).toHaveTextContent(
				FALLBACK_NEXT_STEP,
			);
		},
	);

	it.each([
		['with', { route: 'simulated', reason: 'served_from_world' } as ToolCallSimulation],
		['without', undefined],
	])('keeps the full name of a long tool on hover %s a simulation result', (_name, simulation) => {
		const { getByTestId } = renderRow({ props: callWith(simulation, LONG_TOOL_NAME) });

		const name = getByTestId('agent-tool-call-route-tool-name');
		expect(name).toHaveTextContent(LONG_TOOL_NAME);
		expect(name).toHaveAttribute('title', LONG_TOOL_NAME);
	});
});

describe('AgentToolCallRouteList', () => {
	const calls: AgentToolCallRouteItem[] = [
		{
			toolCallId: 'call-1',
			toolName: 'Search the knowledge base',
			simulation: { route: 'simulated', reason: 'served_from_world' },
		},
		{
			toolCallId: 'call-2',
			toolName: LONG_TOOL_NAME,
			simulation: { route: 'simulated', reason: 'served_from_world' },
		},
		{
			toolCallId: 'call-3',
			toolName: 'Create Zendesk ticket',
			simulation: { route: 'simulated_made_up', reason: 'invented_by_llm' },
		},
		{
			toolCallId: 'call-4',
			toolName: 'Send Slack message',
			simulation: {
				route: 'blocked',
				reason: 'unsupported_by_simulator',
				detail: 'The simulator does not support this call yet.',
			},
		},
		{
			toolCallId: 'call-5',
			toolName: 'Run custom code',
			simulation: { route: 'blocked', reason: 'not_simulatable' },
		},
		{ toolCallId: 'call-6', toolName: 'Still running' },
	];

	function expandedStates(toggles: HTMLElement[]) {
		return toggles.map((toggle) => toggle.getAttribute('aria-expanded'));
	}

	it('shows each call of a turn in order, marking made-up and blocked calls while collapsed', () => {
		const { getAllByTestId } = renderList({ props: { calls } });

		const items = getAllByTestId('agent-tool-call-route-item');
		expect(items.map((item) => item.getAttribute('data-tool-call-id'))).toEqual([
			'call-1',
			'call-2',
			'call-3',
			'call-4',
			'call-5',
			'call-6',
		]);
		expect(
			items.map(
				(item) =>
					within(item).queryByTestId('agent-tool-call-route-icon')?.getAttribute('data-variant') ??
					null,
			),
		).toEqual([null, null, 'simulated_made_up', null, 'blocked', null]);
	});

	it('shows the route icon of a call once it is expanded', async () => {
		// A simulator gap (call-4) does not share the blocked icon.
		const { getAllByTestId } = renderList({ props: { calls } });
		const items = getAllByTestId('agent-tool-call-route-item');

		await expand(items[0]);
		await expand(items[3]);

		expect(
			within(items[0]).getByTestId('agent-tool-call-route-icon').getAttribute('data-variant'),
		).toBe('simulated');
		expect(
			within(items[3]).getByTestId('agent-tool-call-route-icon').getAttribute('data-variant'),
		).toBe('simulator_gap');
	});

	it('starts with every call collapsed and no explanation shown', () => {
		const { getAllByTestId } = renderList({ props: { calls } });

		expect(expandedStates(getAllByTestId('agent-tool-call-route-toggle'))).toEqual([
			'false',
			'false',
			'false',
			'false',
			'false',
		]);
		for (const details of getAllByTestId('agent-tool-call-route-details')) {
			expect(details).not.toBeVisible();
		}
	});

	it('expands one call without expanding the others', async () => {
		const { getAllByTestId } = renderList({ props: { calls } });

		const details = await expand(getAllByTestId('agent-tool-call-route-item')[3]);

		expect(details).toHaveTextContent(REASON_TEXT.unsupported_by_simulator);
		expect(details).toHaveTextContent('The simulator does not support this call yet.');
		expect(details).toHaveTextContent(BLOCKED_NEXT_STEPS.unsupported_by_simulator);
		const allDetails = getAllByTestId('agent-tool-call-route-details');
		expect(allDetails).toHaveLength(5);
		const visible = allDetails.filter((element) => element.closest('[hidden]') === null);
		expect(visible).toEqual([details]);
		expect(expandedStates(getAllByTestId('agent-tool-call-route-toggle'))).toEqual([
			'false',
			'false',
			'false',
			'true',
			'false',
		]);
	});

	it('gives every expandable row its own details region', () => {
		const { getAllByTestId } = renderList({ props: { calls } });

		const ids = getAllByTestId('agent-tool-call-route-toggle').map((toggle) =>
			toggle.getAttribute('aria-controls'),
		);
		expect(ids.every(Boolean)).toBe(true);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('shows a call without a simulation result as a plain row', () => {
		const { getAllByTestId } = renderList({ props: { calls } });

		const lastItem = getAllByTestId('agent-tool-call-route-item')[5];
		expect(within(lastItem).getByText('Still running')).toBeInTheDocument();
		expect(within(lastItem).queryByTestId('agent-tool-call-route-toggle')).not.toBeInTheDocument();
		expect(within(lastItem).queryByTestId('agent-tool-call-route-icon')).not.toBeInTheDocument();
	});

	it('renders an empty list for a turn without tool calls', () => {
		const { getByTestId, queryAllByTestId } = renderList({ props: { calls: [] } });

		expect(getByTestId('agent-tool-call-route-list')).toBeInTheDocument();
		expect(queryAllByTestId('agent-tool-call-route-item')).toHaveLength(0);
	});
});
