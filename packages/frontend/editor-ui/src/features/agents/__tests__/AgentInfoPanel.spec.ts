import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { mount } from '@vue/test-utils';
import type * as VueUse from '@vueuse/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import AgentInfoPanel from '../components/AgentInfoPanel.vue';
import type { ProviderCatalog } from '../composables/useAgentApi';
import type { AgentJsonConfig } from '../types';

const ensureLoadedMock = vi.fn();
const selectCredentialMock = vi.fn();
// Reactive holder mirroring the real composable, whose verified-default cache
// is a ref that updates when the backend response lands — watch getters that
// call the mock must re-run when tests change the value.
const defaultModelHolder = ref<Record<string, unknown> | null>(null);
const getDefaultModelForPickerMock = vi.fn(() => defaultModelHolder.value);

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
const { managedOpenAiModels } = vi.hoisted(() => ({
	managedOpenAiModels: {
		models: ['gpt-6-luna', 'gpt-image-2', 'whisper-1'].map((model) => ({
			provider: 'openai',
			model,
			name: model,
			description: null,
			createdAt: null,
			metadata: { functionCalling: true, available: true },
		})),
	},
}));

// The credential types that Gateway credits serve on the instance.
const { servedCredentialTypes } = vi.hoisted(() => ({
	servedCredentialTypes: { value: ['openAiApi'] },
}));

vi.mock('@/app/stores/aiGateway.store', () => ({
	useAiGatewayStore: () => ({
		canServeCredentialType: (type: string) => servedCredentialTypes.value.includes(type),
	}),
}));

const { credsHolder } = vi.hoisted(() => ({
	credsHolder: { value: { anthropic: 'credential-1' } as Record<string, string | null> },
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

vi.mock('@n8n/design-system', () => ({
	N8nVisuallyHidden: { template: '<slot />', props: ['asChild'] },
	N8nMarkdownEditor: {
		name: 'N8nMarkdownEditor',
		props: ['modelValue', 'variant', 'showToolbar', 'placeholder', 'readonly', 'maxHeight'],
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
	useToast: () => ({ showError: vi.fn() }),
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
		selectCredential: selectCredentialMock,
	}),
}));

vi.mock('../composables/useModelCatalog', () => ({
	useModelCatalog: () => ({
		catalog: modelCatalog,
		ensureLoaded: ensureLoadedMock,
		getModelsForPicker: (credentials: Record<string, string | null> | null) => ({
			// The managed (Gateway credits) list, for the n8n Router custom preset editor.
			...(credentials?.openai === '__AI_GATEWAY_MANAGED__' && { openai: managedOpenAiModels }),
			...(credentials?.deepseek === '__AI_GATEWAY_MANAGED__' && {
				deepseek: {
					models: [
						{
							provider: 'deepseek',
							model: 'deepseek-v4-pro',
							name: 'DeepSeek V4 Pro',
							description: null,
							createdAt: null,
							metadata: { functionCalling: true, available: true },
						},
					],
				},
			}),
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
		isLoading: ref(false),
	}),
}));

vi.mock('../components/AgentModelSelector.vue', () => ({
	default: {
		name: 'AgentModelSelector',
		template: '<div data-testid="agent-model-selector" />',
		props: [
			'selectedModel',
			'credentials',
			'warnMissingCredentials',
			'modelsByProvider',
			'allowCustomRouterPreset',
		],
		emits: ['change', 'select-credential', 'configure-credential', 'edit-router-preset'],
	},
}));

vi.mock('../components/AgentN8nRouterPresetModal.vue', () => ({
	default: {
		name: 'AgentN8nRouterPresetModal',
		template: '<div />',
		props: ['open', 'preset', 'modelsByProvider', 'disabled'],
		emits: ['update:open', 'save'],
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
		modelCatalog.value = makeCatalog();
		servedCredentialTypes.value = ['openAiApi'];
		credsHolder.value = { anthropic: 'credential-1' };
		defaultModelHolder.value = null;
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

	it('saves a custom n8n Router preset with the managed credential and keeps other settings', async () => {
		credsHolder.value = { anthropic: 'credential-1', 'n8n-router': AI_GATEWAY_MANAGED_TAG };
		const preset = {
			label: 'Support routing',
			tiers: {
				simple: { provider: 'openai', model: 'gpt-6-luna' },
				moderate: { provider: 'openai', model: 'gpt-6.1-terra' },
				complex: { provider: 'openai', model: 'gpt-6.2-sol' },
			},
		};
		const wrapper = mount(AgentInfoPanel, {
			props: {
				config: {
					name: 'Support agent',
					model: 'anthropic/claude-sonnet-5-5',
					credential: 'credential-1',
					instructions: 'Help users.',
					config: { toolCallConcurrency: 2 },
				},
				projectId: 'project-1',
				showInstructions: false,
				embedded: true,
				allowCustomRouterPreset: true,
			},
		});

		wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('edit-router-preset');
		await wrapper.vm.$nextTick();
		const modal = wrapper.findComponent({ name: 'AgentN8nRouterPresetModal' });
		expect(modal.props('open')).toBe(true);

		modal.vm.$emit('save', preset);
		await wrapper.vm.$nextTick();

		const last = wrapper.emitted('update:config')?.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last).toMatchObject({ model: 'n8n-router/custom', credential: AI_GATEWAY_MANAGED_TAG });
		expect(last.config).toMatchObject({ toolCallConcurrency: 2, n8nRouter: preset });
	});

	it('offers only the chat models of gateway-served providers in the custom preset editor', async () => {
		// Anthropic has models in the picker, but Gateway credits do not serve it here.
		servedCredentialTypes.value = ['openAiApi', 'deepSeekApi'];
		modelCatalog.value = {
			...makeCatalog(),
			openai: {
				id: 'openai',
				name: 'OpenAI',
				models: {
					'gpt-6-luna': { id: 'gpt-6-luna', name: 'gpt-6-luna', toolCall: true },
					// Calls tools, but writes images: not a chat model.
					'gpt-image-2': {
						id: 'gpt-image-2',
						name: 'gpt-image-2',
						toolCall: true,
						modalities: { input: ['text', 'image'], output: ['text', 'image'] },
					},
					'whisper-1': { id: 'whisper-1', name: 'whisper-1', toolCall: false },
				},
			},
			deepseek: {
				id: 'deepseek',
				name: 'DeepSeek',
				models: {
					'deepseek-v4-pro': {
						id: 'deepseek-v4-pro',
						name: 'DeepSeek V4 Pro',
						toolCall: true,
						modalities: { input: ['text'], output: ['text'] },
					},
				},
			},
		};
		const wrapper = mount(AgentInfoPanel, {
			props: {
				config: {
					name: 'Support agent',
					model: 'anthropic/claude-sonnet-5-5',
					credential: 'credential-1',
					instructions: 'Help users.',
				},
				projectId: 'project-1',
				showInstructions: false,
				embedded: true,
				allowCustomRouterPreset: true,
			},
		});

		wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('edit-router-preset');
		await wrapper.vm.$nextTick();

		const models = wrapper
			.findComponent({ name: 'AgentN8nRouterPresetModal' })
			.props('modelsByProvider') as Record<string, { models: Array<{ model: string }> }>;
		expect(Object.keys(models)).toEqual(['openai', 'deepseek']);
		expect(models.openai.models.map((m) => m.model)).toEqual(['gpt-6-luna']);
		expect(models.deepseek.models.map((m) => m.model)).toEqual(['deepseek-v4-pro']);
	});

	it('does not offer the custom preset unless the host allows it (inline agents have no config)', () => {
		const wrapper = mountModelPanel({
			name: 'Support agent',
			model: 'anthropic/claude-sonnet-5-5',
			credential: 'credential-1',
			instructions: 'Help users.',
		});

		expect(selectorProps(wrapper).allowCustomRouterPreset).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentN8nRouterPresetModal' }).exists()).toBe(false);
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
});
