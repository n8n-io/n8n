import { afterEach, describe, it, expect, vi } from 'vitest';
import { defineComponent } from 'vue';
import { fireEvent, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';

import ToolRow from '../ToolRow.vue';
import {
	TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY,
	TOOL_ICON_AVATAR_RENDERER_KEY,
	type AgentConnectionItem,
	type CollectionConnectionItem,
	type McpServerConnectionItem,
	type NodeConnectionItem,
	type ServiceConnectionItem,
	type SkillConnectionItem,
	type WorkflowConnectionItem,
} from '../types';

const renderRow = createComponentRenderer(ToolRow);

/** Stand-in for the consumer-injected avatar tile — proves the socket without coupling. */
const AvatarRendererStub = defineComponent({
	props: {
		personalisation: { type: Object, required: true },
		size: { type: Number, required: true },
	},
	template: `<div data-test-id="avatar-stub">{{ personalisation.icon }}</div>`,
});

function render(
	item:
		| AgentConnectionItem
		| McpServerConnectionItem
		| NodeConnectionItem
		| ServiceConnectionItem
		| SkillConnectionItem
		| WorkflowConnectionItem,
) {
	return renderRow({ props: { item }, pinia: createTestingPinia() });
}

/** Mirrors a consumer that manages credentials inline, such as Instance AI. */
function renderWithAdapter(
	item: McpServerConnectionItem | NodeConnectionItem | WorkflowConnectionItem,
) {
	return renderRow({
		props: { item },
		pinia: createTestingPinia(),
		global: {
			provide: {
				[TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY as symbol]: {
					getCredentialsByType: () => [{ id: 'cred-1', name: 'Prod', type: 'mcpOAuth2Api' }],
					openNewCredential: vi.fn(),
					openExistingCredential: vi.fn(),
				},
			},
		},
	});
}

const baseMcp: McpServerConnectionItem = {
	id: 'mcp-1',
	kind: 'mcp-server',
	title: 'Notion',
	description: 'Connect to Notion',
	status: 'none',
	availableTools: [],
};

const baseNode: NodeConnectionItem = {
	id: 'node-1',
	kind: 'node',
	title: 'OpenAI',
	description: 'Talk to GPT',
	status: 'none',
	nodeTypeName: '@n8n/n8n-nodes-langchain.openAi',
};

const connectedMcp: McpServerConnectionItem = {
	...baseMcp,
	status: 'connected',
	credentials: [{ authType: 'mcpOAuth2Api', credentialId: 'cred-1', required: true }],
};

const baseWorkflow: WorkflowConnectionItem = {
	id: 'wf-1',
	kind: 'workflow',
	title: 'Summariser',
	status: 'none',
	workflowId: 'wf-1234',
};

const baseService: ServiceConnectionItem = {
	id: 'service-1',
	kind: 'service',
	title: 'Browser',
	description: 'Use a managed browser',
	status: 'none',
	serviceId: 'browser-use',
};

describe('ToolRow', () => {
	describe('collection rows', () => {
		const collection: CollectionConnectionItem = {
			id: 'collection:support',
			kind: 'collection',
			collectionId: 'support',
			title: 'Customer support',
			description: 'Refunds and pricing',
			status: 'none',
			attached: false,
			summary: '3 files',
		};

		function renderCollection(item: CollectionConnectionItem) {
			return renderRow({
				props: { item, connectLabel: 'Add collection', connectAriaLabel: 'Add Customer support' },
				pinia: createTestingPinia(),
			});
		}

		it('adds a collection that is not on the agent', async () => {
			const { getByRole, getByTestId, emitted } = renderCollection(collection);

			const add = getByRole('button', { name: 'Add Customer support' });
			expect(add).toHaveTextContent('Add collection');
			await userEvent.click(add);

			expect(emitted('connect')).toEqual([[collection]]);
			expect(getByTestId('tools-connection-row-summary')).toHaveTextContent('3 files');
		});

		it('disables only Add, with the reason in a tooltip, when the row has a reason', async () => {
			const blocked = { ...collection, addDisabledReason: 'Needs a code sandbox' };
			const { getByRole, findAllByText, emitted } = renderCollection(blocked);

			const add = getByRole('button', { name: 'Add Customer support' });
			expect(add).toHaveAttribute('aria-disabled', 'true');
			await userEvent.hover(add);
			expect(await findAllByText('Needs a code sandbox')).not.toHaveLength(0);

			await userEvent.click(add);
			expect(emitted('connect')).toBeUndefined();
		});

		it('keeps Remove usable on an added collection when the row has a reason', async () => {
			const added = { ...collection, attached: true, addDisabledReason: 'Needs a code sandbox' };
			const { getByTestId, emitted } = renderCollection(added);

			await userEvent.click(getByTestId('tools-connection-row-remove'));

			expect(emitted('disconnect')).toEqual([[added]]);
		});

		it('moves focus to the disabled Add when a focused Remove button turns into Add', async () => {
			const blocked = { ...collection, addDisabledReason: 'Needs a code sandbox' };
			const { getByTestId, rerender } = renderCollection({ ...blocked, attached: true });

			getByTestId('tools-connection-row-remove').focus();
			await userEvent.keyboard('{Enter}');
			await rerender({ item: blocked });

			await waitFor(() => expect(getByTestId('tools-connection-row-attach')).toHaveFocus());
		});

		describe('long names and descriptions', () => {
			const title = 'Customer support '.repeat(10).trim();
			const description = 'Refunds and pricing for every plan. '.repeat(20).trim();
			const tooltipStub = {
				props: ['content', 'disabled'],
				template:
					'<span><slot /><span v-if="!disabled" data-test-id="stub-tooltip-content"><slot name="content" /></span></span>',
			};

			function renderLong(size: { scroll: number; client: number }) {
				vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(size.scroll);
				vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(size.client);
				return renderRow({
					props: { item: { ...collection, title, description } },
					pinia: createTestingPinia(),
					global: { stubs: { N8nTooltip: tooltipStub } },
				});
			}

			afterEach(() => vi.restoreAllMocks());

			it('cuts the description and shows the full text on hover', async () => {
				const { getByTestId } = renderLong({ scroll: 80, client: 32 });

				const text = getByTestId('tools-connection-row-description');
				await waitFor(() => expect(text).toHaveAttribute('data-cut', 'true'));
				expect(
					text.parentElement?.querySelector('[data-test-id="stub-tooltip-content"]'),
				).toHaveTextContent(description);
				expect(text.className).toMatch(/descriptionClamped/);
			});

			it('cuts the name to one line and shows the full name on hover', async () => {
				vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
				vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
				const { getByTestId } = renderLong({ scroll: 20, client: 20 });

				const name = getByTestId('tools-connection-row-title');
				await waitFor(() => expect(name).toHaveAttribute('data-cut', 'true'));
				expect(name.className).toMatch(/titleClamped/);
				expect(
					name.parentElement?.querySelector('[data-test-id="stub-tooltip-content"]'),
				).toHaveTextContent(title);
			});

			it('shows no tooltip for a name and a description that fit', () => {
				const { getByTestId, queryByTestId } = renderLong({ scroll: 20, client: 20 });

				expect(getByTestId('tools-connection-row-title')).not.toHaveAttribute('data-cut');
				expect(queryByTestId('stub-tooltip-content')).toBeNull();
			});

			it('lets keyboard users focus a cut name and a cut description', async () => {
				vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
				vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
				const { getByTestId } = renderLong({ scroll: 80, client: 32 });

				await waitFor(() =>
					expect(getByTestId('tools-connection-row-title')).toHaveAttribute('tabindex', '0'),
				);
				expect(getByTestId('tools-connection-row-description')).toHaveAttribute('tabindex', '0');
			});

			it('keeps a name and a description that fit out of the tab order', () => {
				const { getByTestId } = renderLong({ scroll: 20, client: 20 });

				expect(getByTestId('tools-connection-row-title')).not.toHaveAttribute('tabindex');
				expect(getByTestId('tools-connection-row-description')).not.toHaveAttribute('tabindex');
			});
		});

		it('shows an added collection with a Remove action', async () => {
			const added = { ...collection, attached: true };
			const { getByTestId, emitted } = renderCollection(added);

			expect(getByTestId('tools-connection-row-added')).toHaveTextContent('Added');
			await userEvent.click(getByTestId('tools-connection-row-remove'));

			expect(emitted('disconnect')).toEqual([[added]]);
			expect(emitted('open-detail')).toBeUndefined();
		});

		it('moves focus to Remove when a focused add button turns into added', async () => {
			const { getByTestId, rerender } = renderCollection(collection);

			getByTestId('tools-connection-row-attach').focus();
			await userEvent.keyboard('{Enter}');
			await rerender({ item: { ...collection, attached: true } });

			await waitFor(() => expect(getByTestId('tools-connection-row-remove')).toHaveFocus());
		});

		it('moves focus to Add when a focused Remove button turns into Add', async () => {
			const { getByTestId, rerender } = renderCollection({ ...collection, attached: true });

			getByTestId('tools-connection-row-remove').focus();
			await userEvent.keyboard('{Enter}');
			await rerender({ item: collection });

			await waitFor(() => expect(getByTestId('tools-connection-row-attach')).toHaveFocus());
		});
	});

	describe('skill rows', () => {
		const skill: SkillConnectionItem = {
			id: 'skill:tone',
			kind: 'skill',
			skillId: 'tone',
			title: 'Support tone',
			status: 'none',
			attached: false,
		};

		function renderSkill(item: SkillConnectionItem) {
			return renderRow({
				props: {
					item,
					connectLabel: 'Add skill',
					connectAriaLabel: 'Add Support tone',
					connectedLabel: 'Added',
				},
				pinia: createTestingPinia(),
			});
		}

		it('adds a skill that is not on the agent', async () => {
			const { getByRole, emitted } = renderSkill(skill);

			const add = getByRole('button', { name: 'Add Support tone' });
			expect(add).toHaveTextContent('Add skill');
			await userEvent.click(add);

			expect(emitted('connect')).toEqual([[skill]]);
		});

		it('draws no icon on a skill row, also in a picker that does not set iconless', () => {
			const { container } = renderSkill(skill);

			expect(container.querySelector('[data-row-kind="skill"]')?.className).toMatch(/rowIconless/);
			expect(container.querySelector('[data-test-id="tools-connection-row-main"] svg')).toBeNull();
		});

		it('shows an added skill as static text with no action', () => {
			const { getByTestId, queryByTestId, getAllByRole } = renderSkill({
				...skill,
				attached: true,
			});

			expect(getByTestId('tools-connection-row-added')).toHaveTextContent('Added');
			expect(queryByTestId('tools-connection-row-attach')).toBeNull();
			// Only the row itself, which opens the skill, stays a button.
			expect(getAllByRole('button')).toEqual([getByTestId('tools-connection-row-main')]);
		});

		it('moves focus to the row when a focused add button turns into added', async () => {
			const { getByTestId, rerender } = renderSkill(skill);

			getByTestId('tools-connection-row-attach').focus();
			await userEvent.keyboard('{Enter}');
			await rerender({ item: { ...skill, attached: true } });

			await waitFor(() => expect(getByTestId('tools-connection-row-main')).toHaveFocus());
		});

		it('leaves focus alone when the add button did not have it', async () => {
			const { getByTestId, rerender } = renderSkill(skill);

			await fireEvent.click(getByTestId('tools-connection-row-attach'));
			await rerender({ item: { ...skill, attached: true } });

			expect(getByTestId('tools-connection-row-main')).not.toHaveFocus();
		});

		it('shows the footer outside the row button', async () => {
			const { getByTestId, emitted } = renderRow({
				props: { item: skill },
				slots: { footer: '<a href="#" data-test-id="row-footer-link">Footer link</a>' },
				pinia: createTestingPinia(),
			});

			const link = getByTestId('row-footer-link');
			expect(getByTestId('tools-connection-row-main')).not.toContainElement(link);

			await userEvent.click(link);

			expect(emitted('open-detail')).toBeUndefined();
		});

		describe('long descriptions', () => {
			const description = 'Write every answer in a calm tone. '.repeat(20).trim();
			const tooltipStub = {
				props: ['content', 'disabled'],
				template:
					'<span><slot /><span v-if="!disabled" data-test-id="stub-tooltip-content"><slot name="content" /></span></span>',
			};

			function renderLong(heights: { scrollHeight: number; clientHeight: number }) {
				vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(
					heights.scrollHeight,
				);
				vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(
					heights.clientHeight,
				);
				return renderRow({
					props: { item: { ...skill, description } },
					pinia: createTestingPinia(),
					global: { stubs: { N8nTooltip: tooltipStub } },
				});
			}

			afterEach(() => vi.restoreAllMocks());

			it('cuts the description and shows the full text on hover', async () => {
				const { getByTestId, findByTestId } = renderLong({ scrollHeight: 80, clientHeight: 32 });

				const text = getByTestId('tools-connection-row-description');
				await waitFor(() => expect(text).toHaveAttribute('data-cut', 'true'));
				await userEvent.hover(text);

				expect(await findByTestId('stub-tooltip-content')).toHaveTextContent(description);
			});

			it('keeps a cut description out of the tab order, because the row is a button', async () => {
				const { getByTestId } = renderLong({ scrollHeight: 80, clientHeight: 32 });

				const text = getByTestId('tools-connection-row-description');
				await waitFor(() => expect(text).toHaveAttribute('data-cut', 'true'));
				expect(text).not.toHaveAttribute('tabindex');
			});

			it('shows no tooltip for a description that fits', async () => {
				const { getByTestId, queryByTestId } = renderLong({ scrollHeight: 32, clientHeight: 32 });

				await userEvent.hover(getByTestId('tools-connection-row-description'));

				expect(queryByTestId('stub-tooltip-content')).toBeNull();
			});
		});

		it('falls back to the shared labels', () => {
			const detached = render(skill);
			expect(detached.getByTestId('tools-connection-row-attach')).toHaveTextContent('Add');
			detached.unmount();

			const attached = render({ ...skill, attached: true });
			expect(attached.getByTestId('tools-connection-row-added')).toHaveTextContent('Added');
		});
	});

	it('shows a Connect button for an available mcp-server and emits connect on click', async () => {
		const { getByTestId, emitted } = render(baseMcp);

		const connect = getByTestId('tools-connection-row-connect');
		expect(connect.textContent).toContain('Connect');

		await fireEvent.click(connect);
		expect(emitted().connect?.[0]).toEqual([baseMcp]);
		expect(emitted()['open-detail']).toBeUndefined();
	});

	it('emits first-credential-connect when the standalone Connect button is used for an item with credentials', async () => {
		const item: McpServerConnectionItem = {
			...baseMcp,
			credentials: [{ authType: 'mcpOAuth2Api', required: true }],
		};
		const { getByTestId, emitted } = render(item);

		await fireEvent.click(getByTestId('tools-connection-row-connect'));

		expect(emitted()['first-credential-connect']?.[0]).toEqual([item]);
		expect(emitted().connect?.[0]).toEqual([item]);
	});

	it.each([
		['node', baseNode],
		['workflow', baseWorkflow],
	])('leaves a %s row to the row click, with no button repeating it', (_kind, item) => {
		const { queryByTestId } = render(item);

		expect(queryByTestId('tools-connection-row-connect')).toBeNull();
		expect(queryByTestId('tools-connection-row-install')).toBeNull();
	});

	it('shows the credential picker for a connected item when an adapter is provided', () => {
		const { getByTestId } = renderWithAdapter(connectedMcp);

		expect(getByTestId('tool-credential-picker')).toBeTruthy();
	});

	it('shows the credential picker for a Gateway credits server when the user has no credential', () => {
		const { getByTestId, queryByTestId } = renderRow({
			props: {
				item: {
					...baseMcp,
					credentials: [
						{ authType: 'n8nConnectFirecrawlMcpAiGatewayApi', aiGateway: true },
						{ authType: 'firecrawlMcpOAuth2Api' },
					],
				},
			},
			pinia: createTestingPinia(),
			global: {
				provide: {
					[TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY as symbol]: {
						getCredentialsByType: () => [],
						openNewCredential: vi.fn(),
						openExistingCredential: vi.fn(),
					},
				},
			},
		});

		expect(getByTestId('tool-credential-picker')).toBeTruthy();
		expect(queryByTestId('tools-connection-row-connect')).toBeNull();
	});

	it('shows a static connected marker when the item does not use credentials', () => {
		const item = { ...connectedMcp, credentials: undefined };
		const { getByTestId, queryByTestId } = renderWithAdapter(item);

		expect(getByTestId('tools-connection-row-connected')).toBeTruthy();
		expect(queryByTestId('tool-credential-picker')).toBeNull();
	});

	it('shows a static connected marker when no credential adapter is provided', () => {
		// The picker cannot list or create anything without an adapter, so
		// consumers that manage credentials elsewhere get status only.
		const { getByTestId, queryByTestId } = render(connectedMcp);

		expect(getByTestId('tools-connection-row-connected')).toBeTruthy();
		expect(queryByTestId('tool-credential-picker')).toBeNull();
		// Crucially not a Connect button — the tool is already connected.
		expect(queryByTestId('tools-connection-row-connect')).toBeNull();
	});

	it('suppresses row and connect actions while connecting', async () => {
		const item = { ...baseMcp, status: 'connecting' as const };
		const { getByTestId, queryByTestId, emitted } = render(item);

		expect(getByTestId('tools-connection-row-connecting')).toHaveTextContent('Connecting');
		expect(getByTestId('tools-connection-row-main')).toBeDisabled();
		expect(queryByTestId('tools-connection-row-connect')).toBeNull();

		await fireEvent.click(getByTestId('tools-connection-row-main'));
		expect(emitted()['open-detail']).toBeUndefined();
	});

	it('emits open-detail when the main row action is clicked', async () => {
		const { getByTestId, emitted } = render(baseMcp);

		await fireEvent.click(getByTestId('tools-connection-row-main'));

		expect(emitted()['open-detail']?.[0]).toEqual([baseMcp]);
	});

	it('emits open-detail when the main row action is keyboard activated', async () => {
		const { getByTestId, emitted } = render(baseMcp);

		getByTestId('tools-connection-row-main').focus();
		await userEvent.keyboard('{Enter}');

		expect(emitted()['open-detail']?.[0]).toEqual([baseMcp]);
	});

	it('does not fire open-detail when clicking the Connect action', async () => {
		const { getByTestId, emitted } = render(baseMcp);

		await fireEvent.click(getByTestId('tools-connection-row-connect'));
		expect(emitted().connect).toHaveLength(1);
		expect(emitted()['open-detail']).toBeUndefined();
	});

	it('emits open-detail when a node row is clicked', async () => {
		const { getByTestId, emitted } = render(baseNode);

		await fireEvent.click(getByTestId('tools-connection-row-main'));
		expect(emitted()['open-detail']?.[0]).toEqual([baseNode]);
	});

	it('uses an explicit Set up action for an available service', async () => {
		const { getByTestId, emitted } = render(baseService);

		expect(getByTestId('tools-connection-row-main').tagName).toBe('DIV');
		expect(getByTestId('tools-connection-row-service-action')).toHaveTextContent('Set up');

		await fireEvent.click(getByTestId('tools-connection-row-main'));
		expect(emitted()['open-detail']).toBeUndefined();

		await fireEvent.click(getByTestId('tools-connection-row-service-action'));
		expect(emitted()['open-detail']?.[0]).toEqual([baseService]);
	});

	it('uses an explicit Settings action for a connected service', () => {
		const { getByTestId } = render({ ...baseService, status: 'connected' });

		expect(getByTestId('tools-connection-row-service-action')).toHaveTextContent('Settings');
	});

	it('keeps row actions as sibling interactive controls', () => {
		const { getByTestId } = render(baseMcp);

		expect(getByTestId('tools-connection-row').getAttribute('role')).toBeNull();
		expect(getByTestId('tools-connection-row-main').tagName).toBe('BUTTON');
		expect(
			getByTestId('tools-connection-row-main').contains(
				getByTestId('tools-connection-row-connect'),
			),
		).toBe(false);
	});

	it('renders a file-type iconSource as an N8nNodeIcon img', () => {
		const item: NodeConnectionItem = {
			...baseNode,
			iconSource: { type: 'file', src: 'https://cdn/openai.svg' },
		};
		const { container } = render(item);
		const img = container.querySelector('img');
		expect(img).not.toBeNull();
		expect(img?.getAttribute('src')).toBe('https://cdn/openai.svg');
	});

	it('renders an icon-type iconSource as a glyph rather than an img', () => {
		const item: NodeConnectionItem = {
			...baseNode,
			iconSource: { type: 'icon', name: 'bolt' },
		};
		const { container } = render(item);
		const img = container.querySelector('img');
		expect(img).toBeNull();
	});

	it('renders the injected avatar renderer when an agent row carries an avatar iconSource', () => {
		const item: AgentConnectionItem = {
			id: 'agent-1',
			kind: 'agent',
			agentId: 'agent-1',
			title: 'Researcher',
			status: 'none',
			iconSource: {
				type: 'avatar',
				personalisation: {
					icon: 'rocket',
					gradient: { from: '#FF1500', to: '#FF6900', angle: 135, fromStop: 0, toStop: 100 },
				},
			},
		};
		const { getByTestId } = renderRow({
			props: { item },
			pinia: createTestingPinia(),
			global: {
				// Mirrors the agents feature providing its personalisation tile.
				provide: { [TOOL_ICON_AVATAR_RENDERER_KEY as symbol]: AvatarRendererStub },
			},
		});

		expect(getByTestId('avatar-stub')).toHaveTextContent('rocket');
	});

	it('degrades to the fallback icon when no avatar renderer is injected', () => {
		const item: AgentConnectionItem = {
			id: 'agent-1',
			kind: 'agent',
			agentId: 'agent-1',
			title: 'Researcher',
			status: 'none',
			iconSource: {
				type: 'avatar',
				personalisation: {
					icon: 'rocket',
					gradient: { from: '#FF1500', to: '#FF6900', angle: 135, fromStop: 0, toStop: 100 },
				},
			},
		};
		const { getByTestId, queryByTestId, container } = render(item);

		expect(queryByTestId('avatar-stub')).toBeNull();
		expect(getByTestId('tools-connection-row-main')).toHaveTextContent('Researcher');
		expect(container.querySelector('img')).toBeNull();
	});

	it('renders the placeholder icon when iconSource is absent', () => {
		const { container } = render(baseNode);
		const img = container.querySelector('img');
		expect(img).toBeNull();
	});

	it('offers Install for an uninstalled community node', async () => {
		const item: NodeConnectionItem = { ...baseNode, verified: true, communityPreview: true };
		const { getByTestId, queryByTestId, emitted } = render(item);

		expect(getByTestId('tools-connection-row-verified-badge')).toBeTruthy();
		expect(queryByTestId('tools-connection-row-connect')).toBeNull();

		const install = getByTestId('tools-connection-row-install');
		expect(install.textContent).toContain('Install');

		await fireEvent.click(install);
		expect(emitted().connect?.[0]).toEqual([item]);
	});

	it('renders a Free credits pill for a gateway-backed item and no Connect button', () => {
		const item: NodeConnectionItem = { ...baseNode, freeCredits: true };
		const { getByTestId, queryByTestId } = render(item);

		const pill = getByTestId('tools-connection-row-free-credits');
		expect(pill.textContent).toContain('Free credits');
		// Gateway tools are ready to use: added, never connected.
		expect(queryByTestId('tools-connection-row-connect')).toBeNull();
	});

	it('omits the Free credits pill for a regular item', () => {
		const { queryByTestId } = render(baseNode);
		expect(queryByTestId('tools-connection-row-free-credits')).toBeNull();
	});

	it('shows the warning of a workflow row', () => {
		const { getByTestId } = render({ ...baseWorkflow, warning: 'Not published' });
		expect(getByTestId('tools-connection-row-warning').textContent).toContain('Not published');
	});

	it('keeps the verified badge on an installed community node', () => {
		const item: NodeConnectionItem = { ...baseNode, verified: true };
		const { getByTestId, queryByTestId } = render(item);

		// The badge tracks "reviewed by n8n", not install state.
		expect(getByTestId('tools-connection-row-verified-badge')).toBeTruthy();
		expect(queryByTestId('tools-connection-row-install')).toBeNull();
	});

	it('blocks the install action when the user cannot install community nodes', async () => {
		const item: NodeConnectionItem = {
			...baseNode,
			verified: true,
			communityPreview: true,
			installDisabled: true,
		};
		const { getByTestId, emitted } = render(item);

		const install = getByTestId('tools-connection-row-install');
		expect(install).toHaveAttribute('aria-disabled', 'true');
		expect(install).not.toBeDisabled();
		expect(install).toHaveAccessibleDescription(
			'Ask an administrator to install this community node',
		);
		expect(document.getElementById(install.getAttribute('aria-describedby')!)).toBeVisible();

		await fireEvent.click(install);
		expect(emitted().connect).toBeUndefined();
	});

	describe('disabled rows', () => {
		const disabledWorkflow: WorkflowConnectionItem = {
			...baseWorkflow,
			disabled: true,
			disabledReason: "Contains nodes that aren't supported as agent tools (Wait, Form)",
		};

		it('shows the disabled reason as plain text', () => {
			const { getByTestId } = renderRow({
				props: {
					item: { ...disabledWorkflow, disabledReason: 'Rename <img src=x>_tag first' },
				},
				pinia: createTestingPinia(),
				global: {
					stubs: {
						N8nTooltip: {
							props: ['content'],
							template:
								'<span><slot /><span data-test-id="stub-tooltip-content"><span v-html="content" /><slot name="content" /></span></span>',
						},
					},
				},
			});

			const content = getByTestId('stub-tooltip-content');
			expect(content.querySelector('img')).toBeNull();
			expect(content).toHaveTextContent('Rename <img src=x>_tag first');
		});

		it('renders a disabled marker instead of a connect/install action', () => {
			const { getByTestId, queryByTestId } = render(disabledWorkflow);

			expect(getByTestId('tools-connection-row-disabled')).toBeTruthy();
			// A disabled row never offers a connect or install action.
			expect(queryByTestId('tools-connection-row-connect')).toBeNull();
			expect(queryByTestId('tools-connection-row-install')).toBeNull();
		});

		it('does not emit open-detail when the main row action is clicked', async () => {
			const { getByTestId, emitted } = render(disabledWorkflow);

			await fireEvent.click(getByTestId('tools-connection-row-main'));

			expect(emitted()['open-detail']).toBeUndefined();
		});

		it('renders the main action button as disabled', () => {
			const { getByTestId } = render(disabledWorkflow);

			expect(getByTestId('tools-connection-row-main')).toBeDisabled();
		});
	});

	describe('restricted rows', () => {
		const restrictedNode: NodeConnectionItem = {
			...baseNode,
			restriction: { name: baseNode.nodeTypeName, available: false, scope: 'instance' },
		};

		it('renders a lock instead of a connect or install action', () => {
			const { getByTestId, queryByTestId } = render(restrictedNode);

			expect(getByTestId('node-restricted-icon')).toBeTruthy();
			expect(queryByTestId('tools-connection-row-connect')).toBeNull();
			expect(queryByTestId('tools-connection-row-install')).toBeNull();
			expect(queryByTestId('tools-connection-row-disabled')).toBeNull();
		});

		it('keeps the main action focusable but marks it disabled for assistive tech', () => {
			const { getByTestId } = render(restrictedNode);

			const main = getByTestId('tools-connection-row-main');
			expect(main).not.toBeDisabled();
			expect(main.getAttribute('aria-disabled')).toBe('true');
		});

		it('emits nothing on click or keyboard activation', async () => {
			const { getByTestId, emitted } = render(restrictedNode);

			const main = getByTestId('tools-connection-row-main');
			await fireEvent.click(main);
			main.focus();
			await userEvent.keyboard('{Enter}');

			expect(emitted()['open-detail']).toBeUndefined();
			expect(emitted().connect).toBeUndefined();
		});

		it('opens the detail of a connected restricted row', async () => {
			const { getByTestId, emitted } = render({ ...restrictedNode, status: 'connected' });

			const main = getByTestId('tools-connection-row-main');
			expect(main.getAttribute('aria-disabled')).toBeNull();
			await fireEvent.click(main);

			expect(emitted()['open-detail']?.[0]).toEqual([{ ...restrictedNode, status: 'connected' }]);
		});

		it('shows the lock, not the install action, for a restricted community node', () => {
			const item: NodeConnectionItem = {
				...restrictedNode,
				verified: true,
				communityPreview: true,
			};
			const { getByTestId, queryByTestId } = render(item);

			expect(getByTestId('node-restricted-icon')).toBeTruthy();
			expect(getByTestId('tools-connection-row-verified-badge')).toBeTruthy();
			expect(queryByTestId('tools-connection-row-install')).toBeNull();
		});

		it('renders no lock for an unrestricted node', () => {
			const { queryByTestId } = render(baseNode);

			expect(queryByTestId('node-restricted-icon')).toBeNull();
		});
	});
});
