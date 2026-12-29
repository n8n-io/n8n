import type { AgentApprovalRoute } from '@n8n/api-types';
import { defineComponent, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useUIStore } from '@/app/stores/ui.store';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
	McpServerConnectionItem,
	McpToolSettings,
} from '@/features/shared/toolsConnection/types';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';

import AgentRegistryMcpConfigForm from '../components/AgentRegistryMcpConfigForm.vue';
import AgentApprovalRouteSelect from '../components/AgentApprovalRouteSelect.vue';
import McpConnectionStatusCallout from '@/features/shared/toolsConnection/McpConnectionStatusCallout.vue';
import McpToolPermissionsEditor from '@/features/shared/toolsConnection/McpToolPermissionsEditor.vue';
import type { AgentRegistryMcpModalData } from '../composables/useAgentRegistryMcpConfig';

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({ isAgentModuleActive: () => true }),
}));

const saveMock = vi.hoisted(() => vi.fn());
const useAgentRegistryMcpConfigMock = vi.hoisted(() => vi.fn());
const confirmRemove = vi.hoisted(() => vi.fn());
const baseTextMock = vi.hoisted(() => vi.fn((key: string) => key));

vi.mock('../composables/useAgentRegistryMcpConfig', () => ({
	MIN_AGENT_MCP_CONNECTION_TIMEOUT_MS: 1_000,
	DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS: 60_000,
	MAX_AGENT_MCP_CONNECTION_TIMEOUT_MS: 120_000,
	useAgentRegistryMcpConfig: useAgentRegistryMcpConfigMock,
}));

vi.mock('@n8n/i18n', () => {
	const i18n = { baseText: baseTextMock };
	return { useI18n: () => i18n };
});

vi.mock('@n8n/design-system', () => ({
	N8nInput: defineComponent({
		inheritAttrs: false,
		props: {
			modelValue: { type: [String, Number], default: '' },
			type: { type: String, default: 'text' },
			disabled: Boolean,
			min: Number,
			max: Number,
			step: Number,
		},
		emits: ['update:modelValue'],
		template: `
			<div>
				<input
					v-bind="$attrs"
					:type="type"
					:value="modelValue"
					:disabled="disabled"
					:min="min"
					:max="max"
					:step="step"
					@input="$emit('update:modelValue', $event.target.value)"
				/>
				<slot name="suffix" />
			</div>
		`,
	}),
	N8nCallout: defineComponent({ template: '<div><slot /></div>' }),
	N8nSpinner: defineComponent({ template: '<span data-testid="spinner" />' }),
	N8nText: defineComponent({
		props: { tag: { type: String, default: 'span' } },
		template: '<component :is="tag"><slot /></component>',
	}),
}));

const permissions: McpToolSettings = {
	categories: { read: 'always_allow', write: 'require_approval' },
};

function makeItem(
	status: McpServerConnectionItem['status'],
	connectionTimeoutMs?: number,
): McpServerConnectionItem {
	return {
		id: 'registry-config:github',
		kind: 'mcp-server',
		title: 'GitHub',
		status,
		availableTools: [],
		settings: {
			...permissions,
			...(connectionTimeoutMs === undefined ? {} : { connectionTimeoutMs }),
		},
	};
}

function mountForm({
	approvalRoute,
	connectionTimeoutMs,
	status = 'connected',
	isNew = false,
	onRemove,
	itemAvailable = true,
	loadFailure = null,
	reload = vi.fn(),
	withApprovalContext = false,
}: {
	approvalRoute?: AgentApprovalRoute;
	connectionTimeoutMs?: number;
	status?: McpServerConnectionItem['status'];
	isNew?: boolean;
	onRemove?: () => void;
	itemAvailable?: boolean;
	loadFailure?: 'unavailable' | 'request-failed' | null;
	reload?: () => void;
	withApprovalContext?: boolean;
} = {}) {
	useAgentRegistryMcpConfigMock.mockReturnValue({
		item: ref(itemAvailable ? makeItem(status, connectionTimeoutMs) : null),
		loadFailure: ref(loadFailure),
		reload,
		title: ref('github'),
		save: saveMock,
		changeTitle: vi.fn(),
		credentialAdapter: {},
		selectCredential: vi.fn(),
		discover: vi.fn(),
	});

	const data: AgentRegistryMcpModalData = {
		kind: 'registryMcpServer',
		projectId: 'project-1',
		approvalContext: withApprovalContext
			? { getConfig: () => null, saveConfiguration: vi.fn() }
			: undefined,
		mcpServer: {
			approvalRoute,
			name: 'github',
			authentication: 'githubMcpOAuth2Api',
			credential: 'credential-1',
			metadata: { nodeTypeName: '@n8n/mcp-registry.github' },
			...(connectionTimeoutMs === undefined ? {} : { connectionTimeoutMs }),
		},
		isNew,
		onConfirm: vi.fn(),
		onRemove,
	};

	return mount(AgentRegistryMcpConfigForm, {
		props: { data },
		global: {
			stubs: {
				AgentApprovalRouteSelect: {
					props: { embedded: Boolean, modelValue: Object, disabled: Boolean },
					template: '<div data-testid="approval-setting"></div>',
				},
				McpConnectionStatusCallout: true,
				McpDetailBody: true,
				McpToolPermissionsEditor: {
					props: ['modelValue', 'status'],
					template:
						'<div data-testid="permissions-editor" :data-status="status"><slot name="after-permissions" :disabled="status !== \'connected\'" /></div>',
				},
			},
		},
	});
}

function timeoutInput(wrapper: ReturnType<typeof mountForm>) {
	return wrapper.get<HTMLInputElement>('[data-testid="agent-mcp-connection-timeout"]');
}

function confirm(wrapper: ReturnType<typeof mountForm>): boolean {
	return (
		wrapper.vm as unknown as {
			confirm: () => boolean;
		}
	).confirm();
}

async function remove(wrapper: ReturnType<typeof mountForm>): Promise<boolean> {
	return await (
		wrapper.vm as unknown as {
			remove: () => Promise<boolean>;
		}
	).remove();
}

describe('AgentRegistryMcpConfigForm', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
		vi.spyOn(useUIStore(), 'openModalWithData').mockImplementation(({ data }) => {
			void confirmRemove(data).then((result: string) => {
				const onResult = result === MODAL_CONFIRM ? data.onConfirm : data.onCancel;
				if (typeof onResult === 'function') onResult();
			});
		});
		saveMock.mockReturnValue(true);
		confirmRemove.mockResolvedValue(MODAL_CANCEL);
	});

	it('shows the default timeout in seconds', () => {
		const wrapper = mountForm({ isNew: true });

		expect(timeoutInput(wrapper).element.value).toBe('60');
		expect(timeoutInput(wrapper).attributes()).toMatchObject({
			min: '1',
			max: '120',
			step: '1',
		});
	});

	it('keeps approval destinations grouped with MCP permissions even when no tools ask first', async () => {
		const wrapper = mountForm({ withApprovalContext: true });
		const fields = wrapper.findAll('[data-testid]').map((field) => field.attributes('data-testid'));
		expect(fields.indexOf('approval-setting')).toBeGreaterThan(
			fields.indexOf('permissions-editor'),
		);
		expect(fields.indexOf('approval-setting')).toBeLessThan(
			fields.indexOf('agent-mcp-connection-timeout'),
		);
		const route = wrapper.getComponent(AgentApprovalRouteSelect);
		expect(route.props('embedded')).toBe(true);
		expect(route.props('modelValue')).toBeUndefined();
		wrapper.getComponent(McpToolPermissionsEditor).vm.$emit('update:modelValue', {
			categories: { read: 'always_allow', write: 'always_allow' },
		});
		await wrapper.vm.$nextTick();
		expect(wrapper.findComponent(AgentApprovalRouteSelect).exists()).toBe(true);
	});

	it('converts an existing millisecond timeout to seconds', () => {
		const wrapper = mountForm({ connectionTimeoutMs: 45_000 });

		expect(timeoutInput(wrapper).element.value).toBe('45');
	});

	it('converts an edited timeout back to milliseconds for the save flow', async () => {
		const wrapper = mountForm({ connectionTimeoutMs: 45_000 });
		await timeoutInput(wrapper).setValue('90');

		expect(confirm(wrapper)).toBe(true);
		expect(saveMock).toHaveBeenCalledWith(
			{
				...permissions,
				connectionTimeoutMs: 90_000,
			},
			undefined,
		);
	});

	it('preserves the server approval destination when saving settings', () => {
		const approvalRoute: AgentApprovalRoute = {
			type: 'configuration',
			configurationIds: ['review'],
		};
		const wrapper = mountForm({ approvalRoute });
		expect(confirm(wrapper)).toBe(true);
		expect(saveMock).toHaveBeenCalledWith(expect.anything(), approvalRoute);
	});

	it.each(['', '0', '121', '1.5'])('rejects invalid timeout value %j', async (value) => {
		const wrapper = mountForm();
		await timeoutInput(wrapper).setValue(value);

		expect(confirm(wrapper)).toBe(false);
		expect(saveMock).not.toHaveBeenCalled();
		await wrapper.vm.$nextTick();
		const error = wrapper.get('[data-testid="agent-mcp-timeout-error"]');
		expect(error.text()).toBe('agents.toolConfig.mcp.timeout.validation');
		expect(baseTextMock).toHaveBeenCalledWith('agents.toolConfig.mcp.timeout.validation', {
			interpolate: { min: 1, max: 120 },
		});
		expect(error.attributes('id')).toBe('agent-mcp-connection-timeout-error');
		expect(timeoutInput(wrapper).attributes('aria-describedby')).toBe(
			'agent-mcp-connection-timeout-help agent-mcp-connection-timeout-error',
		);
	});

	it('disables timeout and approval settings while the connection is unhealthy', () => {
		const wrapper = mountForm({ status: 'disconnected', withApprovalContext: true });

		expect(timeoutInput(wrapper).element).toBeDisabled();
		expect(wrapper.getComponent(AgentApprovalRouteSelect).props('disabled')).toBe(true);
		expect(wrapper.text()).toContain('agents.toolConfig.mcp.timeout.label');
		expect(wrapper.text()).toContain('agents.toolConfig.mcp.timeout.help');
	});

	it('disables save while the registry configuration is unavailable', () => {
		const wrapper = mountForm({ itemAvailable: false });

		expect((wrapper.vm as unknown as { saveDisabled: boolean }).saveDisabled).toBe(true);
	});

	it('tells the user that a saved tool is no longer available, and still lets them remove it', async () => {
		confirmRemove.mockResolvedValue(MODAL_CONFIRM);
		const onRemove = vi.fn();
		const wrapper = mountForm({ itemAvailable: false, loadFailure: 'unavailable', onRemove });

		expect(wrapper.text()).toContain('agents.toolConfig.mcp.unavailable');
		expect(wrapper.find('[data-testid="spinner"]').exists()).toBe(false);
		await expect(remove(wrapper)).resolves.toBe(true);
		expect(onRemove).toHaveBeenCalledOnce();
	});

	it('offers a retry when the catalog request fails', () => {
		const reload = vi.fn();
		const wrapper = mountForm({ itemAvailable: false, loadFailure: 'request-failed', reload });

		expect(wrapper.find('[data-testid="spinner"]').exists()).toBe(false);
		wrapper.getComponent(McpConnectionStatusCallout).vm.$emit('retry');
		expect(reload).toHaveBeenCalledOnce();
	});

	it('keeps the server when removal is cancelled', async () => {
		const onRemove = vi.fn();
		const wrapper = mountForm({ onRemove });

		await expect(remove(wrapper)).resolves.toBe(false);
		expect(confirmRemove).toHaveBeenCalledWith(
			expect.objectContaining({
				description: 'agents.toolConfig.mcp.removeConfirm.description',
				descriptionEmphasis: 'agents.toolConfig.mcp.removeConfirm.credentialNotice',
				isDestructive: true,
				confirmButtonText: 'tools.connection.settings.removeConfirm.confirmButton',
			}),
		);
		expect(baseTextMock).toHaveBeenCalledWith(
			'agents.toolConfig.mcp.removeConfirm.credentialNotice',
			{ interpolate: { service: 'github' } },
		);
		expect(baseTextMock).toHaveBeenCalledWith(
			'tools.connection.settings.removeConfirm.confirmButton',
			{ interpolate: { item: 'tool' } },
		);
		expect(onRemove).not.toHaveBeenCalled();
	});

	it('removes the server after confirmation', async () => {
		confirmRemove.mockResolvedValue(MODAL_CONFIRM);
		const onRemove = vi.fn();
		const wrapper = mountForm({ onRemove });

		await expect(remove(wrapper)).resolves.toBe(true);
		expect(onRemove).toHaveBeenCalledOnce();
	});
});
