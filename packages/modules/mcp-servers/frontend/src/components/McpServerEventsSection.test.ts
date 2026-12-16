import type { McpServerEventTypeResponse } from '@n8n/api-types';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotNodeToolSettingsProps,
	type SlotToolConnectionItem,
	type TypeDescriptions,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { defineComponent } from 'vue';

import McpServerEventsSection from './McpServerEventsSection.vue';

type INode = SlotNodeToolSettingsProps['initialNode'];
type NodeTypeDescription = ReturnType<TypeDescriptions['nodeTypes']>[number];

const api = vi.hoisted(() => ({
	listMcpServerEvents: vi.fn(),
	addMcpServerEvent: vi.fn(),
	updateMcpServerEvent: vi.fn(),
	removeMcpServerEvent: vi.fn(),
	sendTestMcpServerEvent: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const copy = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useClipboard', async () => {
	const { ref } = await import('vue');
	return { useClipboard: () => ({ copy, copied: ref(false) }) };
});

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRouter: () => ({
		resolve: (location: { params?: { workflowId?: string } }) => ({
			href: `/workflow/${location.params?.workflowId}`,
		}),
	}),
}));

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';

function eventType(
	overrides: Partial<McpServerEventTypeResponse> = {},
): McpServerEventTypeResponse {
	return {
		id: '0190a8d6-4a2e-7000-8000-0000000000e1',
		serverId: SERVER_ID,
		name: 'incident.opened',
		description: 'A customer opens an incident.',
		source: 'workflow',
		builtinKind: null,
		filters: [{ name: 'severity', description: 'How bad it is', options: ['low', 'critical'] }],
		payloadExample: { severity: 'critical' },
		workflowId: null,
		triggerNodeType: null,
		triggerNodeName: null,
		triggerUrl: null,
		active: true,
		occurrenceCount: 4,
		lastOccurredAt: null,
		createdAt: '2026-12-16T10:00:00.000Z',
		updatedAt: '2026-12-16T10:00:00.000Z',
		...overrides,
	};
}

const TRIGGER_EVENT = eventType({
	id: '0190a8d6-4a2e-7000-8000-0000000000e2',
	name: 'webhook.received',
	source: 'trigger',
	workflowId: 'wf-9',
	triggerNodeType: 'n8n-nodes-base.webhook',
	triggerNodeName: 'Webhook',
	triggerUrl: 'https://acme.n8n.cloud/webhook/incidents',
	active: false,
	filters: [],
	payloadExample: null,
});

function nodeType(name: string, displayName: string, group: string[]) {
	return { name, displayName, version: [2, 2.1], group, description: '' } as NodeTypeDescription;
}

const typeDescriptions: TypeDescriptions = {
	load: vi.fn(async () => {}),
	nodeTypes: () => [
		nodeType('n8n-nodes-base.webhook', 'Webhook', ['trigger']),
		nodeType('n8n-nodes-base.manualTrigger', 'Manual Trigger', ['trigger']),
		nodeType('n8n-nodes-base.slack', 'Slack', ['output']),
	],
	toolNodeTypes: vi.fn(async () => []),
	credentialTypeDisplayName: () => undefined,
};

const AgentModalMultiStepStub = defineComponent({
	props: {
		open: { type: Boolean, default: false },
		step: { type: String, default: 'select' },
		title: { type: String, default: '' },
		showBack: { type: Boolean, default: false },
		showFooter: { type: Boolean, default: false },
	},
	emits: ['update:open', 'back'],
	template: `<div v-if="open" role="dialog" :data-step="step">
		<button v-if="showBack" data-test-id="add-modal-back" @click="$emit('back')">Back</button>
		<h2 data-test-id="add-modal-title">{{ title }}</h2>
		<slot />
		<footer v-if="showFooter"><slot name="footerActions" /></footer>
	</div>`,
});

const ToolsConnectionModalStub = defineComponent({
	props: { items: { type: Array as () => SlotToolConnectionItem[], default: () => [] } },
	emits: ['connect', 'open-detail'],
	template: `<div data-test-id="trigger-list">
		<button
			v-for="item in items"
			:key="item.id"
			data-test-id="trigger-row"
			@click="$emit('connect', item)"
		>{{ item.title }}</button>
	</div>`,
});

const settingsNode = { current: null as INode | null };
const NodeToolSettingsStub = defineComponent({
	props: ['initialNode', 'existingToolNames', 'projectId'],
	emits: ['update:valid', 'update:node-name'],
	setup(props, { expose }) {
		settingsNode.current = {
			...(props.initialNode as INode),
			parameters: { path: 'incidents' },
			credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Header' } },
		};
		expose({ getNode: () => settingsNode.current, handleChangeName: vi.fn() });
	},
	template: `<div data-test-id="trigger-settings">
		<button data-test-id="make-valid" @click="$emit('update:valid', true)" />
	</div>`,
});

const NodeTypeIconStub = defineComponent({
	props: ['nodeType'],
	template: '<span data-test-id="node-type-icon">{{ nodeType?.name }}</span>',
});

const renderComponent = createComponentRenderer(McpServerEventsSection, {
	props: { projectId: PROJECT_ID, serverId: SERVER_ID, canUpdate: true },
});

async function render(props: Record<string, unknown> = {}) {
	const result = renderComponent({ props });
	await waitFor(() => expect(api.listMcpServerEvents).toHaveBeenCalled());
	return result;
}

async function openAddModal() {
	await userEvent.click(await screen.findByTestId('mcp-server-add-event'));
	return await screen.findByTestId('mcp-event-add-sources');
}

beforeEach(() => {
	vi.clearAllMocks();
	componentRegistry.register('agent-modal-multi-step', AgentModalMultiStepStub);
	componentRegistry.register('tools-connection-modal', ToolsConnectionModalStub);
	componentRegistry.register('node-tool-settings', NodeToolSettingsStub);
	componentRegistry.register('node-type-icon', NodeTypeIconStub);
	capabilityRegistry.provide(capabilities.typeDescriptions, typeDescriptions);
	api.listMcpServerEvents.mockResolvedValue([eventType(), TRIGGER_EVENT]);
});

afterEach(() => {
	componentRegistry.clear();
	capabilityRegistry.clear();
});

describe('McpServerEventsSection', () => {
	it('shows one chip for each event type, with a warning on an event that does not occur', async () => {
		await render();

		const chips = await screen.findAllByTestId('mcp-event-chip');
		expect(chips.map((chip) => chip.dataset.eventName)).toEqual([
			'incident.opened',
			'webhook.received',
		]);
		expect(chips[0]).toHaveAttribute('data-warning', 'false');
		expect(chips[1]).toHaveAttribute('data-warning', 'true');
		expect(within(chips[1]).getByTestId('node-type-icon')).toHaveTextContent(
			'n8n-nodes-base.webhook',
		);
	});

	it('tells the number of event types after the load, an add, and a remove', async () => {
		api.addMcpServerEvent.mockResolvedValue(
			eventType({ id: '0190a8d6-4a2e-7000-8000-0000000000e6', name: 'workflow.failed' }),
		);
		api.removeMcpServerEvent.mockResolvedValue(undefined);
		const { emitted } = await render();
		await screen.findAllByTestId('mcp-event-chip');
		expect(emitted('changed')).toEqual([[2]]);

		await openAddModal();
		await userEvent.click(screen.getByTestId('mcp-event-add-source-builtin'));
		await userEvent.click(screen.getAllByTestId('mcp-event-add-builtin-button')[0]);
		await waitFor(() => expect(emitted('changed')).toEqual([[2], [3]]));

		await userEvent.click(screen.getByText('incident.opened'));
		await userEvent.click(await screen.findByTestId('mcp-event-dialog-remove'));
		await waitFor(() => expect(emitted('changed')).toEqual([[2], [3], [2]]));
	});

	it('shows the empty text and no add button to a person who cannot change the server', async () => {
		api.listMcpServerEvents.mockResolvedValue([]);
		await render({ canUpdate: false });

		expect(await screen.findByTestId('mcp-server-empty-events')).toHaveTextContent(
			'No events yet.',
		);
		expect(screen.queryByTestId('mcp-server-add-event')).not.toBeInTheDocument();
	});

	it('loads the event types again when the refresh key changes, and highlights the new one', async () => {
		api.listMcpServerEvents.mockResolvedValue([eventType()]);
		const { rerender } = await render({ refreshKey: 0 });
		await screen.findByTestId('mcp-event-chip');

		api.listMcpServerEvents.mockResolvedValue([eventType(), TRIGGER_EVENT]);
		await rerender({ refreshKey: 1 });

		await waitFor(() => expect(screen.getAllByTestId('mcp-event-chip')).toHaveLength(2));
		const [known, added] = screen.getAllByTestId('mcp-event-chip');
		expect(known).toHaveAttribute('data-highlighted', 'false');
		expect(added).toHaveAttribute('data-highlighted', 'true');
	});

	describe('add event', () => {
		it('offers the three sources', async () => {
			await render();
			const sources = await openAddModal();

			expect(sources).toHaveTextContent('From a trigger');
			expect(sources).toHaveTextContent('From a workflow or agent');
			expect(sources).toHaveTextContent('Built-in');
		});

		it('adds a built-in event with one click, and marks the ones the server has', async () => {
			const builtin = eventType({
				id: '0190a8d6-4a2e-7000-8000-0000000000e3',
				name: 'tool_run.finished',
				source: 'builtin',
				builtinKind: 'tool_run_finished',
			});
			api.listMcpServerEvents.mockResolvedValue([builtin]);
			const added = eventType({
				id: '0190a8d6-4a2e-7000-8000-0000000000e4',
				name: 'workflow.failed',
				source: 'builtin',
				builtinKind: 'workflow_failed',
			});
			api.addMcpServerEvent.mockResolvedValue(added);
			await render();
			await openAddModal();

			await userEvent.click(screen.getByTestId('mcp-event-add-source-builtin'));

			const has = screen.getByTestId('mcp-event-add-builtin-tool_run_finished');
			expect(has).toHaveTextContent('Added');
			expect(within(has).queryByTestId('mcp-event-add-builtin-button')).not.toBeInTheDocument();

			const offered = screen.getByTestId('mcp-event-add-builtin-workflow_failed');
			expect(offered).toHaveTextContent('workflow.failed');
			await userEvent.click(within(offered).getByTestId('mcp-event-add-builtin-button'));

			expect(api.addMcpServerEvent).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				source: 'builtin',
				builtinKind: 'workflow_failed',
			});
			await waitFor(() => expect(screen.getAllByTestId('mcp-event-chip')).toHaveLength(2));
			expect(screen.queryByTestId('mcp-event-add-builtin')).not.toBeInTheDocument();
		});

		it('adds an event that a workflow or an agent sends', async () => {
			api.addMcpServerEvent.mockResolvedValue(
				eventType({ id: '0190a8d6-4a2e-7000-8000-0000000000e5', name: 'order.shipped' }),
			);
			await render();
			await openAddModal();
			await userEvent.click(screen.getByTestId('mcp-event-add-source-workflow'));

			expect(screen.getByTestId('mcp-event-add-workflow-hint')).toHaveTextContent(
				'Add the Send MCP Event node to a workflow, or give the node to an agent as a tool.',
			);
			const confirm = screen.getByTestId('mcp-event-add-confirm');
			expect(confirm).toBeDisabled();

			const name = screen.getByTestId('mcp-event-name-input');
			await userEvent.type(name, 'incident.opened');
			expect(screen.getByTestId('mcp-event-name-error')).toHaveTextContent(
				'This server already has an event with this name.',
			);
			expect(confirm).toBeDisabled();

			await userEvent.clear(name);
			await userEvent.type(name, 'order.shipped');
			await userEvent.type(
				screen.getByTestId('mcp-event-description-input'),
				'An order leaves the warehouse.',
			);
			await userEvent.click(screen.getByTestId('mcp-event-filter-add'));
			await userEvent.type(screen.getByTestId('mcp-event-filter-name'), 'carrier');
			await userEvent.type(screen.getByTestId('mcp-event-filter-options'), 'dhl, ups');

			const payload = screen.getByTestId('mcp-event-payload-input');
			await fireEvent.update(payload, '{"carrier": ');
			expect(screen.getByTestId('mcp-event-payload-error')).toBeInTheDocument();
			expect(confirm).toBeDisabled();
			await fireEvent.update(payload, '{"carrier": "dhl"}');

			await userEvent.click(confirm);

			expect(api.addMcpServerEvent).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				source: 'workflow',
				name: 'order.shipped',
				description: 'An order leaves the warehouse.',
				filters: [{ name: 'carrier', description: '', options: ['dhl', 'ups'] }],
				payloadExample: { carrier: 'dhl' },
			});
			await waitFor(() => expect(screen.getAllByTestId('mcp-event-chip')).toHaveLength(3));
		});

		it('adds an event that a trigger node fires', async () => {
			api.listMcpServerEvents.mockResolvedValue([]);
			api.addMcpServerEvent.mockResolvedValue(TRIGGER_EVENT);
			await render();
			await openAddModal();
			await userEvent.click(screen.getByTestId('mcp-event-add-source-trigger'));

			// Only a trigger node that can start an event shows in the list.
			const rows = await screen.findAllByTestId('trigger-row');
			expect(rows.map((row) => row.textContent)).toEqual(['Webhook']);
			await userEvent.click(rows[0]);

			expect(await screen.findByTestId('trigger-settings')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-event-name-input')).toHaveValue('webhook.received');

			// The trigger node misses a required field: the modal tells the builder and adds nothing.
			await userEvent.click(screen.getByTestId('mcp-event-add-confirm'));
			expect(screen.getByTestId('mcp-event-add-validation-error')).toBeInTheDocument();
			expect(api.addMcpServerEvent).not.toHaveBeenCalled();

			await userEvent.click(screen.getByTestId('make-valid'));
			await userEvent.click(screen.getByTestId('mcp-event-add-confirm'));

			expect(api.addMcpServerEvent).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
				source: 'trigger',
				name: 'webhook.received',
				description: '',
				filters: [],
				node: {
					name: 'Webhook',
					nodeType: 'n8n-nodes-base.webhook',
					nodeTypeVersion: 2.1,
					nodeParameters: { path: 'incidents' },
					credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Header' } },
				},
			});
			await waitFor(() => expect(screen.getAllByTestId('mcp-event-chip')).toHaveLength(1));
		});

		it('shows the error and keeps the modal open when the add fails', async () => {
			api.addMcpServerEvent.mockRejectedValue(new Error('Limit reached'));
			await render();
			await openAddModal();
			await userEvent.click(screen.getByTestId('mcp-event-add-source-builtin'));

			await userEvent.click(screen.getAllByTestId('mcp-event-add-builtin-button')[0]);

			await waitFor(() =>
				expect(toast.showError).toHaveBeenCalledWith(expect.any(Error), 'Could not add the event'),
			);
			expect(screen.getByTestId('mcp-event-add-builtin')).toBeInTheDocument();
		});
	});

	describe('event detail', () => {
		async function openDetail(name: string) {
			await render();
			const chips = await screen.findAllByTestId('mcp-event-chip');
			await userEvent.click(chips.find((chip) => chip.dataset.eventName === name)!);
			return await screen.findByTestId('mcp-event-dialog');
		}

		it('shows the source, the counts, and a link to the workflow of a trigger event', async () => {
			const dialog = await openDetail('webhook.received');

			expect(within(dialog).getByTestId('mcp-event-dialog-source')).toHaveTextContent('Trigger');
			expect(within(dialog).getByTestId('mcp-event-dialog-source')).toHaveTextContent('Webhook');
			expect(within(dialog).getByTestId('mcp-event-dialog-occurrences')).toHaveTextContent('4');
			expect(within(dialog).getByTestId('mcp-event-dialog-last-occurrence')).toHaveTextContent(
				'Never',
			);
			expect(within(dialog).getByTestId('mcp-event-dialog-inactive')).toBeInTheDocument();
			expect(within(dialog).getByTestId('mcp-event-dialog-open-workflow')).toHaveAttribute(
				'href',
				'/workflow/wf-9',
			);
		});

		it('shows the URL of a webhook trigger with a copy button, and no link to a form', async () => {
			const dialog = await openDetail('webhook.received');

			const row = within(dialog).getByTestId('mcp-event-dialog-trigger-url');
			expect(row).toHaveTextContent('Trigger URL');
			expect(within(row).getByRole('textbox', { name: 'Trigger URL' })).toHaveValue(
				'https://acme.n8n.cloud/webhook/incidents',
			);
			expect(within(row).queryByTestId('mcp-event-dialog-open-form')).not.toBeInTheDocument();

			await userEvent.click(within(row).getByTestId('mcp-server-copy-field-button'));
			expect(copy).toHaveBeenCalledWith('https://acme.n8n.cloud/webhook/incidents');
		});

		it('links to the form of a form trigger in a new tab', async () => {
			api.listMcpServerEvents.mockResolvedValue([
				{
					...TRIGGER_EVENT,
					name: 'form.submitted',
					triggerNodeType: 'n8n-nodes-base.formTrigger',
					triggerNodeName: 'On form submission',
					triggerUrl: 'https://acme.n8n.cloud/form/feedback',
				},
			]);
			const dialog = await openDetail('form.submitted');

			const link = within(dialog).getByTestId('mcp-event-dialog-open-form');
			expect(link).toHaveTextContent('Open form');
			expect(link).toHaveAttribute('href', 'https://acme.n8n.cloud/form/feedback');
			expect(link).toHaveAttribute('target', '_blank');
			expect(link).toHaveAttribute('rel', 'noopener noreferrer');
		});

		it('shows no trigger URL for an event without one', async () => {
			const dialog = await openDetail('incident.opened');

			expect(within(dialog).queryByTestId('mcp-event-dialog-trigger-url')).not.toBeInTheDocument();
		});

		it('saves only the fields that the builder changed', async () => {
			const updated = eventType({ description: 'A customer opens an urgent incident.' });
			api.updateMcpServerEvent.mockResolvedValue(updated);
			const dialog = await openDetail('incident.opened');

			const description = within(dialog).getByTestId('mcp-event-description-input');
			await userEvent.clear(description);
			await userEvent.type(description, 'A customer opens an urgent incident.');
			await userEvent.click(screen.getByTestId('mcp-tool-dialog-save'));

			expect(api.updateMcpServerEvent).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				eventType().id,
				{ description: 'A customer opens an urgent incident.' },
			);
			await waitFor(() => expect(screen.queryByTestId('mcp-event-dialog')).not.toBeInTheDocument());
		});

		it('sends a test event with the example payload, and counts the occurrence', async () => {
			api.sendTestMcpServerEvent.mockResolvedValue({
				occurrence: { deliveryCount: 2, createdAt: '2026-12-16T11:00:00.000Z' },
			});
			const dialog = await openDetail('incident.opened');

			expect(within(dialog).getByTestId('mcp-event-dialog-test-payload')).toHaveValue(
				JSON.stringify({ severity: 'critical' }, null, 2),
			);
			await userEvent.click(within(dialog).getByTestId('mcp-event-dialog-send-test'));

			expect(api.sendTestMcpServerEvent).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				eventType().id,
				{ severity: 'critical' },
			);
			await waitFor(() =>
				expect(toast.showMessage).toHaveBeenCalledWith(
					expect.objectContaining({
						type: 'success',
						title: 'Event sent',
						message: 'n8n delivered the event to 2 subscriptions.',
					}),
				),
			);
			expect(within(dialog).getByTestId('mcp-event-dialog-occurrences')).toHaveTextContent('5');
		});

		it('removes the event type', async () => {
			api.removeMcpServerEvent.mockResolvedValue(undefined);
			await openDetail('incident.opened');

			await userEvent.click(screen.getByTestId('mcp-event-dialog-remove'));

			expect(api.removeMcpServerEvent).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
				SERVER_ID,
				eventType().id,
			);
			await waitFor(() => expect(screen.getAllByTestId('mcp-event-chip')).toHaveLength(1));
			expect(toast.showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Event removed', message: 'incident.opened' }),
			);
		});

		it('is read-only for a built-in event, and still sends a test event', async () => {
			api.listMcpServerEvents.mockResolvedValue([
				eventType({ name: 'workflow.failed', source: 'builtin', builtinKind: 'workflow_failed' }),
			]);
			const dialog = await openDetail('workflow.failed');

			expect(within(dialog).getByTestId('mcp-event-dialog-description-readonly')).toHaveTextContent(
				'A customer opens an incident.',
			);
			expect(within(dialog).queryByTestId('mcp-event-description-input')).not.toBeInTheDocument();
			expect(within(dialog).getByTestId('mcp-event-filter-readonly')).toHaveTextContent('severity');
			expect(screen.queryByTestId('mcp-tool-dialog-save')).not.toBeInTheDocument();
			expect(within(dialog).getByTestId('mcp-event-dialog-send-test')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-event-dialog-remove')).toBeInTheDocument();
		});

		it('offers no change, no test, and no remove to a person who cannot change the server', async () => {
			renderComponent({ props: { canUpdate: false } });
			await userEvent.click(await screen.findByText('incident.opened'));
			const dialog = await screen.findByTestId('mcp-event-dialog');

			expect(within(dialog).queryByTestId('mcp-event-description-input')).not.toBeInTheDocument();
			expect(within(dialog).queryByTestId('mcp-event-dialog-test')).not.toBeInTheDocument();
			expect(screen.queryByTestId('mcp-event-dialog-remove')).not.toBeInTheDocument();
			expect(screen.getByTestId('mcp-tool-dialog-close')).toBeInTheDocument();
		});
	});
});
