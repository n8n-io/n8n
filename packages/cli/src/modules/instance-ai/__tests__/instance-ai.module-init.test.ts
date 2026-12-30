import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { WorkflowMutationHooksProxy } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { AgentsConfig, GlobalConfig, InstanceAiConfig } from '@n8n/config';
import { ModuleMetadata } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';

import { InstanceCredentialBroker } from '@/credentials/instance-credential-broker';
import { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import { TextDraftAdapter } from '@/modules/mcp-servers/text-draft.adapter';
import { SandboxSettingsService } from '@/services/sandbox-settings.service';

import { InboxSourceRegistry } from '../../inbox/inbox-source.registry';
import { SelfHealingAgentProvider } from '../self-healing/self-healing-agent.provider';
import { SelfHealingConfigurationService } from '../self-healing/self-healing-configuration.service';
import { SelfHealingResultService } from '../self-healing/self-healing-result.service';

import { AssistantTextDraftProvider } from '../assistant-text-draft.provider';
import { AssistantAgentProvider } from '../assistant-agent/assistant-agent.provider';
import { AssistantCloudBrowserTelemetryService } from '../assistant-agent/assistant-cloud-browser-telemetry.service';
import { AssistantThreadCreditsService } from '../assistant-agent/assistant-thread-credits.service';
import { AssistantTurnTracer } from '../assistant-agent/assistant-turn-trace';
import { EvalAssistantTurnOverrides } from '../eval/eval-assistant-turn-overrides';
import { LlmMockSimulationBackend } from '../eval/llm-mock-simulation-backend';
import { InterruptedRunSweeper } from '../event-bus/interrupted-run-sweeper';
import { InstanceAiCreditService } from '../instance-ai-credit.service';
import { InstanceAiEventRelay } from '../instance-ai-event-relay.service';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';
import { InstanceAiSetupTelemetryService } from '../instance-ai-setup-telemetry.service';
import { InstanceAiModule } from '../instance-ai.module';
import { InstanceAiService } from '../instance-ai.service';
import { SelfHealingInvestigationService } from '../self-healing/self-healing-investigation.service';
import { AssistantTurnOverrides } from '../turn-setup/assistant-turn-overrides';

const {
	loadSuggestionEventRelay,
	createSuggestionEventRelay,
	loadResultController,
	loadConfigurationController,
	loadEvalController,
	loadAssistantAgentController,
	loadAssistantAgentEvalController,
} = vi.hoisted(() => ({
	loadSuggestionEventRelay: vi.fn(),
	createSuggestionEventRelay: vi.fn(),
	loadResultController: vi.fn(),
	loadConfigurationController: vi.fn(),
	loadEvalController: vi.fn(),
	loadAssistantAgentController: vi.fn(),
	loadAssistantAgentEvalController: vi.fn(),
}));

vi.mock('@/credentials/instance-credential-broker', () => ({
	InstanceCredentialBroker: vi.fn(),
}));
vi.mock('@/services/sandbox-settings.service', () => ({
	SandboxSettingsService: vi.fn(),
}));
vi.mock('../instance-ai-settings.service', () => ({
	InstanceAiSettingsService: vi.fn(),
	INSTANCE_AI_MODEL_CREDENTIAL_POLICY: {},
	INSTANCE_AI_SEARCH_CREDENTIAL_POLICY: {},
}));
vi.mock('../instance-ai-setup-telemetry.service', () => ({
	InstanceAiSetupTelemetryService: vi.fn(),
}));
vi.mock('../assistant-agent/assistant-cloud-browser-telemetry.service', () => ({
	AssistantCloudBrowserTelemetryService: vi.fn(),
}));
vi.mock('../instance-ai-event-relay.service', () => ({
	InstanceAiEventRelay: vi.fn(),
}));
vi.mock('../event-bus/interrupted-run-sweeper', () => ({
	InterruptedRunSweeper: vi.fn(),
}));
vi.mock('../self-healing/self-healing-agent.provider', () => ({
	SelfHealingAgentProvider: vi.fn(),
}));
vi.mock('../self-healing/self-healing-configuration.service', () => ({
	SelfHealingConfigurationService: vi.fn(),
}));
vi.mock('../self-healing/self-healing-result.service', () => ({
	SelfHealingResultService: vi.fn(),
}));
vi.mock('../instance-ai.service', () => ({ InstanceAiService: vi.fn() }));
// The real backend imports the eval mocks, which are slow to load.
vi.mock('../eval/llm-mock-simulation-backend', () => ({ LlmMockSimulationBackend: vi.fn() }));
vi.mock('../assistant-agent/assistant-agent.provider', () => ({ AssistantAgentProvider: vi.fn() }));
vi.mock('../assistant-agent/assistant-thread-credits.service', () => ({
	AssistantThreadCreditsService: vi.fn(),
}));
vi.mock('../instance-ai-credit.service', () => ({ InstanceAiCreditService: vi.fn() }));
vi.mock('@/modules/agents/system-agents/system-agent-registration.service', () => ({
	SystemAgentRegistrationService: vi.fn(),
}));
vi.mock('../self-healing/self-healing-investigation.service', () => ({
	SelfHealingInvestigationService: vi.fn(),
}));
vi.mock('../instance-ai.controller', () => ({}));
vi.mock('../assistant.controller', () => ({}));
vi.mock('../mcp/instance-ai-mcp-connection.controller', () => ({}));
vi.mock('../unpublished-workflows-reminder/unpublished-workflows-reminder.controller', () => ({}));
vi.mock('../self-healing/self-healing-configurations.controller', () => {
	loadConfigurationController();
	return {};
});
vi.mock('../assistant-agent/assistant-agent.controller', () => {
	loadAssistantAgentController();
	return {};
});
vi.mock('../eval/assistant-agent-eval.controller', () => {
	loadAssistantAgentEvalController();
	return {};
});
vi.mock('../eval/eval.controller', () => {
	loadEvalController();
	return {};
});
vi.mock('../self-healing/self-healing-results.controller', () => {
	loadResultController();
	return {};
});
vi.mock('../workflow-suggestions/workflow-suggestion-event-relay.service', () => {
	loadSuggestionEventRelay();
	@Service()
	class WorkflowSuggestionEventRelay {
		constructor() {
			createSuggestionEventRelay(this);
		}
	}
	return { WorkflowSuggestionEventRelay };
});

describe('InstanceAiModule.init', () => {
	function setup() {
		const config = mockInstance(InstanceAiConfig, {
			workflowSuggestionsEnabled: false,
			evalInstance: false,
			assistantAgentEnabled: false,
		});
		const instanceSettings = mockInstance(InstanceSettings, { instanceType: 'main' });
		const sources = mockInstance(InboxSourceRegistry);
		const mutationHooks = mockInstance(WorkflowMutationHooksProxy);
		const configurations = mockInstance(SelfHealingConfigurationService);
		const results = mockInstance(SelfHealingResultService);
		mockInstance(InstanceCredentialBroker);
		mockInstance(SandboxSettingsService);
		const settings = mockInstance(InstanceAiSettingsService);
		mockInstance(InstanceAiSetupTelemetryService);
		mockInstance(AssistantCloudBrowserTelemetryService);
		mockInstance(InstanceAiEventRelay);
		mockInstance(LlmMockSimulationBackend);
		const runtime = mockInstance(InstanceAiService);
		const tracer = mockInstance(AssistantTurnTracer);
		const credits = mockInstance(InstanceAiCreditService);
		const threadCredits = mockInstance(AssistantThreadCreditsService);
		const sweeper = mockInstance(InterruptedRunSweeper);
		sweeper.sweep.mockResolvedValue();
		const investigations = mockInstance(SelfHealingInvestigationService);
		investigations.reconcile.mockResolvedValue();
		const logger = mockInstance(Logger);
		logger.scoped.mockReturnValue(logger);
		vi.stubEnv('E2E_TESTS', 'false');
		return {
			config,
			mutationHooks,
			configurations,
			results,
			sources,
			sweeper,
			investigations,
			logger,
			instanceSettings,
			settings,
			runtime,
			tracer,
			credits,
			threadCredits,
		};
	}

	// The controller module is evaluated once in this file, so this test must run before
	// any other test that registers the Assistant agent.
	it('loads the Assistant agent routes only when the Assistant agent registers', async () => {
		const { config, investigations } = setup();
		mockInstance(SystemAgentRegistrationService).register.mockResolvedValue();
		mockInstance(AssistantAgentProvider);
		const modules = mockInstance(ModuleRegistry);
		let eligibleModules = ['instance-ai', 'agents'];
		Object.defineProperty(modules, 'eligibleModules', { get: () => eligibleModules });

		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());
		expect(loadAssistantAgentController).not.toHaveBeenCalled();

		config.assistantAgentEnabled = true;
		eligibleModules = ['instance-ai'];
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(2));
		expect(loadAssistantAgentController).not.toHaveBeenCalled();

		eligibleModules = ['instance-ai', 'agents'];
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(3));
		expect(loadAssistantAgentController).toHaveBeenCalledOnce();
	});

	it('refreshes the sandbox state of the modules that started earlier', async () => {
		const { settings } = setup();
		const modules = mockInstance(ModuleRegistry);
		Object.defineProperty(modules, 'eligibleModules', { get: () => ['instance-ai'] });
		modules.isActive.mockImplementation((name) => name === 'agents');

		await new InstanceAiModule().init();

		expect(modules.refreshModuleSettings).toHaveBeenCalledExactlyOnceWith('agents');
		expect(settings.loadFromDb).toHaveBeenCalledBefore(modules.refreshModuleSettings);
	});

	it('writes the text drafts of MCP servers only when the mcp-servers module will start', async () => {
		setup();
		const drafts = mockInstance(TextDraftAdapter);
		const provider = mockInstance(AssistantTextDraftProvider);
		const modules = mockInstance(ModuleRegistry);
		let eligibleModules = ['instance-ai'];
		Object.defineProperty(modules, 'eligibleModules', { get: () => eligibleModules });

		await new InstanceAiModule().init();
		expect(drafts.registerProvider).not.toHaveBeenCalled();

		eligibleModules = ['instance-ai', 'mcp-servers'];
		await new InstanceAiModule().init();
		expect(drafts.registerProvider).toHaveBeenCalledExactlyOnceWith(provider);
	});

	it('loads suggestion listeners only when workflow suggestions are enabled', async () => {
		const { config, sources, investigations, mutationHooks, configurations, results } = setup();

		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());

		expect(loadSuggestionEventRelay).not.toHaveBeenCalled();
		expect(createSuggestionEventRelay).not.toHaveBeenCalled();
		expect(loadResultController).not.toHaveBeenCalled();
		expect(loadConfigurationController).not.toHaveBeenCalled();
		expect(sources.register).not.toHaveBeenCalled();
		expect(mutationHooks.registerProvider).toHaveBeenCalledWith(configurations);

		config.workflowSuggestionsEnabled = true;
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(2));

		expect(loadSuggestionEventRelay).toHaveBeenCalledOnce();
		expect(createSuggestionEventRelay).toHaveBeenCalledOnce();
		expect(mutationHooks.registerProvider).toHaveBeenCalledWith(
			createSuggestionEventRelay.mock.calls[0][0],
		);
		expect(loadResultController).toHaveBeenCalledOnce();
		expect(loadConfigurationController).toHaveBeenCalledOnce();
		expect(sources.register).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'self_healing_result' }),
		);
		results.isInboxAvailable.mockResolvedValue(false);
		await expect(sources.register.mock.calls[0][0].isEnabled()).resolves.toBe(false);
		expect(results.isInboxAvailable).toHaveBeenCalledOnce();
	});

	it.each([true, false])(
		'registers self-healing without Assistant chat only when Agents loads (%s)',
		async (loaded) => {
			const { config, investigations } = setup();
			config.workflowSuggestionsEnabled = true;
			const modules = mockInstance(ModuleRegistry);
			Object.defineProperty(modules, 'eligibleModules', { get: () => ['instance-ai', 'agents'] });
			const metadata = mockInstance(ModuleMetadata);
			if (loaded) metadata.get.mockReturnValue({ class: InstanceAiModule });
			const systemAgents = mockInstance(SystemAgentRegistrationService);
			const provider = mockInstance(SelfHealingAgentProvider);

			await new InstanceAiModule().init();

			if (loaded) expect(systemAgents.register).toHaveBeenCalledExactlyOnceWith(provider);
			else expect(systemAgents.register).not.toHaveBeenCalled();
			await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());
		},
	);

	it.each(['worker', 'webhook'] as const)(
		'keeps the Assistant runtime off %s processes',
		async (instanceType) => {
			const {
				config,
				instanceSettings,
				settings,
				runtime,
				investigations,
				sources,
				mutationHooks,
			} = setup();
			config.workflowSuggestionsEnabled = true;
			Object.assign(instanceSettings, { instanceType });
			const module = new InstanceAiModule();

			await module.init();

			expect(await module.settings()).toEqual({});
			expect(await module.systemTasks()).toEqual([]);

			await module.shutdown();

			expect(settings.loadFromDb).not.toHaveBeenCalled();
			expect(runtime.shutdown).not.toHaveBeenCalled();
			expect(investigations.reconcile).not.toHaveBeenCalled();
			expect(sources.register).not.toHaveBeenCalled();
			expect(mutationHooks.registerProvider).not.toHaveBeenCalled();
			expect(loadResultController).not.toHaveBeenCalled();
			expect(loadConfigurationController).not.toHaveBeenCalled();
		},
	);

	describe('shutdown with the Assistant agent', () => {
		async function initModule(assistantAgentEnabled: boolean) {
			const context = setup();
			context.config.assistantAgentEnabled = assistantAgentEnabled;
			mockInstance(SystemAgentRegistrationService).register.mockResolvedValue();
			mockInstance(AssistantAgentProvider);
			const modules = mockInstance(ModuleRegistry);
			Object.defineProperty(modules, 'eligibleModules', {
				get: () => ['instance-ai', 'agents'],
			});
			const module = new InstanceAiModule();
			await module.init();
			await vi.waitFor(() => expect(context.investigations.reconcile).toHaveBeenCalledOnce());
			return { ...context, module };
		}

		it('closes the open Assistant agent traces before the service flushes the traces', async () => {
			const { module, runtime, tracer } = await initModule(true);
			const order: string[] = [];
			tracer.finishOpenTraces.mockImplementation(async () => {
				order.push('traces');
			});
			runtime.shutdown.mockImplementation(async () => {
				order.push('service');
			});

			await module.shutdown();

			expect(order).toEqual(['traces', 'service']);
		});

		it('does not touch the Assistant agent traces when the Assistant agent is off', async () => {
			const { module, runtime, tracer } = await initModule(false);

			await module.shutdown();

			expect(tracer.finishOpenTraces).not.toHaveBeenCalled();
			expect(runtime.shutdown).toHaveBeenCalledOnce();
		});

		it('shuts down the current runtime when closing the traces fails', async () => {
			const { module, runtime, tracer, logger } = await initModule(true);
			tracer.finishOpenTraces.mockRejectedValue(new Error('Exporter gone'));

			await module.shutdown();

			expect(runtime.shutdown).toHaveBeenCalledOnce();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to close the Assistant agent traces at shutdown',
				expect.anything(),
			);
		});
	});

	it('registers the Assistant agent only when it is enabled and the agents module starts', async () => {
		const { config, investigations, credits, threadCredits } = setup();
		const systemAgents = mockInstance(SystemAgentRegistrationService);
		systemAgents.register.mockResolvedValue();
		const provider = mockInstance(AssistantAgentProvider);
		const modules = mockInstance(ModuleRegistry);
		let eligibleModules = ['instance-ai', 'agents'];
		Object.defineProperty(modules, 'eligibleModules', { get: () => eligibleModules });

		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());
		expect(systemAgents.register).not.toHaveBeenCalled();
		expect(credits.useAgentThreadCredits).not.toHaveBeenCalled();

		config.assistantAgentEnabled = true;
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(2));
		expect(systemAgents.register).toHaveBeenCalledWith(provider);
		// Assistant agent threads keep their credit total in the Agents memory.
		expect(credits.useAgentThreadCredits).toHaveBeenCalledWith(threadCredits);

		eligibleModules = ['instance-ai'];
		systemAgents.register.mockClear();
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(3));
		expect(systemAgents.register).not.toHaveBeenCalled();
	});

	it('tells the editor whether this main registered the Assistant agent', async () => {
		const { config, investigations, settings, runtime } = setup();
		mockInstance(SystemAgentRegistrationService).register.mockResolvedValue();
		mockInstance(AssistantAgentProvider);
		const modules = mockInstance(ModuleRegistry);
		Object.defineProperty(modules, 'eligibleModules', { get: () => ['instance-ai', 'agents'] });
		mockInstance(GlobalConfig, {
			deployment: { type: 'default' },
			instanceAi: { runDebugEnabled: false, workflowSuggestionsEnabled: false },
		} as GlobalConfig);
		settings.isAgentEnabled.mockReturnValue(true);
		settings.getSandboxStatus.mockReturnValue({
			enabled: false,
			workflowBuilderAvailable: false,
			unavailableReason: null,
		} as never);
		settings.isSetupCompleted.mockResolvedValue(true);
		runtime.areMcpConnectionsAvailable.mockReturnValue(false);
		runtime.isProxyEnabled.mockReturnValue(false);

		const withoutAgent = new InstanceAiModule();
		await withoutAgent.init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());
		expect(await withoutAgent.settings()).toMatchObject({ assistantAgentEnabled: false });

		config.assistantAgentEnabled = true;
		const withAgent = new InstanceAiModule();
		await withAgent.init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(2));
		expect(await withAgent.settings()).toMatchObject({ assistantAgentEnabled: true });
	});

	it('registers the eval controller only on an eval instance', async () => {
		const { config, investigations } = setup();

		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());

		expect(loadEvalController).not.toHaveBeenCalled();

		config.evalInstance = true;
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(2));

		expect(loadEvalController).toHaveBeenCalledOnce();
	});

	it('registers the eval turn overrides only on an eval instance, also without the Assistant agent', async () => {
		const { config, investigations } = setup();
		Container.set(AssistantTurnOverrides, new AssistantTurnOverrides());

		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());

		expect(Container.get(AssistantTurnOverrides)).not.toBeInstanceOf(EvalAssistantTurnOverrides);

		config.evalInstance = true;
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(2));

		expect(Container.get(AssistantTurnOverrides)).toBeInstanceOf(EvalAssistantTurnOverrides);
	});

	it('registers the Assistant agent eval overrides and routes only on an eval instance', async () => {
		const { config, investigations } = setup();
		Container.set(AssistantTurnOverrides, new AssistantTurnOverrides());
		config.assistantAgentEnabled = true;
		const evalOverrides = mockInstance(EvalAssistantTurnOverrides);
		const overridesAtRegistration: unknown[] = [];
		mockInstance(SystemAgentRegistrationService).register.mockImplementation(async () => {
			overridesAtRegistration.push(Container.get(AssistantTurnOverrides));
		});
		mockInstance(AssistantAgentProvider);
		const modules = mockInstance(ModuleRegistry);
		Object.defineProperty(modules, 'eligibleModules', { get: () => ['instance-ai', 'agents'] });

		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());
		expect(overridesAtRegistration[0]).not.toBe(evalOverrides);
		expect(loadAssistantAgentEvalController).not.toHaveBeenCalled();

		config.evalInstance = true;
		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledTimes(2));
		// The provider resolves the overrides at registration, so they must be set before.
		expect(overridesAtRegistration[1]).toBe(evalOverrides);
		expect(loadAssistantAgentEvalController).toHaveBeenCalledOnce();
	});

	it('reconciles investigations independently of the Assistant sweep', async () => {
		const { sweeper, investigations } = setup();
		const sweep = createDeferredPromise();
		sweeper.sweep.mockReturnValue(sweep.promise);

		await new InstanceAiModule().init();
		await vi.waitFor(() => expect(sweeper.sweep).toHaveBeenCalledOnce());

		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());
		sweep.resolve();
	});

	it('reports a startup reconciliation failure', async () => {
		const { investigations, logger } = setup();
		const error = new Error('Investigation query failed.');
		investigations.reconcile.mockRejectedValue(error);

		await new InstanceAiModule().init();

		await vi.waitFor(() =>
			expect(logger.error).toHaveBeenCalledWith('Startup investigation reconciliation failed', {
				error,
			}),
		);
	});

	it('reports a rejected sweep and still reconciles investigations', async () => {
		const { sweeper, investigations, logger } = setup();
		const error = new Error('Interrupted-run sweep failed.');
		sweeper.sweep.mockRejectedValue(error);

		await new InstanceAiModule().init();

		await vi.waitFor(() =>
			expect(logger.error).toHaveBeenCalledWith('Startup run reconciliation failed', {
				error,
			}),
		);
		await vi.waitFor(() => expect(investigations.reconcile).toHaveBeenCalledOnce());
	});

	it('registers the LLM mock simulation backend only when the agents module starts', async () => {
		setup();
		const { SimulationBackendRegistry } = await import(
			'@/modules/agents/simulation/simulation-backend-registry.js'
		);
		const registry = mockInstance(SimulationBackendRegistry);
		const backend = mockInstance(LlmMockSimulationBackend);
		const modules = mockInstance(ModuleRegistry);
		let eligibleModules = ['instance-ai', 'agents'];
		Object.defineProperty(modules, 'eligibleModules', { get: () => eligibleModules });

		await new InstanceAiModule().init();
		expect(registry.register).toHaveBeenCalledWith(backend);

		eligibleModules = ['instance-ai'];
		registry.register.mockClear();
		await new InstanceAiModule().init();
		expect(registry.register).not.toHaveBeenCalled();
	});

	it('registers the LLM mock also when the operator selects the AI Gym', async () => {
		setup();
		const { SimulationBackendRegistry } = await import(
			'@/modules/agents/simulation/simulation-backend-registry.js'
		);
		const registry = mockInstance(SimulationBackendRegistry);
		const backend = mockInstance(LlmMockSimulationBackend);
		const modules = mockInstance(ModuleRegistry);
		Object.defineProperty(modules, 'eligibleModules', { get: () => ['instance-ai', 'agents'] });
		mockInstance(AgentsConfig, { simulationBackend: 'gym' });

		await new InstanceAiModule().init();

		// A test chat that started on the LLM mock keeps it.
		expect(registry.register).toHaveBeenCalledWith(backend);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});
});
