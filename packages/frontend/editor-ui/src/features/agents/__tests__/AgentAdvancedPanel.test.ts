/* eslint-disable import-x/no-extraneous-dependencies -- test-only pattern */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import type * as VueUse from '@vueuse/core';

import type { AgentSandboxEgressPolicy } from '@n8n/api-types';
import AgentAdvancedPanel from '../components/AgentAdvancedPanel.vue';
import AgentWebSearchSection from '../components/AgentWebSearchSection.vue';
import type { ProviderCatalog } from '../composables/useAgentApi';
import type { AgentJsonConfig } from '../types';

const ensureLoadedMock = vi.fn();
const openNewCredentialMock = vi.hoisted(() => vi.fn());
const modelCatalog = ref<ProviderCatalog>({});

type MockProject = { id: string; scopes: string[] };
const CREDENTIAL_CREATE_SCOPES = ['credential:create'];
// Mutable per test (reset in beforeEach) so the project → permission resolution can be exercised.
const projectsStoreState = vi.hoisted(() => ({
	currentProject: null as MockProject | null,
	personalProject: null as MockProject | null,
	myProjects: [] as MockProject[],
}));

const settingsStoreState = vi.hoisted(() => ({
	moduleSettings: {
		agents: {
			sandboxEnabled: false,
			sandboxEgressPolicy: 'disabled' as AgentSandboxEgressPolicy,
		},
	} as {
		agents?: {
			sandboxEnabled?: boolean;
			sandboxEgressPolicy?: AgentSandboxEgressPolicy;
		};
	},
}));

vi.mock('../composables/useModelCatalog', () => ({
	useModelCatalog: () => ({
		catalog: modelCatalog,
		getModelInfo: (provider: string, model: string) => modelCatalog.value[provider]?.models[model],
		ensureLoaded: ensureLoadedMock,
	}),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string) =>
			({
				'agents.builder.advanced.reasoning.hint': 'Let the model reason before responding.',
				'agents.builder.advanced.reasoning.unsupportedHint':
					'This model does not support reasoning',
				'agents.builder.advanced.reasoning.noModelHint': 'No model selected',
				'agents.builder.advanced.sandboxEgress.hint':
					'Send and receive information over the public internet',
				'agents.builder.advanced.sandboxEgress.disabledHint': 'Disabled at the instance level',
				'nodeCredentials.createNew': 'Create new credential',
				'nodeCredentials.createNew.permissionDenied':
					'Your current role does not allow you to create credentials',
			})[key] ?? key,
	}),
}));

// The web-search section pulls in the gateway composable; keep it disabled here
// so no managed option renders and the real gateway store stays out of the mount.
vi.mock('@/app/composables/useAiGateway', () => ({
	useAiGateway: () => ({
		isEnabled: { value: false },
		balance: { value: undefined },
		fetchConfig: vi.fn().mockResolvedValue(undefined),
		fetchWallet: vi.fn().mockResolvedValue(undefined),
		canServeCredentialType: () => false,
	}),
}));

vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		allCredentials: [
			{ id: 'brave-1', name: 'Brave Key', type: 'braveSearchApi' },
			{ id: 'searxng-1', name: 'SearXNG', type: 'searXngApi' },
		],
		getCredentialTypeByName: (type: string) => ({ displayName: type }),
	}),
}));

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => projectsStoreState,
}));

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({ openNewCredential: openNewCredentialMock }),
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => settingsStoreState,
}));

vi.mock('../components/AgentMemoryModelSetting.vue', () => ({
	default: {
		name: 'AgentMemoryModelSetting',
		template: '<div data-testid="agent-memory-model-setting" />',
		props: ['config', 'disabled', 'projectId'],
		emits: ['update:config'],
	},
}));

// Numeric/reasoning sub-controls debounce — execute synchronously in the test.
vi.mock('@vueuse/core', async (importOriginal) => {
	const actual = await importOriginal<typeof VueUse>();
	return {
		...actual,
		useDebounceFn: (fn: (...args: unknown[]) => unknown) => fn,
	};
});

const globalStubs = {
	N8nIcon: { template: '<span v-bind="$attrs" />', props: ['icon', 'size'] },
	N8nText: { template: '<span><slot /></span>' },
	N8nInputNumber: {
		props: ['modelValue', 'disabled', 'min', 'max', 'precision', 'placeholder'],
		emits: ['update:modelValue'],
		template:
			'<input :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', Number($event.target.value))" />',
	},
	// Keep <select> as the single root so `findComponent('[data-testid=…]')` matches the stub;
	// the footer slot is where CredentialsDropdown renders "Create new credential".
	N8nSelect: {
		props: ['modelValue', 'disabled'],
		emits: ['update:modelValue'],
		template:
			'<select v-bind="$attrs" :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)"><slot /><slot name="footer" /></select>',
	},
	N8nSelect2: {
		props: ['modelValue', 'disabled', 'items'],
		emits: ['update:modelValue'],
		template:
			'<select v-bind="$attrs" :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)" />',
	},
	// Select.vue registers as Select. Stub that name so tests do not mount the real control.
	Select: {
		props: ['modelValue', 'disabled', 'items'],
		emits: ['update:modelValue'],
		template:
			'<select v-bind="$attrs" :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)" />',
	},
	N8nTooltip: {
		props: ['disabled', 'content'],
		template:
			'<span :data-tooltip-disabled="String(disabled)" :data-tooltip-content="content"><slot /></span>',
	},
	N8nOption: {
		name: 'N8nOption',
		props: ['value', 'label'],
		template: '<option :value="value">{{ label }}</option>',
	},
	Option: {
		props: ['value', 'label'],
		template: '<option :value="value">{{ label }}</option>',
	},
	N8nSwitch: {
		props: ['modelValue', 'disabled'],
		emits: ['update:modelValue'],
		template:
			'<button :disabled="disabled" :data-checked="modelValue" @click="$emit(\'update:modelValue\', !modelValue)" />',
	},
};

function makeConfig(overrides: Partial<AgentJsonConfig> = {}): AgentJsonConfig {
	return {
		name: 'A',
		instructions: 'i',
		model: 'anthropic/claude-sonnet-4-6',
		credential: 'c',
		...overrides,
	} as AgentJsonConfig;
}

function makeCatalog(): ProviderCatalog {
	return {
		anthropic: {
			id: 'anthropic',
			name: 'Anthropic',
			models: {
				'claude-sonnet-4-6': {
					id: 'claude-sonnet-4-6',
					name: 'Claude Sonnet 4.6',
					reasoning: true,
					toolCall: true,
				},
			},
		},
		google: {
			id: 'google',
			name: 'Google',
			models: {
				'gemini-pro': {
					id: 'gemini-pro',
					name: 'Gemini Pro',
					reasoning: true,
					toolCall: true,
				},
			},
		},
		openai: {
			id: 'openai',
			name: 'OpenAI',
			models: {
				'gpt-4.1-mini': {
					id: 'gpt-4.1-mini',
					name: 'GPT-4.1 mini',
					reasoning: false,
					toolCall: true,
				},
				'gpt-unknown': {
					id: 'gpt-unknown',
					name: 'GPT Unknown',
					toolCall: true,
				},
			},
		},
		'aws-bedrock': {
			id: 'aws-bedrock',
			name: 'AWS Bedrock',
			models: {
				'anthropic.claude-sonnet-5-5': {
					id: 'anthropic.claude-sonnet-5-5',
					name: 'Claude Sonnet 5.5',
					reasoning: true,
					toolCall: true,
				},
			},
		},
	};
}

function emitSelectValue(wrapper: ReturnType<typeof mount>, testId: string, value: string) {
	const select = wrapper.findComponent(`[data-testid="${testId}"]`) as unknown as {
		vm: { $emit: (event: 'update:modelValue', value: string) => void };
	};
	select.vm.$emit('update:modelValue', value);
}

function findStubComponent(wrapper: ReturnType<typeof mount>, testId: string) {
	return wrapper.findComponent(`[data-testid="${testId}"]`) as unknown as {
		exists: () => boolean;
		props: (name: string) => unknown;
	};
}

describe('AgentAdvancedPanel', () => {
	beforeEach(() => {
		ensureLoadedMock.mockReset();
		openNewCredentialMock.mockReset();
		modelCatalog.value = makeCatalog();
		projectsStoreState.currentProject = { id: 'project-1', scopes: CREDENTIAL_CREATE_SCOPES };
		projectsStoreState.personalProject = null;
		projectsStoreState.myProjects = [];
		settingsStoreState.moduleSettings = {
			agents: { sandboxEnabled: false, sandboxEgressPolicy: 'disabled' },
		};
	});

	it('renders the advanced section without a collapsible heading', () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig() },
			global: { stubs: globalStubs },
		});

		expect(wrapper.text()).toContain('agents.builder.advanced.title');
		expect(wrapper.find('[data-testid="agent-memory-model-setting"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-advanced-trigger"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-advanced-chevron"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-behavior-panel"]').isVisible()).toBe(true);
		expect(wrapper.find('[data-testid="agent-reasoning-toggle"]').isVisible()).toBe(true);
	});

	it('updates compression model warnings after changing the cap', async () => {
		modelCatalog.value.openai.models['gpt-4.1-mini'].limits = { context: 1_000_000 };
		modelCatalog.value.anthropic.models['claude-sonnet-4-6'].limits = { context: 128_000 };
		const config = makeConfig({
			model: 'openai/gpt-4.1-mini',
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: {
					windowShares: { maxContextWindowTokens: 500_000 },
					observerModel: { model: 'anthropic/claude-sonnet-4-6', credential: 'example' },
				},
			},
		});
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		expect(
			wrapper.find('[data-testid="agent-memory-context-window-observer-warning"]').text(),
		).toContain('observer.exceeds');
		expect(
			wrapper.find('[data-testid="agent-memory-context-window-reflector-warning"]').exists(),
		).toBe(false);
		await wrapper.setProps({
			config: {
				...config,
				memory: {
					...config.memory!,
					observationalMemory: {
						...config.memory!.observationalMemory,
						windowShares: { maxContextWindowTokens: 160_000 },
					},
				},
			},
		});
		expect(
			wrapper.find('[data-testid="agent-memory-context-window-observer-warning"]').exists(),
		).toBe(false);
	});

	it('does not render web search controls', function doesNotRenderWebSearchControls() {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig() },
			global: { stubs: globalStubs },
		});

		expect(wrapper.findComponent(AgentWebSearchSection).exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-web-search-method"]').exists()).toBe(false);
	});

	it('loads the model catalog for the current project', () => {
		mount(AgentAdvancedPanel, {
			props: { config: makeConfig(), projectId: 'project-1' },
			global: { stubs: globalStubs },
		});

		expect(ensureLoadedMock).toHaveBeenCalledWith('project-1');
	});

	it('shows the configured reasoning effort when the selected model supports reasoning', async () => {
		const config = makeConfig({
			model: 'google/gemini-pro',
			config: { reasoning: 'high' },
		} as Partial<AgentJsonConfig>);
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config, projectId: 'project-1' },
			global: { stubs: globalStubs },
		});
		await nextTick();
		const effort = findStubComponent(wrapper, 'agent-reasoning-effort-select');
		expect(effort.exists()).toBe(true);
		expect(effort.props('modelValue')).toBe('high');
		expect(wrapper.find('[data-testid="agent-budget-tokens-input"]').exists()).toBe(false);
	});

	it('shows the reasoning toggle when the selected model supports reasoning', () => {
		const config = makeConfig({
			model: 'aws-bedrock/anthropic.claude-sonnet-5-5',
		});
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config, projectId: 'project-1' },
			global: { stubs: globalStubs },
		});
		const toggle = wrapper.find('[data-testid="agent-reasoning-toggle"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.attributes('disabled')).toBeUndefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe(
			'Let the model reason before responding.',
		);
	});

	it('enables generic medium reasoning when the toggle flips on', async () => {
		const config = makeConfig({ model: 'google/gemini-pro' });
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config, projectId: 'project-1' },
			global: { stubs: globalStubs },
		});
		await wrapper.find('[data-testid="agent-reasoning-toggle"]').trigger('click');
		const events = wrapper.emitted('update:config') ?? [];
		expect(events.length).toBeGreaterThan(0);
		const last = events[events.length - 1][0] as Partial<AgentJsonConfig>;
		expect(last.config?.reasoning).toBe('medium');
	});

	it('updates the generic reasoning effort', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({ config: { reasoning: 'medium' } }),
				projectId: 'project-1',
			},
			global: { stubs: { ...globalStubs, Select: globalStubs.N8nSelect } },
		});

		emitSelectValue(wrapper, 'agent-reasoning-effort-select', 'low');
		await nextTick();

		const events = wrapper.emitted('update:config') ?? [];
		const last = events.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last.config?.reasoning).toBe('low');
	});

	it('removes reasoning when the toggle flips off', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({ config: { reasoning: 'medium' } }),
				projectId: 'project-1',
			},
			global: { stubs: globalStubs },
		});

		await wrapper.find('[data-testid="agent-reasoning-toggle"]').trigger('click');

		const events = wrapper.emitted('update:config') ?? [];
		const last = events.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last.config?.reasoning).toBeUndefined();
	});

	it('disables reasoning and explains when the selected model does not support it', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({
					model: 'openai/gpt-4.1-mini',
					config: { reasoning: 'high', toolCallConcurrency: 3 },
				}),
				projectId: 'project-1',
			},
			global: { stubs: globalStubs },
		});
		await nextTick();

		const toggle = wrapper.find('[data-testid="agent-reasoning-toggle"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.attributes('disabled')).toBeDefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe(
			'This model does not support reasoning',
		);
		expect(findStubComponent(wrapper, 'agent-reasoning-effort-select').props('disabled')).toBe(
			true,
		);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('disables reasoning and explains when no model is selected', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({
					model: '',
					config: { reasoning: 'medium' },
				}),
				projectId: 'project-1',
			},
			global: { stubs: globalStubs },
		});
		await nextTick();

		const toggle = wrapper.find('[data-testid="agent-reasoning-toggle"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.attributes('disabled')).toBeDefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe('No model selected');
		expect(findStubComponent(wrapper, 'agent-reasoning-effort-select').props('disabled')).toBe(
			true,
		);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('keeps reasoning enabled while support metadata loads', async () => {
		modelCatalog.value = {};
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig(),
				projectId: 'project-1',
			},
			global: { stubs: globalStubs },
		});

		const toggle = wrapper.find('[data-testid="agent-reasoning-toggle"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.attributes('disabled')).toBeUndefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe(
			'Let the model reason before responding.',
		);

		modelCatalog.value = makeCatalog();
		await nextTick();

		expect(toggle.attributes('disabled')).toBeUndefined();
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('disables reasoning when loaded metadata explicitly marks the model unsupported', async () => {
		modelCatalog.value = {};
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({ model: 'openai/gpt-4.1-mini' }),
				projectId: 'project-1',
			},
			global: { stubs: globalStubs },
		});

		const toggle = wrapper.find('[data-testid="agent-reasoning-toggle"]');
		expect(toggle.attributes('disabled')).toBeUndefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe(
			'Let the model reason before responding.',
		);

		modelCatalog.value = makeCatalog();
		await nextTick();

		expect(toggle.attributes('disabled')).toBeDefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe(
			'This model does not support reasoning',
		);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('keeps reasoning enabled when the catalog model omits support metadata', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({
					model: 'openai/gpt-unknown',
					config: { reasoning: 'medium' },
				}),
				projectId: 'project-1',
			},
			global: { stubs: globalStubs },
		});
		await nextTick();

		const toggle = wrapper.find('[data-testid="agent-reasoning-toggle"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.attributes('disabled')).toBeUndefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe(
			'Let the model reason before responding.',
		);
		expect(findStubComponent(wrapper, 'agent-reasoning-effort-select').props('disabled')).toBe(
			false,
		);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('disables reasoning when the selected model changes to an unsupported model', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({ config: { reasoning: 'high' } }),
				projectId: 'project-1',
			},
			global: { stubs: globalStubs },
		});
		expect(wrapper.find('[data-testid="agent-reasoning-toggle"]').exists()).toBe(true);

		await wrapper.setProps({
			config: makeConfig({
				model: 'openai/gpt-4.1-mini',
				config: { reasoning: 'high' },
			}),
		});
		await nextTick();

		const toggle = wrapper.find('[data-testid="agent-reasoning-toggle"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.attributes('disabled')).toBeDefined();
		expect(wrapper.find('[data-testid="agent-reasoning-hint"]').text()).toBe(
			'This model does not support reasoning',
		);
		expect(findStubComponent(wrapper, 'agent-reasoning-effort-select').props('disabled')).toBe(
			true,
		);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it.each([
		'anthropic/claude-sonnet-5-5',
		'openrouter/anthropic/claude-sonnet-5.5',
		'google-vertex/claude-sonnet-5-5',
	])('shows a default 1h cache duration for %s', async (model) => {
		const config = makeConfig({ model });
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		await nextTick();
		expect(findStubComponent(wrapper, 'agent-prompt-caching-toggle').props('modelValue')).toBe(
			true,
		);
		const ttlSelect = findStubComponent(wrapper, 'agent-prompt-caching-ttl-select');
		expect(ttlSelect.exists()).toBe(true);
		expect(ttlSelect.props('modelValue')).toBe('1h');
	});

	it('shows the prompt caching toggle without a cache duration for OpenAI', () => {
		const config = makeConfig({ model: 'openai/gpt-5.1' });
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		expect(findStubComponent(wrapper, 'agent-prompt-caching-toggle').props('modelValue')).toBe(
			true,
		);
		expect(wrapper.find('[data-testid="agent-prompt-caching-ttl-select"]').exists()).toBe(false);
	});

	it('saves enabled: false when the user turns prompt caching off', async () => {
		const config = makeConfig({
			model: 'openai/gpt-5.1',
			config: { promptCaching: { enabled: true } },
		});
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		await wrapper.find('[data-testid="agent-prompt-caching-toggle"]').trigger('click');
		const last = wrapper.emitted('update:config')?.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last.config?.promptCaching).toEqual({ enabled: false });
	});

	it('shows prompt caching as off and hides the cache duration when the config turned it off', () => {
		const config = makeConfig({
			model: 'anthropic/claude-sonnet-5-5',
			config: { promptCaching: { enabled: false, anthropic: { ttl: '5m' } } },
		});
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		expect(findStubComponent(wrapper, 'agent-prompt-caching-toggle').props('modelValue')).toBe(
			false,
		);
		expect(wrapper.find('[data-testid="agent-prompt-caching-ttl-select"]').exists()).toBe(false);
	});

	it('keeps the Anthropic cache duration when the user turns prompt caching back on', async () => {
		const config = makeConfig({
			model: 'anthropic/claude-sonnet-5-5',
			config: { promptCaching: { enabled: false, anthropic: { ttl: '5m' } } },
		});
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		await wrapper.find('[data-testid="agent-prompt-caching-toggle"]').trigger('click');
		const last = wrapper.emitted('update:config')?.at(-1)?.[0] as Partial<AgentJsonConfig>;
		expect(last.config?.promptCaching).toEqual({ enabled: true, anthropic: { ttl: '5m' } });
	});

	it.each([
		'google/gemini-pro',
		'openrouter/google/gemini-2.5-pro',
		'google-vertex/gemini-2.5-pro',
	])('hides the cache duration for %s', (model) => {
		const config = makeConfig({ model });
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		expect(wrapper.find('[data-testid="agent-prompt-caching-toggle"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-prompt-caching-ttl-select"]').exists()).toBe(false);
	});

	it.each([
		'anthropic/claude-sonnet-5-5',
		'openrouter/anthropic/claude-sonnet-5.5',
		'google-vertex/claude-sonnet-5-5',
	])('saves the selected cache duration for %s', (model) => {
		const config = makeConfig({ model });
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		emitSelectValue(wrapper, 'agent-prompt-caching-ttl-select', '5m');
		const events = wrapper.emitted('update:config') ?? [];
		expect(events.length).toBeGreaterThan(0);
		const last = events[events.length - 1][0] as Partial<AgentJsonConfig>;
		expect(last.config?.promptCaching).toEqual({ enabled: true, anthropic: { ttl: '5m' } });
	});

	it('disables every control when the disabled prop is true', () => {
		const config = makeConfig();
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config, disabled: true },
			global: { stubs: globalStubs },
		});
		expect(
			wrapper.find('[data-testid="agent-reasoning-toggle"]').attributes('disabled'),
		).toBeDefined();
		expect(
			wrapper.find('[data-testid="agent-concurrency-input"]').attributes('disabled'),
		).toBeDefined();
		expect(
			wrapper.find('[data-testid="agent-max-iterations-input"]').attributes('disabled'),
		).toBeDefined();
	});

	it('renders the max-iterations input', () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig() },
			global: { stubs: globalStubs },
		});
		expect(wrapper.find('[data-testid="agent-max-iterations-input"]').exists()).toBe(true);
	});

	it('initialises max-iterations input to the default when unset in config', () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig() },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-max-iterations-input"]');
		expect(Number(input.element.getAttribute('value'))).toBe(100);
	});

	it('initialises max-iterations input from config', () => {
		const config = makeConfig({ config: { maxIterations: 42 } } as Partial<AgentJsonConfig>);
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-max-iterations-input"]');
		expect(Number(input.element.getAttribute('value'))).toBe(42);
	});

	it('emits update:config with maxIterations when the field changes', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig() },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-max-iterations-input"]');
		await input.setValue('15');
		const events = wrapper.emitted('update:config') ?? [];
		expect(events.length).toBeGreaterThan(0);
		const last = events[events.length - 1][0] as Partial<AgentJsonConfig>;
		expect(last.config?.maxIterations).toBe(15);
	});

	it('removes maxIterations from config when the field is cleared (NaN)', async () => {
		const config = makeConfig({ config: { maxIterations: 10 } } as Partial<AgentJsonConfig>);
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-max-iterations-input"]');
		// Non-numeric input produces NaN — treated as "clear" → key removed from config
		await input.setValue('abc');
		const events = wrapper.emitted('update:config') ?? [];
		expect(events.length).toBeGreaterThan(0);
		const last = events[events.length - 1][0] as Partial<AgentJsonConfig>;
		expect(last.config).not.toHaveProperty('maxIterations');
	});

	it.each([
		['config has not loaded', null],
		['config block is absent', makeConfig()],
		['toolCallConcurrency is unset', makeConfig({ config: { toolCallConcurrency: undefined } })],
	] as const)('shows the runtime concurrency default when %s', (_description, config) => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-concurrency-input"]');
		expect(Number(input.element.getAttribute('value'))).toBe(1);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('shows explicit concurrency and restores the runtime default when it is removed', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig({ config: { toolCallConcurrency: 7 } }) },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-concurrency-input"]');
		expect(Number(input.element.getAttribute('value'))).toBe(7);
		await wrapper.setProps({ config: makeConfig({ config: {} }) });
		expect(Number(input.element.getAttribute('value'))).toBe(1);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('resets cleared concurrency to the runtime default and preserves other settings', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig({ config: { toolCallConcurrency: 7, maxIterations: 42 } }) },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-concurrency-input"]');
		await input.setValue('abc');
		expect(Number(input.element.getAttribute('value'))).toBe(1);
		expect(wrapper.emitted('update:config')).toEqual([
			[{ config: { toolCallConcurrency: 1, maxIterations: 42 } }],
		]);
	});

	it('saves the memory context window and preserves other memory settings', async () => {
		const memory = {
			enabled: true,
			storage: 'n8n' as const,
			observationalMemory: {
				observerThresholdTokens: 4_000,
				windowShares: { maxContextWindowTokens: 32_000 },
			},
		};
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig({ memory }) },
			global: { stubs: globalStubs },
		});
		const input = wrapper.findComponent('[data-testid="agent-memory-context-window-input"]');
		expect(input.props('modelValue')).toBe(32_000);
		input.vm.$emit('update:modelValue', 64_000);
		await nextTick();
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({
			memory: {
				...memory,
				observationalMemory: {
					...memory.observationalMemory,
					windowShares: { maxContextWindowTokens: 64_000 },
				},
			},
		});
		await wrapper.setProps({
			config: makeConfig({
				memory: {
					...memory,
					observationalMemory: { windowShares: { maxContextWindowTokens: 16_000 } },
				},
			}),
		});
		expect(input.props('modelValue')).toBe(16_000);
	});

	it('removes an empty window object when the cap is cleared', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: {
				config: makeConfig({
					memory: {
						enabled: true,
						storage: 'n8n',
						observationalMemory: { windowShares: { maxContextWindowTokens: 32_000 } },
					},
				}),
			},
			global: { stubs: globalStubs },
		});
		wrapper
			.findComponent('[data-testid="agent-memory-context-window-input"]')
			.vm.$emit('update:modelValue', NaN);
		await nextTick();
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({
			memory: { enabled: true, storage: 'n8n', observationalMemory: {} },
		});
	});

	it.each([-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1])(
		'does not save an invalid memory cap %s',
		async (value) => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig({ memory: { enabled: true, storage: 'n8n' } }) },
				global: { stubs: globalStubs },
			});
			wrapper
				.findComponent('[data-testid="agent-memory-context-window-input"]')
				.vm.$emit('update:modelValue', value);
			await nextTick();
			expect(wrapper.emitted('update:config')).toBeUndefined();
		},
	);

	it.each([true, false])(
		'disables the memory cap for read-only or disabled memory (%s)',
		async (readOnly) => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: {
					config: makeConfig({ memory: { enabled: !readOnly ? false : true, storage: 'n8n' } }),
					disabled: readOnly,
				},
				global: { stubs: globalStubs },
			});
			const input = wrapper.findComponent('[data-testid="agent-memory-context-window-input"]');
			expect(input.props('disabled')).toBe(true);
			input.vm.$emit('update:modelValue', 64_000);
			await nextTick();
			expect(wrapper.emitted('update:config')).toBeUndefined();
		},
	);

	it('edits and clears the cap with the real numeric control', async () => {
		const config = makeConfig({
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: { windowShares: { maxContextWindowTokens: 32_000 } },
			},
		});
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config },
			global: { stubs: { ...globalStubs, N8nInputNumber: false } },
		});
		const input = wrapper.find('[data-testid="agent-memory-context-window-input"] input');
		expect(input.exists()).toBe(true);
		await input.setValue('64000');
		await input.trigger('blur');
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({
			memory: {
				...config.memory,
				observationalMemory: { windowShares: { maxContextWindowTokens: 64_000 } },
			},
		});
		await wrapper.setProps({
			config: makeConfig({
				memory: {
					...config.memory!,
					observationalMemory: { windowShares: { maxContextWindowTokens: 64_000 } },
				},
			}),
		});
		await input.setValue('');
		await input.trigger('blur');
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({
			memory: { ...config.memory, observationalMemory: {} },
		});
	});

	it('allows zero to remove the memory cap', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig({ memory: { enabled: true, storage: 'n8n' } }) },
			global: { stubs: globalStubs },
		});
		wrapper
			.findComponent('[data-testid="agent-memory-context-window-input"]')
			.vm.$emit('update:modelValue', 0);
		await nextTick();
		expect(wrapper.emitted('update:config')?.at(-1)?.[0]).toEqual({
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: { windowShares: { maxContextWindowTokens: 0 } },
			},
		});
	});

	it('emits update:config with toolCallConcurrency when the concurrency field changes', async () => {
		const wrapper = mount(AgentAdvancedPanel, {
			props: { config: makeConfig() },
			global: { stubs: globalStubs },
		});
		const input = wrapper.find('[data-testid="agent-concurrency-input"]');
		await input.setValue('5');
		const events = wrapper.emitted('update:config') ?? [];
		expect(events.length).toBeGreaterThan(0);
		const last = events[events.length - 1][0] as Partial<AgentJsonConfig>;
		expect(last.config?.toolCallConcurrency).toBe(5);
	});

	describe('sandbox internet access', () => {
		it('hides the sandbox internet access setting when sandboxes are disabled on the instance', () => {
			settingsStoreState.moduleSettings = {
				agents: { sandboxEnabled: false, sandboxEgressPolicy: 'opt-in' },
			};

			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig() },
				global: { stubs: globalStubs },
			});

			expect(wrapper.find('[data-testid="agent-sandbox-egress-row"]').exists()).toBe(false);
		});

		it('hides the sandbox internet access setting when agents module settings are absent', () => {
			settingsStoreState.moduleSettings = {};

			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig() },
				global: { stubs: globalStubs },
			});

			expect(wrapper.find('[data-testid="agent-sandbox-egress-row"]').exists()).toBe(false);
		});

		it('shows the toggle disabled and off with an instance-level hint when policy is disabled', async () => {
			settingsStoreState.moduleSettings = {
				agents: { sandboxEnabled: true, sandboxEgressPolicy: 'disabled' },
			};

			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig({ config: { sandboxEgress: true } }) },
				global: { stubs: globalStubs },
			});

			const toggle = findStubComponent(wrapper, 'agent-sandbox-egress-toggle');
			expect(toggle.exists()).toBe(true);
			expect(toggle.props('modelValue')).toBe(false);
			expect(toggle.props('disabled')).toBe(true);
			expect(wrapper.find('[data-testid="agent-sandbox-egress-hint"]').text()).toBe(
				'Disabled at the instance level',
			);

			await wrapper.find('[data-testid="agent-sandbox-egress-toggle"]').trigger('click');
			expect(wrapper.emitted('update:config')).toBeUndefined();
		});

		it('defaults to off under opt-in policy and emits sandboxEgress when toggled', async () => {
			settingsStoreState.moduleSettings = {
				agents: { sandboxEnabled: true, sandboxEgressPolicy: 'opt-in' },
			};

			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig({ config: { maxIterations: 25 } }) },
				global: { stubs: globalStubs },
			});

			const toggle = findStubComponent(wrapper, 'agent-sandbox-egress-toggle');
			expect(toggle.props('modelValue')).toBe(false);
			expect(toggle.props('disabled')).toBe(false);
			expect(wrapper.find('[data-testid="agent-sandbox-egress-hint"]').text()).toBe(
				'Send and receive information over the public internet',
			);

			await wrapper.find('[data-testid="agent-sandbox-egress-toggle"]').trigger('click');
			expect(wrapper.emitted('update:config')).toEqual([
				[{ config: { maxIterations: 25, sandboxEgress: true } }],
			]);
		});

		it('defaults to on under opt-out policy and emits false when turned off', async () => {
			settingsStoreState.moduleSettings = {
				agents: { sandboxEnabled: true, sandboxEgressPolicy: 'opt-out' },
			};

			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig({ config: { maxIterations: 25 } }) },
				global: { stubs: globalStubs },
			});

			const toggle = findStubComponent(wrapper, 'agent-sandbox-egress-toggle');
			expect(toggle.props('modelValue')).toBe(true);
			expect(toggle.props('disabled')).toBe(false);

			await wrapper.find('[data-testid="agent-sandbox-egress-toggle"]').trigger('click');
			expect(wrapper.emitted('update:config')).toEqual([
				[{ config: { maxIterations: 25, sandboxEgress: false } }],
			]);
		});

		it('disables the toggle when the panel is read-only even under opt-in policy', () => {
			settingsStoreState.moduleSettings = {
				agents: { sandboxEnabled: true, sandboxEgressPolicy: 'opt-in' },
			};

			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig(), disabled: true },
				global: { stubs: globalStubs },
			});

			expect(findStubComponent(wrapper, 'agent-sandbox-egress-toggle').props('disabled')).toBe(
				true,
			);
		});
	});

	describe('responses API', () => {
		it('hides the switch for an Anthropic model', () => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: { config: makeConfig(), projectId: 'project-1' },
				global: { stubs: globalStubs },
			});

			expect(wrapper.find('[data-testid="agent-responses-api-row"]').exists()).toBe(false);
		});

		it('shows the switch for a Foundry OpenAI deployment', () => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: {
					config: makeConfig({ model: 'azure-openai/gpt-6-luna' }),
					projectId: 'project-1',
				},
				global: { stubs: globalStubs },
			});

			expect(wrapper.find('[data-testid="agent-responses-api-row"]').exists()).toBe(true);
		});

		it('hides the switch for a Claude deployment on Foundry', () => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: {
					config: makeConfig({ model: 'azure-openai/anthropic/my-claude' }),
					projectId: 'project-1',
				},
				global: { stubs: globalStubs },
			});

			expect(wrapper.find('[data-testid="agent-responses-api-row"]').exists()).toBe(false);
		});

		it('stores responsesApiEnabled when the switch turns on', async () => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: {
					config: makeConfig({
						model: 'azure-openai/gpt-6-luna',
						config: { maxIterations: 25 },
					}),
					projectId: 'project-1',
				},
				global: { stubs: globalStubs },
			});

			await wrapper.find('[data-testid="agent-responses-api-toggle"]').trigger('click');

			expect(wrapper.emitted('update:config')).toEqual([
				[{ config: { maxIterations: 25, responsesApiEnabled: true } }],
			]);
		});

		it('removes responsesApiEnabled when the switch turns off', async () => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: {
					config: makeConfig({
						model: 'azure-openai/gpt-6-luna',
						config: { maxIterations: 25, responsesApiEnabled: true },
					}),
					projectId: 'project-1',
				},
				global: { stubs: globalStubs },
			});

			await wrapper.find('[data-testid="agent-responses-api-toggle"]').trigger('click');

			expect(wrapper.emitted('update:config')).toEqual([[{ config: { maxIterations: 25 } }]]);
		});

		it.each(['openai/gpt-4.1', 'azure-openai/anthropic/my-claude'])(
			'clears responsesApiEnabled when the model changes to %s',
			async (model) => {
				const wrapper = mount(AgentAdvancedPanel, {
					props: {
						config: makeConfig({
							model: 'azure-openai/gpt-6-luna',
							config: { maxIterations: 25, responsesApiEnabled: true },
						}),
						projectId: 'project-1',
					},
					global: { stubs: globalStubs },
				});

				await wrapper.setProps({
					config: makeConfig({
						model,
						config: { maxIterations: 25, responsesApiEnabled: true },
					}),
				});
				await nextTick();

				expect(wrapper.emitted('update:config')).toEqual([[{ config: { maxIterations: 25 } }]]);
			},
		);

		it('keeps responsesApiEnabled when the model stays a Foundry OpenAI deployment', async () => {
			const wrapper = mount(AgentAdvancedPanel, {
				props: {
					config: makeConfig({
						model: 'azure-openai/gpt-6-luna',
						config: { maxIterations: 25, responsesApiEnabled: true },
					}),
					projectId: 'project-1',
				},
				global: { stubs: globalStubs },
			});

			await wrapper.setProps({
				config: makeConfig({
					model: 'azure-openai/gpt-4o',
					config: { maxIterations: 25, responsesApiEnabled: true },
				}),
			});
			await nextTick();

			expect(wrapper.emitted('update:config')).toBeUndefined();
		});
	});
});
