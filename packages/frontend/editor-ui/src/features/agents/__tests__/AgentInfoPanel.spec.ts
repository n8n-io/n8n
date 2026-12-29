import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import type * as DesignSystem from '@n8n/design-system';
import { AGENT_CREDENTIAL_MODELS_WAIT_TIMEOUT } from '@/app/constants/durations';
import { flushPromises, mount } from '@vue/test-utils';
import type * as VueUse from '@vueuse/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import AgentInfoPanel from '../components/AgentInfoPanel.vue';
import type { ProviderCatalog } from '../composables/useAgentApi';
import type { AgentJsonConfig } from '../types';

vi.mock('@tiptap/vue-3/menus', () => ({
	BubbleMenu: { template: '<div><slot /></div>' },
}));

const ensureLoadedMock = vi.fn();
const selectCredentialMock = vi.fn();
const fetchUsableCredentialsMock = vi.fn();
const showErrorMock = vi.fn();
const getVerifiedModelsMock = vi.fn();
const loadVerifiedModelsMock = vi.fn();
// Reactive holder mirroring the real composable, whose verified-default cache
// is a ref that updates when the backend response lands — watch getters that
// call the mock must re-run when tests change the value.
const defaultModelHolder = ref<Record<string, unknown> | null>(null);
const getDefaultModelForPickerMock = vi.fn((..._args: unknown[]) => defaultModelHolder.value);
const verificationStatus = ref<'idle' | 'loading' | 'resolved' | 'failed'>('resolved');

function makeCatalog(): ProviderCatalog {
	return {
		anthropic: {
			id: 'anthropic',
			name: 'Anthropic',
			models: {
				'claude-sonnet-5-5': {
					id: 'claude-sonnet-5-5',
					name: 'Claude Sonnet 5.5',
					reasoning: true,
					toolCall: true,
				},
				'claude-3-haiku': {
					id: 'claude-3-haiku',
					name: 'Claude 3 Haiku',
					reasoning: false,
					toolCall: true,
				},
				'claude-unknown': {
					id: 'claude-unknown',
					name: 'Claude Unknown',
					toolCall: true,
				},
			},
		},
	};
}

const modelCatalog = ref<ProviderCatalog>(makeCatalog());

// Mutable holder so tests can vary the composable's (localStorage-backed) selection state.
const { credsHolder, credentialsLoading, missingCredentialIds, gatewayConfig, gatewayEnabled } =
	vi.hoisted(() => ({
		credsHolder: { value: { anthropic: 'credential-1' } as Record<string, string | null> },
		// The agent's credential fetch runs.
		credentialsLoading: { value: false },
		// IDs that the credentials store no longer has.
		missingCredentialIds: new Set<string>(),
		// `null` until the gateway config loads.
		gatewayConfig: { value: {} as object | null },
		gatewayEnabled: { value: true },
	}));

vi.mock('@vueuse/core', async (importOriginal) => {
	const actual = await importOriginal<typeof VueUse>();
	return {
		...actual,
		useDebounceFn: (fn: (...args: unknown[]) => unknown) => fn,
	};
});

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			({
				'agents.builder.agent.instructions.label': 'Instructions',
				'agents.builder.agent.instructions.characterCount': `${options?.interpolate?.count ?? '0'} characters`,
				'agents.builder.agent.model.defaultSelected.title': 'Default model selected',
				'agents.builder.agent.model.defaultSelected.description':
					'A sensible default has been chosen for you. You can change it anytime.',
				'agents.builder.agent.model.defaultSelected.dismiss': 'Got it',
			})[key] ?? key,
	}),
}));

vi.mock('@n8n/design-system', async (importOriginal) => ({
	N8nItem: (await importOriginal<typeof import('@n8n/design-system')>()).N8nItem,
	N8nItemGroup: (await importOriginal<typeof import('@n8n/design-system')>()).N8nItemGroup,
	N8nVisuallyHidden: { template: '<slot />', props: ['asChild'] },
	N8nMarkdownEditor: {
		name: 'N8nMarkdownEditor',
		props: [
			'modelValue',
			'variant',
			'showToolbar',
			'placeholder',
			'readonly',
			'maxHeight',
			'expandedViewMinHeight',
		],
		emits: ['update:modelValue'],
		template:
			'<div v-bind="$attrs" data-testid="markdown-editor">{{ modelValue }} {{ placeholder }}</div>',
	},
	N8nText: { template: '<span><slot /></span>', props: ['tag', 'bold', 'size', 'color'] },
	N8nInput: {
		name: 'N8nInput',
		props: ['modelValue', 'placeholder', 'disabled'],
		emits: ['update:modelValue', 'focus', 'blur'],
		template: '<input v-bind="$attrs" />',
	},
	N8nCallout: {
		name: 'N8nCallout',
		props: ['theme', 'slim', 'icon'],
		template: '<div v-bind="$attrs" data-testid="n8n-callout"><slot /></div>',
	},
	N8nIconButton: {
		name: 'N8nIconButton',
		props: ['icon', 'size', 'variant', 'title', 'text'],
		emits: ['click'],
		template: '<button v-bind="$attrs" data-testid="n8n-icon-button" @click="$emit(\'click\')" />',
	},
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorMock }),
}));

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => ({ currentUserId: 'user-1' }),
}));

vi.mock('../composables/useAgentProjectId', () => ({
	useAgentProjectId: () => ref('project-1'),
}));

vi.mock('../composables/useAgentModelCredentials', () => ({
	useAgentModelCredentials: () => ({
		credentialsByProvider: credsHolder,
		isLoading: credentialsLoading,
		selectCredential: selectCredentialMock,
		getCredentialsForProvider: (provider: string) =>
			provider === 'anthropic'
				? [
						{ id: 'credential-1', name: 'Credential credential-1' },
						{ id: 'credential-2', name: 'Credential credential-2' },
					]
				: [],
		supportsManagedCredits: (provider: string) => provider === 'openai',
	}),
}));

vi.mock('@/app/stores/aiGateway.store', () => ({
	useAiGatewayStore: () => ({
		balance: 12.3,
		get config() {
			return gatewayConfig.value;
		},
		fetchConfig: vi.fn(),
		fetchWallet: vi.fn(),
	}),
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({
		get isAiGatewayEnabled() {
			return gatewayEnabled.value;
		},
	}),
}));

// As in the real catalog, only the instance that loaded a project reads its models.
vi.mock('../composables/useModelCatalog', () => {
	return {
		useModelCatalog: () => {
			const instance = { loaded: false };
			return {
				getModelInfo: (provider: string, model: string) =>
					modelCatalog.value[provider]?.models[model],
				ensureLoaded: (...args: unknown[]) => {
					instance.loaded = true;
					return ensureLoadedMock(...args);
				},
				getCatalogForPicker: () =>
					!instance.loaded
						? {}
						: {
								openai: {
									models: [
										{
											provider: 'openai',
											model: 'gpt-5-mini',
											name: 'GPT-5 mini',
											description: null,
											createdAt: null,
											metadata: { functionCalling: true, available: true },
										},
									],
								},
							},
				getModelsForPicker: () => ({
					anthropic: {
						models: [
							{
								provider: 'anthropic',
								model: 'claude-sonnet-5-5',
								name: 'Claude Sonnet 5.5',
								description: null,
								createdAt: null,
								metadata: { functionCalling: true, available: true },
							},
							{
								provider: 'anthropic',
								model: 'claude-3-haiku',
								name: 'Claude 3 Haiku',
								description: null,
								createdAt: null,
								metadata: { functionCalling: true, available: true },
							},
						],
					},
				}),
				getDefaultModelForPicker: getDefaultModelForPickerMock,
				getVerificationStatus: () => verificationStatus.value,
				getVerifiedModels: (...args: unknown[]) =>
					instance.loaded ? getVerifiedModelsMock(...args) : undefined,
				loadVerifiedModels: async (...args: unknown[]) =>
					instance.loaded ? await loadVerifiedModelsMock(...args) : undefined,
				isLoading: ref(false),
			};
		},
	};
});

// The mock factory below reads these, so they must exist before the mocked module loads.
const { gatewayGroup, installedGroups, restrictedCredentialTypes, selectInstalledCredentialMock } =
	vi.hoisted(() => {
		const group = {
			nodeType: 'CUSTOM.gatewayChatModel',
			displayName: 'Gateway Chat Model',
			credentialTypes: ['gatewayApi'],
			credentialId: 'gateway-cred',
			credentials: [{ id: 'gateway-cred', name: 'Gateway' }],
			models: [{ id: 'mistral-small-4', name: 'Mistral Small 4' }],
			isLoading: false,
			unavailable: false,
		};
		return {
			gatewayGroup: group,
			installedGroups: { value: [group] },
			restrictedCredentialTypes: new Set<string>(),
			selectInstalledCredentialMock: vi.fn<(nodeType: string, credentialId: string) => void>(),
		};
	});

vi.mock('@n8n/frontend-module-type-availability-policies', () => ({
	useTypeAvailability: () => ({
		nodeTypeRestriction: () => null,
		credentialTypeRestriction: (name: string) =>
			restrictedCredentialTypes.has(name) ? { name, available: false, scope: 'project' } : null,
	}),
}));

vi.mock('@/features/agents/composables/useInstalledChatModels', () => ({
	useInstalledChatModels: () => ({
		groups: ref(installedGroups.value),
		selectCredential: selectInstalledCredentialMock,
		groupOfCredential: (id: string) => (id.startsWith('gateway') ? gatewayGroup : undefined),
	}),
}));

vi.mock('../components/AgentModelSelector.vue', () => ({
	default: {
		name: 'AgentModelSelector',
		template: '<div data-testid="agent-model-selector" />',
		props: {
			selectedModel: { type: null, default: null },
			credentials: { type: null, default: null },
			warnMissingCredentials: { type: null, default: null },
			modelsByProvider: { type: null, default: null },
			boundCredentialId: { type: null, default: undefined },
			requireBoundManagedCredential: { type: Boolean, default: false },
			installedChatModels: { type: null, default: undefined },
			selectedInstalledModel: { type: null, default: undefined },
		},
		emits: [
			'change',
			'select-credential',
			'configure-credential',
			'close',
			'change-installed',
			'select-installed-credential',
		],
	},
}));

const pickerFlag = ref(false);

vi.mock('@/features/agents/composables/useAgentModelPickerFlag', () => ({
	useAgentModelPickerFlag: () => pickerFlag,
}));

vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		getCredentialById: (id: string) =>
			missingCredentialIds.has(id) ? undefined : { id, name: `Credential ${id}` },
		getUsableCredentialById: (id: string) =>
			missingCredentialIds.has(id) ? undefined : { id, name: `Credential ${id}` },
		fetchUsableCredentials: fetchUsableCredentialsMock,
	}),
}));

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({
		currentProject: { id: 'project-1', scopes: ['credential:create'] },
		personalProject: null,
		myProjects: [],
	}),
}));

vi.mock('../components/model-picker/AgentModelPicker.vue', () => ({
	default: {
		name: 'AgentModelPicker',
		template: '<div data-testid="agent-model-picker" />',
		props: {
			models: { type: null, default: null },
			catalog: { type: null, default: null },
			selected: { type: null, default: null },
			credentialName: { type: null, default: undefined },
			credentialMissing: { type: Boolean, default: false },
			modelUnavailable: { type: Boolean, default: false },
			providers: { type: null, default: null },
			providersLoading: { type: Boolean, default: false },
			defaultLoading: { type: Boolean, default: false },
			gatewayBalance: { type: null, default: undefined },
			defaultModelKey: { type: null, default: undefined },
			canCreateCredential: { type: Boolean, default: false },
			projectId: { type: null, default: undefined },
			onCredentialCreated: { type: Function, default: undefined },
			isLoading: { type: Boolean, default: false },
			disabled: { type: Boolean, default: false },
		},
		emits: ['change', 'select-credential'],
	},
}));

function mountPanel(
	instructions = '# Role\nHelp users.',
	overrides: Partial<{
		showModel: boolean;
		showInstructions: boolean;
		embedded: boolean;
		config: Record<string, unknown>;
	}> = {},
) {
	const { config: configOverride, ...propOverrides } = overrides;
	return mount(AgentInfoPanel, {
		props: {
			config: {
				name: 'Support agent',
				model: 'anthropic/claude-sonnet-5-5',
				credential: 'credential-1',
				instructions,
				...configOverride,
			},
			projectId: 'project-1',
			showModel: false,
			embedded: true,
			...propOverrides,
		},
	});
}

function mountModelPanel(config: AgentJsonConfig) {
	return mount(AgentInfoPanel, {
		props: {
			config,
			projectId: 'project-1',
			showInstructions: false,
			embedded: true,
		},
	});
}

function selectorProps(wrapper: ReturnType<typeof mountPanel>) {
	return wrapper.findComponent({ name: 'AgentModelSelector' }).props();
}

describe('AgentInfoPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		installedGroups.value = [gatewayGroup];
		restrictedCredentialTypes.clear();
		modelCatalog.value = makeCatalog();
		credsHolder.value = { anthropic: 'credential-1' };
		credentialsLoading.value = false;
		defaultModelHolder.value = null;
		verificationStatus.value = 'resolved';
	});

	it('keeps the card heading accessible in the builder', function rendersCardHeader() {
		const wrapper = mountPanel(undefined, { showModel: true, embedded: false });
		const header = wrapper.getComponent({ name: 'AgentPanelHeader' });

		expect(header.props()).toMatchObject({
			title: 'agents.builder.agent.title',
			headerVisibility: 'visually-hidden',
			description: undefined,
		});
		expect(wrapper.get('h3').text()).toBe('agents.builder.agent.title');
		expect(wrapper.attributes('aria-labelledby')).toBe(wrapper.get('h3').attributes('id'));
		expect(wrapper.text()).not.toContain('agents.builder.agent.description');
	});

	it('keeps the card heading accessible in embedded controls', function hidesEmbeddedHeader() {
		const wrapper = mountPanel();
		const header = wrapper.getComponent({ name: 'AgentPanelHeader' });

		expect(header.props()).toMatchObject({
			title: 'agents.builder.agent.title',
			headerVisibility: 'visually-hidden',
			description: undefined,
		});
		expect(wrapper.get('h3').text()).toBe('agents.builder.agent.title');
		expect(wrapper.attributes('aria-labelledby')).toBe(wrapper.get('h3').attributes('id'));
		expect(wrapper.text()).not.toContain('agents.builder.agent.description');
	});

	it.each([
		{ showModel: true, showInstructions: true, hasDivider: true },
		{ showModel: true, showInstructions: false, hasDivider: false },
		{ showModel: false, showInstructions: true, hasDivider: false },
		{ showModel: false, showInstructions: false, hasDivider: false },
	])(
		'shows a divider only between visible sections: $showModel / $showInstructions',
		function rendersSectionDivider({ showModel, showInstructions, hasDivider }) {
			const wrapper = mountPanel(undefined, { showModel, showInstructions });

			expect(wrapper.find('[aria-hidden="true"]').exists()).toBe(hasDivider);
		},
	);

	it('renders instructions as a contained markdown editor with a floating toolbar', function rendersInstructions() {
		const wrapper = mountPanel();

		const editor = wrapper.findComponent({ name: 'N8nMarkdownEditor' });
		expect(editor.props()).toMatchObject({
			modelValue: '# Role\nHelp users.',
			variant: 'contained',
			showToolbar: 'floating',
			maxHeight: undefined,
			expandedViewMinHeight: 'min(60dvh, calc(var(--height--5xl) * 5))',
			placeholder: 'agents.builder.agent.instructions.placeholder',
		});
		expect(wrapper.find('[data-testid="agent-instructions-document"]').exists()).toBe(true);
		expect(wrapper.text()).not.toContain('characters');
	});

	it('passes a placeholder to the empty instructions editor', function passesInstructionsPlaceholder() {
		const wrapper = mountPanel('');

		const editor = wrapper.findComponent({ name: 'N8nMarkdownEditor' });
		expect(editor.props('modelValue')).toBe('');
		expect(editor.props('placeholder')).toBe('agents.builder.agent.instructions.placeholder');
	});

	it('reports instructions input before its debounced config update', () => {
		const wrapper = mountPanel('Cris');
		wrapper.getComponent({ name: 'N8nMarkdownEditor' }).vm.$emit('update:modelValue', 'Crisp.');

		expect(wrapper.emitted('draft:config')).toHaveLength(1);
	});

	it('keeps identifiers and placeholders in an instructions config update', async () => {
		const { N8nMarkdownEditor } = await vi.importActual<typeof DesignSystem>('@n8n/design-system');
		const instructions =
			'Call detect_anomalies(as_of) for github_* and custom:<metric_id> & report results';
		const wrapper = mount(AgentInfoPanel, {
			props: {
				config: { name: 'Research agent', model: 'anthropic/claude-sonnet-5-5', instructions },
				showModel: false,
			},
			global: { stubs: { N8nMarkdownEditor } },
		});
		await vi.waitFor(() => {
			expect(wrapper.find('[data-test-id="n8n-markdown-editor-content"] p').exists()).toBe(true);
		});
		const paragraph = wrapper.get('[data-test-id="n8n-markdown-editor-content"] p');
		expect(paragraph.text()).toBe(instructions);
		expect(wrapper.emitted('update:config')).toBeUndefined();

		paragraph.element.textContent = `${instructions}.`;

		await vi.waitFor(() => {
			expect(wrapper.emitted('update:config')?.at(-1)).toEqual([
				{ instructions: `${instructions}.` },
			]);
		});
	});

	it('removes reasoning immediately when selecting a model that does not support it', async () => {
		const config: AgentJsonConfig = {
			name: 'Support agent',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'credential-1',
			instructions: 'Help users.',
			config: { reasoning: 'high', toolCallConcurrency: 2 },
		};
		const wrapper = mountModelPanel(config);

		wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('change', {
			provider: 'anthropic',
			model: 'claude-3-haiku',
		});
		await wrapper.vm.$nextTick();

		const events = wrapper.emitted('update:config') ?? [];
		expect(events).toHaveLength(1);
		const last = events.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last.model).toBe('anthropic/claude-3-haiku');
		expect(last.config).toEqual({
			toolCallConcurrency: 2,
			promptCaching: { enabled: true },
		});
		// A user-driven pick carries no meta — only an auto-applied default does.
		expect(events.at(-1)?.[1]).toBeUndefined();
	});

	it.each([
		{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5', supported: true },
		{ provider: 'openrouter', model: 'openai/gpt-5', supported: false },
		{ provider: 'google-vertex', model: 'claude-sonnet-5-5', supported: true },
		{ provider: 'google-vertex', model: 'gemini-2.5-pro', supported: false },
	])(
		'normalizes caching when selecting $provider/$model',
		async ({ provider, model, supported }) => {
			credsHolder.value[provider] = 'credential-2';
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: 'anthropic/claude-sonnet-5-5',
				credential: 'credential-1',
				instructions: 'Help users.',
				config: {
					toolCallConcurrency: 2,
					promptCaching: { enabled: true, anthropic: { ttl: '5m' } },
				},
			});
			wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('change', { provider, model });
			await wrapper.vm.$nextTick();

			const changes = wrapper.emitted('update:config')?.at(-1)?.[0] as Partial<AgentJsonConfig>;
			expect(changes.model).toBe(`${provider}/${model}`);
			expect(changes.config?.toolCallConcurrency).toBe(2);
			expect(changes.config?.promptCaching).toEqual(
				supported ? { enabled: true, anthropic: { ttl: '5m' } } : undefined,
			);
		},
	);

	it('forwards the model selector\'s own "auto" source through to update:config', async () => {
		const config: AgentJsonConfig = {
			name: 'Support agent',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'credential-1',
			instructions: 'Help users.',
		};
		const wrapper = mountModelPanel(config);

		// The selector resolves its own verified default after a credential
		// selection and tags it 'auto' — the panel must forward that tag, not
		// treat it like a direct user pick.
		wrapper
			.findComponent({ name: 'AgentModelSelector' })
			.vm.$emit('change', { provider: 'anthropic', model: 'claude-3-haiku' }, 'auto');
		await wrapper.vm.$nextTick();

		const events = wrapper.emitted('update:config') ?? [];
		expect(events).toHaveLength(1);
		expect(events[0][1]).toEqual({ source: 'auto' });
	});

	it('preserves reasoning when selecting a model that supports it', async () => {
		const config: AgentJsonConfig = {
			name: 'Support agent',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'credential-1',
			instructions: 'Help users.',
			config: { reasoning: 'high' },
		};
		const wrapper = mountModelPanel(config);

		wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('change', {
			provider: 'anthropic',
			model: 'claude-sonnet-5-5',
		});
		await wrapper.vm.$nextTick();

		const events = wrapper.emitted('update:config') ?? [];
		expect(events).toHaveLength(1);
		const last = events[0][0] as Partial<AgentJsonConfig>;
		expect(last.config?.reasoning).toBe('high');
	});

	it.each(['model-missing-from-catalog', 'claude-unknown'])(
		'preserves reasoning when support metadata is unavailable for %s',
		async (model) => {
			const config: AgentJsonConfig = {
				name: 'Support agent',
				model: 'anthropic/claude-sonnet-5-5',
				credential: 'credential-1',
				instructions: 'Help users.',
				config: { reasoning: 'high' },
			};
			const wrapper = mountModelPanel(config);

			wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('change', {
				provider: 'anthropic',
				model,
			});
			await wrapper.vm.$nextTick();

			const events = wrapper.emitted('update:config') ?? [];
			expect(events).toHaveLength(1);
			const last = events[0][0] as Partial<AgentJsonConfig>;
			expect(last.config?.reasoning).toBe('high');
		},
	);

	describe('model credential resolution', () => {
		it('keeps the saved Ollama pair until a model is picked for the new credential', async () => {
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: 'ollama/gemma4:latest',
				credential: 'ollama-1',
				instructions: 'Help users.',
			});
			const selector = wrapper.getComponent({ name: 'AgentModelSelector' });

			selector.vm.$emit('select-credential', 'ollama', 'ollama-2');
			await wrapper.vm.$nextTick();
			expect(selector.props('credentials')).toMatchObject({ ollama: 'ollama-2' });
			expect(wrapper.emitted('update:config')).toBeUndefined();

			selector.vm.$emit('close');
			await wrapper.vm.$nextTick();
			expect(selector.props('credentials')).toMatchObject({ ollama: 'ollama-1' });
			expect(selectCredentialMock).not.toHaveBeenCalled();
			expect(wrapper.emitted('update:config')).toBeUndefined();

			selector.vm.$emit('select-credential', 'ollama', 'ollama-2');
			selector.vm.$emit('change', { provider: 'ollama', model: 'qwen3:8b' });
			selector.vm.$emit('close');
			expect(wrapper.emitted('update:config')).toEqual([
				[expect.objectContaining({ model: 'ollama/qwen3:8b', credential: 'ollama-2' }), undefined],
			]);
			expect(selectCredentialMock).toHaveBeenCalledExactlyOnceWith('ollama', 'ollama-2');
		});

		it('persists the verified default after selecting a credential for an empty draft', async () => {
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: '',
				instructions: 'Help users.',
			});
			defaultModelHolder.value = {
				provider: 'anthropic',
				model: 'claude-sonnet-5-5',
				name: 'Claude Sonnet 5.5',
				description: null,
				createdAt: null,
				metadata: { functionCalling: true, available: true },
			};

			wrapper
				.findComponent({ name: 'AgentModelSelector' })
				.vm.$emit('select-credential', 'anthropic', 'credential-1');
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('update:config')).toContainEqual([
				expect.objectContaining({
					model: 'anthropic/claude-sonnet-5-5',
					credential: 'credential-1',
				}),
				{ source: 'auto' },
			]);
		});

		it('applies the verified default on mount when a credential is already available', async () => {
			defaultModelHolder.value = {
				provider: 'anthropic',
				model: 'claude-sonnet-5-5',
				name: 'Claude Sonnet 5.5',
				description: null,
				createdAt: null,
				metadata: { functionCalling: true, available: true },
			};

			// No picker interaction at all: the initial credentials seed resolution.
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: '',
				instructions: 'Help users.',
			});
			await wrapper.vm.$nextTick();
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('update:config')).toContainEqual([
				expect.objectContaining({
					model: 'anthropic/claude-sonnet-5-5',
					credential: 'credential-1',
				}),
				{ source: 'auto' },
			]);
			expect(wrapper.find('[data-testid="agent-default-model-hint"]').exists()).toBe(true);
		});

		it('seeds the Google default when both Google and Ollama have credentials', async () => {
			credsHolder.value = { google: 'google-1', ollama: 'ollama-1' };
			defaultModelHolder.value = {
				provider: 'google',
				model: 'gemini-2.5-pro',
				name: 'Gemini 2.5 Pro',
			};
			const wrapper = mountModelPanel({ name: 'Support agent', model: '', instructions: '' });
			await wrapper.vm.$nextTick();
			await wrapper.vm.$nextTick();

			expect(getDefaultModelForPickerMock).toHaveBeenCalledWith(credsHolder.value, 'google');
			expect(wrapper.emitted('update:config')).toContainEqual([
				expect.objectContaining({ model: 'google/gemini-2.5-pro', credential: 'google-1' }),
				{ source: 'auto' },
			]);
		});

		it('seeds the managed openai fallback on mount when only n8n credits are available', async () => {
			credsHolder.value = { openai: AI_GATEWAY_MANAGED_TAG };
			defaultModelHolder.value = {
				provider: 'openai',
				model: 'gpt-5-mini',
				name: 'GPT-5 mini',
				description: null,
				createdAt: null,
				metadata: { functionCalling: true, available: true },
			};

			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: '',
				instructions: 'Help users.',
			});
			await wrapper.vm.$nextTick();
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('update:config')).toContainEqual([
				expect.objectContaining({
					model: 'openai/gpt-5-mini',
					credential: AI_GATEWAY_MANAGED_TAG,
				}),
				{ source: 'auto' },
			]);
		});

		it('does not seed a managed non-openai provider on mount (creation resolver falls back to openai only)', async () => {
			credsHolder.value = { anthropic: AI_GATEWAY_MANAGED_TAG };
			defaultModelHolder.value = {
				provider: 'anthropic',
				model: 'claude-sonnet-5-5',
				name: 'Claude Sonnet 5.5',
				description: null,
				createdAt: null,
				metadata: { functionCalling: true, available: true },
			};

			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: '',
				instructions: 'Help users.',
			});
			await wrapper.vm.$nextTick();
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('update:config')).toBeUndefined();
		});

		it('does not touch a draft that already has a model on mount', async () => {
			defaultModelHolder.value = {
				provider: 'anthropic',
				model: 'claude-sonnet-5-5',
				name: 'Claude Sonnet 5.5',
				description: null,
				createdAt: null,
				metadata: { functionCalling: true, available: true },
			};

			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: 'anthropic/claude-3-haiku',
				credential: 'credential-1',
				instructions: 'Help users.',
			});
			await wrapper.vm.$nextTick();
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('update:config')).toBeUndefined();
			expect(wrapper.find('[data-testid="agent-default-model-hint"]').exists()).toBe(false);
		});

		it('shows the default-model hint after a default is auto-applied, and clears it on a manual pick', async () => {
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: '',
				instructions: 'Help users.',
			});
			expect(wrapper.find('[data-testid="agent-default-model-hint"]').exists()).toBe(false);

			defaultModelHolder.value = {
				provider: 'anthropic',
				model: 'claude-sonnet-5-5',
				name: 'Claude Sonnet 5.5',
				description: null,
				createdAt: null,
				metadata: { functionCalling: true, available: true },
			};

			wrapper
				.findComponent({ name: 'AgentModelSelector' })
				.vm.$emit('select-credential', 'anthropic', 'credential-1');
			await wrapper.vm.$nextTick();

			expect(wrapper.find('[data-testid="agent-default-model-hint"]').exists()).toBe(true);

			// A manual model pick clears the hint.
			wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('change', {
				provider: 'anthropic',
				model: 'claude-3-haiku',
			});
			await wrapper.vm.$nextTick();

			expect(wrapper.find('[data-testid="agent-default-model-hint"]').exists()).toBe(false);
		});

		it('dismisses the default-model hint via the close button', async () => {
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: '',
				instructions: 'Help users.',
			});
			defaultModelHolder.value = {
				provider: 'anthropic',
				model: 'claude-sonnet-5-5',
				name: 'Claude Sonnet 5.5',
				description: null,
				createdAt: null,
				metadata: { functionCalling: true, available: true },
			};

			wrapper
				.findComponent({ name: 'AgentModelSelector' })
				.vm.$emit('select-credential', 'anthropic', 'credential-1');
			await wrapper.vm.$nextTick();

			await wrapper.find('[data-testid="agent-default-model-hint-dismiss"]').trigger('click');

			expect(wrapper.find('[data-testid="agent-default-model-hint"]').exists()).toBe(false);
		});

		it("overlays the agent config's credential for the model provider (builder-created agent)", () => {
			// Builder writes config.credential but not localStorage, so the manual-selection
			// state falls back to the managed default — the overlay must still surface the real
			// credential so the selector does not read as "credentials missing".
			credsHolder.value = { anthropic: AI_GATEWAY_MANAGED_TAG };

			const wrapper = mountPanel('# Role', {
				showModel: true,
				config: { credential: 'real-cred-x' },
			});

			const props = selectorProps(wrapper);
			expect((props.credentials as Record<string, string>).anthropic).toBe('real-cred-x');
		});

		it('requires a bound managed credential for the main model selector', () => {
			const wrapper = mountPanel('# Role', { showModel: true });

			expect(selectorProps(wrapper).requireBoundManagedCredential).toBe(true);
		});

		it('passes no bound credential for an unbound managed default', () => {
			credsHolder.value = { anthropic: AI_GATEWAY_MANAGED_TAG };

			const wrapper = mountPanel('# Role', {
				showModel: true,
				config: { credential: undefined },
			});

			const props = selectorProps(wrapper);
			expect(props.boundCredentialId).toBeNull();
			expect(props.requireBoundManagedCredential).toBe(true);
			expect((props.credentials as Record<string, string>).anthropic).toBe(AI_GATEWAY_MANAGED_TAG);
		});

		it('marks the selection as managed when config uses the n8n Connect tag', () => {
			credsHolder.value = { anthropic: 'some-stored-cred' };

			const wrapper = mountPanel('# Role', {
				showModel: true,
				config: { credential: AI_GATEWAY_MANAGED_TAG },
			});

			const props = selectorProps(wrapper);
			expect((props.credentials as Record<string, string>).anthropic).toBe(AI_GATEWAY_MANAGED_TAG);
		});

		it('leaves the manual-selection state untouched when config has no credential', () => {
			credsHolder.value = { anthropic: 'credential-1' };

			const wrapper = mountPanel('# Role', {
				showModel: true,
				config: { credential: undefined },
			});

			const props = selectorProps(wrapper);
			expect((props.credentials as Record<string, string>).anthropic).toBe('credential-1');
		});
	});

	it('has no deployment-name field and emits no deployment name for an Azure model', () => {
		credsHolder.value = { 'azure-openai': 'azure-foundry-1' };
		const wrapper = mountModelPanel({
			name: 'Azure agent',
			model: 'azure-openai/gpt-4o',
			credential: 'azure-foundry-1',
			instructions: 'Help users.',
		});

		wrapper
			.findComponent({ name: 'AgentModelSelector' })
			.vm.$emit('change', { provider: 'azure-openai', model: 'my-chat-deployment' });

		expect(wrapper.find('[data-testid="agent-deployment-name-field"]').exists()).toBe(false);
		const last = wrapper.emitted('update:config')?.at(-1)?.[0] as Record<string, unknown>;
		expect(last.model).toBe('azure-openai/my-chat-deployment');
		expect(last).not.toHaveProperty('modelDeploymentName');
	});

	describe('installed chat model nodes', () => {
		const communityConfig: AgentJsonConfig = {
			name: 'Support agent',
			model: 'community/mistral-small-4',
			credential: 'gateway-cred',
			instructions: 'Help users.',
		};

		it('saves the model of a node with the credential of that node', async () => {
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: 'anthropic/claude-sonnet-5-5',
				credential: 'credential-1',
				instructions: 'Help users.',
			});

			wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('changeInstalled', {
				nodeType: 'CUSTOM.gatewayChatModel',
				model: 'mistral-small-4',
				credentialId: 'gateway-cred',
			});
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('update:config')).toEqual([
				[{ model: 'community/mistral-small-4', credential: 'gateway-cred' }],
			]);
		});

		it('drops the settings that the previous model supported and a node model does not', async () => {
			const wrapper = mountModelPanel({
				name: 'Support agent',
				model: 'anthropic/claude-sonnet-5-5',
				credential: 'credential-1',
				instructions: 'Help users.',
				config: {
					toolCallConcurrency: 2,
					promptCaching: { enabled: true },
					webSearch: { enabled: true, provider: 'native' },
				},
			});

			wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('changeInstalled', {
				nodeType: 'CUSTOM.gatewayChatModel',
				model: 'mistral-small-4',
				credentialId: 'gateway-cred',
			});
			await wrapper.vm.$nextTick();

			const changes = wrapper.emitted('update:config')?.at(-1)?.[0] as Partial<AgentJsonConfig>;
			expect(changes).toMatchObject({
				model: 'community/mistral-small-4',
				credential: 'gateway-cred',
			});
			expect(changes.config).toEqual({ toolCallConcurrency: 2, webSearch: { enabled: false } });
		});

		it('shows a saved community model as the selected model of its node', () => {
			const wrapper = mountModelPanel(communityConfig);

			expect(selectorProps(wrapper)).toMatchObject({
				selectedModel: null,
				installedChatModels: [gatewayGroup],
				selectedInstalledModel: {
					nodeType: 'CUSTOM.gatewayChatModel',
					model: 'mistral-small-4',
					credentialId: 'gateway-cred',
				},
			});
		});

		it('keeps a saved community model selected when its credential is gone', () => {
			const wrapper = mountModelPanel({ ...communityConfig, credential: 'deleted-cred' });

			expect(selectorProps(wrapper).selectedInstalledModel).toEqual({
				nodeType: null,
				model: 'mistral-small-4',
				credentialId: 'deleted-cred',
			});
		});

		it('waits for a model before it saves a new credential of the node that the agent runs', async () => {
			const wrapper = mountModelPanel(communityConfig);

			wrapper
				.findComponent({ name: 'AgentModelSelector' })
				.vm.$emit('selectInstalledCredential', 'CUSTOM.gatewayChatModel', 'gateway-cred-2');
			await wrapper.vm.$nextTick();

			expect(selectInstalledCredentialMock).toHaveBeenCalledWith(
				'CUSTOM.gatewayChatModel',
				'gateway-cred-2',
			);
			expect(
				wrapper.emitted('update:config'),
				'the new credential can offer other models, so only a model pick saves it',
			).toBeUndefined();
		});
	});
});

describe('AgentInfoPanel with the model picker flag', () => {
	const config: AgentJsonConfig = {
		name: 'Support agent',
		model: 'anthropic/claude-sonnet-5-5',
		credential: 'credential-1',
		instructions: 'Help users.',
	};

	beforeEach(() => {
		vi.clearAllMocks();
		modelCatalog.value = makeCatalog();
		credsHolder.value = { anthropic: 'credential-1' };
		credentialsLoading.value = false;
		defaultModelHolder.value = null;
		pickerFlag.value = false;
		installedGroups.value = [];
		restrictedCredentialTypes.clear();
	});

	it('shows the current selector while the flag is off', () => {
		const wrapper = mountModelPanel(config);
		expect(wrapper.findComponent({ name: 'AgentModelSelector' }).exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentModelPicker' }).exists()).toBe(false);
	});

	it('passes the models and the credential of the agent to the new picker', () => {
		pickerFlag.value = true;
		const wrapper = mountModelPanel(config);
		expect(wrapper.findComponent({ name: 'AgentModelSelector' }).exists()).toBe(false);

		const picker = wrapper.findComponent({ name: 'AgentModelPicker' });
		expect(picker.props('models').map((row: { key: string }) => row.key)).toEqual([
			'anthropic/claude-sonnet-5-5',
			'anthropic/claude-3-haiku',
		]);
		expect(picker.props('credentialName')).toBe('Credential credential-1');
	});

	it('waits for the agent credentials only while their fetch runs', () => {
		pickerFlag.value = true;
		(credsHolder as { value: unknown }).value = null;
		credentialsLoading.value = true;
		const loading = mountModelPanel(config);
		expect(loading.findComponent({ name: 'AgentModelPicker' }).props('providersLoading')).toBe(
			true,
		);

		// The fetch failed, or another view fetched credentials for another scope.
		credentialsLoading.value = false;
		const settled = mountModelPanel(config);
		expect(settled.findComponent({ name: 'AgentModelPicker' }).props('providersLoading')).toBe(
			false,
		);
	});

	it('shows the picker placeholders while a new agent waits for its default model', () => {
		pickerFlag.value = true;
		const newAgent = { name: 'Support agent', model: '', instructions: '' };
		const defaultLoading = () =>
			mountModelPanel(newAgent).findComponent({ name: 'AgentModelPicker' }).props('defaultLoading');

		(credsHolder as { value: unknown }).value = null;
		credentialsLoading.value = true;
		expect(defaultLoading()).toBe(true);

		// The credentials are in. The model list of the default provider still loads.
		credsHolder.value = { anthropic: 'credential-1' };
		credentialsLoading.value = false;
		verificationStatus.value = 'loading';
		expect(defaultLoading()).toBe(true);

		// The list failed, so no default comes. The user can pick a model.
		verificationStatus.value = 'failed';
		expect(defaultLoading()).toBe(false);
	});

	it('does not wait for a default model without a credential to give one', () => {
		pickerFlag.value = true;
		(credsHolder as { value: unknown }).value = {};
		const wrapper = mountModelPanel({ name: 'Support agent', model: '', instructions: '' });
		expect(wrapper.findComponent({ name: 'AgentModelPicker' }).props('defaultLoading')).toBe(false);
	});

	it('recommends the default of a personal credential before the managed one', () => {
		pickerFlag.value = true;
		credsHolder.value = { openai: AI_GATEWAY_MANAGED_TAG, anthropic: 'credential-1' };
		getDefaultModelForPickerMock.mockImplementation((_credentials, provider) =>
			provider === 'openai'
				? { provider: 'openai', model: 'gpt-5-mini' }
				: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
		);
		const wrapper = mountModelPanel(config);

		expect(wrapper.findComponent({ name: 'AgentModelPicker' }).props('defaultModelKey')).toBe(
			'anthropic/claude-sonnet-5-5',
		);
	});

	it('passes the public catalog to the new picker, for the provider preview', () => {
		pickerFlag.value = true;
		const wrapper = mountModelPanel(config);

		expect(wrapper.findComponent({ name: 'AgentModelPicker' }).props('catalog')).toEqual([
			expect.objectContaining({ key: 'openai/gpt-5-mini', name: 'GPT-5 mini' }),
		]);
	});

	it('saves the model and the credential that the new picker selects', async () => {
		pickerFlag.value = true;
		const wrapper = mountModelPanel(config);

		wrapper
			.findComponent({ name: 'AgentModelPicker' })
			.vm.$emit('change', { provider: 'anthropic', model: 'claude-3-haiku' });
		await wrapper.vm.$nextTick();

		const last = wrapper.emitted('update:config')?.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last.model).toBe('anthropic/claude-3-haiku');
		expect(last.credential).toBe('credential-1');
	});

	it('passes each provider with its Gateway credits and credentials', () => {
		pickerFlag.value = true;
		credsHolder.value = { openai: AI_GATEWAY_MANAGED_TAG, anthropic: 'credential-1' };
		const picker = mountModelPanel(config).findComponent({ name: 'AgentModelPicker' });

		expect(picker.props('providers')).toEqual([
			{
				provider: 'openai',
				name: 'OpenAI',
				icon: { credentialType: 'openAiApi' },
				selectedId: AI_GATEWAY_MANAGED_TAG,
				credentials: [
					{ id: AI_GATEWAY_MANAGED_TAG, name: 'aiGateway.credentialMode.n8nConnect.title' },
				],
			},
			{
				provider: 'anthropic',
				name: 'Anthropic',
				icon: { credentialType: 'anthropicApi' },
				selectedId: 'credential-1',
				credentials: [
					{ id: 'credential-1', name: 'Credential credential-1' },
					{ id: 'credential-2', name: 'Credential credential-2' },
				],
			},
		]);
		expect(picker.props('gatewayBalance')).toEqual(expect.objectContaining({ type: 'default' }));
	});

	it('saves the credential that the user selects for the model of the agent', async () => {
		pickerFlag.value = true;
		const wrapper = mountModelPanel(config);

		wrapper
			.findComponent({ name: 'AgentModelPicker' })
			.vm.$emit('select-credential', 'anthropic', 'credential-2');
		await wrapper.vm.$nextTick();

		expect(selectCredentialMock).toHaveBeenCalledExactlyOnceWith('anthropic', 'credential-2');
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({ credential: 'credential-2' });
	});

	it('fetches the credentials, saves a credential that the user creates in the picker, then loads its models', async () => {
		pickerFlag.value = true;
		let finishFetch = () => {};
		fetchUsableCredentialsMock.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finishFetch = resolve;
			}),
		);
		let finishModels = () => {};
		loadVerifiedModelsMock.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finishModels = resolve;
			}),
		);
		const wrapper = mountModelPanel(config);
		const picker = wrapper.findComponent({ name: 'AgentModelPicker' });
		expect(picker.props('canCreateCredential')).toBe(true);
		expect(picker.props('projectId')).toBe('project-1');

		let done = false;
		void picker
			.props('onCredentialCreated')('anthropic', 'credential-3')
			.then(() => (done = true));
		await flushPromises();

		expect(fetchUsableCredentialsMock).toHaveBeenCalledWith({
			projectId: 'project-1',
			forAgent: true,
		});
		// The selection waits for the fetch, or the new credential is not in the list yet.
		expect(selectCredentialMock).not.toHaveBeenCalled();

		finishFetch();
		await flushPromises();

		expect(selectCredentialMock).toHaveBeenCalledExactlyOnceWith('anthropic', 'credential-3');
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({ credential: 'credential-3' });
		// The picker waits until the credential's own models arrive.
		expect(loadVerifiedModelsMock).toHaveBeenCalledWith('anthropic', 'credential-3');
		expect(done).toBe(false);

		finishModels();
		await flushPromises();
		expect(done).toBe(true);
	});

	it('still selects a new credential when the credential list fails to refresh', async () => {
		pickerFlag.value = true;
		const error = new Error('network');
		fetchUsableCredentialsMock.mockRejectedValueOnce(error);
		const wrapper = mountModelPanel(config);

		await wrapper.findComponent({ name: 'AgentModelPicker' }).props('onCredentialCreated')(
			'anthropic',
			'credential-3',
		);

		expect(showErrorMock).toHaveBeenCalledWith(error, expect.any(String));
		expect(selectCredentialMock).toHaveBeenCalledExactlyOnceWith('anthropic', 'credential-3');
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({ credential: 'credential-3' });
	});

	it('stops waiting for the models of a new credential after a time limit', async () => {
		vi.useFakeTimers();
		try {
			pickerFlag.value = true;
			// The provider never answers.
			loadVerifiedModelsMock.mockReturnValueOnce(new Promise<void>(() => {}));
			const wrapper = mountModelPanel(config);
			const picker = wrapper.findComponent({ name: 'AgentModelPicker' });

			let done = false;
			void picker
				.props('onCredentialCreated')('anthropic', 'credential-3')
				.then(() => (done = true));
			await flushPromises();
			expect(loadVerifiedModelsMock).toHaveBeenCalledWith('anthropic', 'credential-3');
			expect(done).toBe(false);

			await vi.advanceTimersByTimeAsync(AGENT_CREDENTIAL_MODELS_WAIT_TIMEOUT);
			expect(done).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('uses a new Ollama credential over one that the user staged before', async () => {
		pickerFlag.value = true;
		credsHolder.value = { anthropic: 'credential-1', ollama: 'ollama-1' };
		const wrapper = mountModelPanel(config);
		const picker = wrapper.findComponent({ name: 'AgentModelPicker' });

		// The agent runs Anthropic, so the picker only stages this Ollama credential.
		picker.vm.$emit('select-credential', 'ollama', 'ollama-2');
		await picker.props('onCredentialCreated')('ollama', 'ollama-3');
		picker.vm.$emit('change', { provider: 'ollama', model: 'qwen3:8b' });
		await wrapper.vm.$nextTick();

		expect(selectCredentialMock).toHaveBeenCalledWith('ollama', 'ollama-3');
		// The staged credential is gone. The model goes to the credential that the store selects.
		const last = wrapper.emitted('update:config')?.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last.model).toBe('ollama/qwen3:8b');
		expect(last.credential).not.toBe('ollama-2');
	});

	it('saves a credential that the user creates for an Ollama model of the agent', async () => {
		pickerFlag.value = true;
		const wrapper = mountModelPanel({ ...config, model: 'ollama/gemma4:latest' });

		await wrapper.findComponent({ name: 'AgentModelPicker' }).props('onCredentialCreated')(
			'ollama',
			'ollama-3',
		);

		expect(selectCredentialMock).toHaveBeenCalledExactlyOnceWith('ollama', 'ollama-3');
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({ credential: 'ollama-3' });
	});

	it('marks the credential as missing only when the agent has no bound credential', () => {
		pickerFlag.value = true;
		const bound = mountModelPanel(config).findComponent({ name: 'AgentModelPicker' });
		expect(bound.props('credentialMissing')).toBe(false);

		const { credential: _, ...unbound } = config;
		const missing = mountModelPanel(unbound).findComponent({ name: 'AgentModelPicker' });
		expect(missing.props('credentialMissing')).toBe(true);
	});

	it('names a model that the credential list lacks from the catalog', () => {
		pickerFlag.value = true;
		modelCatalog.value.anthropic!.models['claude-retired'] = {
			id: 'claude-retired',
			name: 'Claude Retired',
			toolCall: true,
		};
		const picker = mountModelPanel({ ...config, model: 'anthropic/claude-retired' }).findComponent({
			name: 'AgentModelPicker',
		});
		expect(picker.props('selected')).toEqual(expect.objectContaining({ name: 'Claude Retired' }));
	});

	it('warns only when the verified list of the credential lacks the model of the agent', () => {
		pickerFlag.value = true;
		const unavailable = () =>
			mountModelPanel(config).findComponent({ name: 'AgentModelPicker' }).props('modelUnavailable');

		// Loading, failed or unverified: no warning.
		getVerifiedModelsMock.mockReturnValue(undefined);
		expect(unavailable()).toBe(false);

		getVerifiedModelsMock.mockReturnValue([{ id: 'claude-sonnet-5-5', name: 'Sonnet' }]);
		expect(unavailable()).toBe(false);

		getVerifiedModelsMock.mockReturnValue([{ id: 'claude-3-haiku', name: 'Haiku' }]);
		expect(unavailable()).toBe(true);
		expect(getVerifiedModelsMock).toHaveBeenLastCalledWith('anthropic', 'credential-1');
	});

	it('marks the credential as missing when the bound credential no longer exists', () => {
		pickerFlag.value = true;
		missingCredentialIds.add('credential-1');
		try {
			const picker = mountModelPanel(config).findComponent({ name: 'AgentModelPicker' });
			expect(picker.props('credentialMissing')).toBe(true);
		} finally {
			missingCredentialIds.clear();
		}
	});

	it('marks a Gateway credits binding as missing when the gateway no longer serves the provider', () => {
		pickerFlag.value = true;
		const missing = (model: string) =>
			mountModelPanel({ ...config, model, credential: AI_GATEWAY_MANAGED_TAG })
				.findComponent({ name: 'AgentModelPicker' })
				.props('credentialMissing');

		expect(missing('openai/gpt-5-mini')).toBe(false);
		expect(missing('anthropic/claude-sonnet-5-5')).toBe(true);
		// Before the gateway config loads, no provider looks served. Do not warn yet.
		gatewayConfig.value = null;
		try {
			expect(missing('anthropic/claude-sonnet-5-5')).toBe(false);
		} finally {
			gatewayConfig.value = {};
		}
		// With the gateway turned off, no provider is served.
		gatewayEnabled.value = false;
		try {
			expect(missing('openai/gpt-5-mini')).toBe(true);
		} finally {
			gatewayEnabled.value = true;
		}
	});

	it('saves the Ollama credential that the user selects for the Ollama model of the agent', async () => {
		pickerFlag.value = true;
		const wrapper = mountModelPanel({
			...config,
			model: 'ollama/gemma4:latest',
			credential: 'ollama-1',
		});

		wrapper
			.findComponent({ name: 'AgentModelPicker' })
			.vm.$emit('select-credential', 'ollama', 'ollama-2');
		await wrapper.vm.$nextTick();

		expect(selectCredentialMock).toHaveBeenCalledExactlyOnceWith('ollama', 'ollama-2');
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({ credential: 'ollama-2' });
	});

	describe('installed chat model nodes', () => {
		const installedProvider = 'installed:CUSTOM.gatewayChatModel';
		const lockedGroup = {
			...gatewayGroup,
			nodeType: 'CUSTOM.lockedChatModel',
			displayName: 'Locked Chat Model',
			credentialTypes: ['lockedApi'],
			credentialId: 'locked-cred',
			credentials: [{ id: 'locked-cred', name: 'Locked' }],
		};

		beforeEach(() => {
			pickerFlag.value = true;
			installedGroups.value = [gatewayGroup, lockedGroup];
			restrictedCredentialTypes.add('lockedApi');
		});

		it('lists the models and credentials of an installed node, and marks a restricted node last', () => {
			const picker = mountModelPanel(config).findComponent({ name: 'AgentModelPicker' });

			expect(picker.props('models').map((row: { key: string }) => row.key)).toEqual([
				'anthropic/claude-sonnet-5-5',
				'anthropic/claude-3-haiku',
				`${installedProvider}/mistral-small-4`,
			]);
			expect(picker.props('providers').slice(-2)).toEqual([
				{
					provider: installedProvider,
					name: 'Gateway Chat Model',
					icon: { credentialType: 'gatewayApi', nodeType: 'CUSTOM.gatewayChatModel' },
					credentials: [{ id: 'gateway-cred', name: 'Gateway' }],
					selectedId: 'gateway-cred',
				},
				{
					provider: 'installed:CUSTOM.lockedChatModel',
					name: 'Locked Chat Model',
					icon: { credentialType: 'lockedApi', nodeType: 'CUSTOM.lockedChatModel' },
					credentials: [],
					selectedId: null,
					restriction: { name: 'lockedApi', available: false, scope: 'project' },
				},
			]);
		});

		it('saves a model of an installed node with the credential of that node', async () => {
			const wrapper = mountModelPanel(config);

			wrapper
				.findComponent({ name: 'AgentModelPicker' })
				.vm.$emit('change', { provider: installedProvider, model: 'mistral-small-4' });
			await wrapper.vm.$nextTick();

			expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toMatchObject({
				model: 'community/mistral-small-4',
				credential: 'gateway-cred',
			});
		});

		it('selects a credential of an installed node without saving it', async () => {
			const wrapper = mountModelPanel(config);

			wrapper
				.findComponent({ name: 'AgentModelPicker' })
				.vm.$emit('selectCredential', installedProvider, 'gateway-cred-2');
			await wrapper.vm.$nextTick();

			expect(selectInstalledCredentialMock).toHaveBeenCalledExactlyOnceWith(
				'CUSTOM.gatewayChatModel',
				'gateway-cred-2',
			);
			expect(
				wrapper.emitted('update:config'),
				'the agent runs another model, so the credential waits for a model of the node',
			).toBeUndefined();
		});

		it('saves a credential of the node that the agent runs at once', async () => {
			const wrapper = mountModelPanel({
				...config,
				model: 'community/mistral-small-4',
				credential: 'gateway-cred',
			});

			wrapper
				.findComponent({ name: 'AgentModelPicker' })
				.vm.$emit('selectCredential', installedProvider, 'gateway-cred-2');
			await wrapper.vm.$nextTick();

			expect(selectInstalledCredentialMock).toHaveBeenCalledExactlyOnceWith(
				'CUSTOM.gatewayChatModel',
				'gateway-cred-2',
			);
			expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({
				credential: 'gateway-cred-2',
			});
		});

		it('shows a saved community model as the selected model of its node', () => {
			const picker = mountModelPanel({
				...config,
				model: 'community/mistral-small-4',
				credential: 'gateway-cred',
			}).findComponent({ name: 'AgentModelPicker' });

			expect(picker.props('selected')).toEqual({
				provider: installedProvider,
				model: 'mistral-small-4',
				name: 'Mistral Small 4',
			});
			expect(picker.props('credentialName')).toBe('Credential gateway-cred');
			expect(picker.props('credentialMissing')).toBe(false);
		});

		it('marks the credential as missing when the node of a saved community model is unknown', () => {
			const picker = mountModelPanel({
				...config,
				model: 'community/mistral-small-4',
				credential: 'unknown-cred',
			}).findComponent({ name: 'AgentModelPicker' });

			expect(picker.props('credentialMissing')).toBe(true);
		});
	});
});
