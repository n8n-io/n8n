import type { Mock } from 'vitest';
import type { z as zType } from 'zod/v3';

// Manual mocks — must be declared before any imports that touch the mocked modules.
vi.mock('@n8n/instance-ai', async () => {
	const { z } = await vi.importActual<{ z: typeof zType }>('zod/v3');
	return {
		McpClientManager: class {
			disconnect = vi.fn();
		},
		createDomainAccessTracker: vi.fn(),
		createSandbox: vi.fn(),
		createWorkspace: vi.fn(),
		createLazyRuntimeWorkspace: vi.fn(),
		setupSandboxWorkspace: vi.fn(),
		workflowBuildOutcomeSchema: z.object({}),
		handleBuildOutcome: vi.fn(),
		handleVerificationVerdict: vi.fn(),
		createInstanceAgent: vi.fn(),
		setTracePromptVersion: vi.fn(),
		setTraceModelId: vi.fn(),
		modelConfigId: (config: unknown) =>
			typeof config === 'string' && config.length > 0 ? config : undefined,
	};
});

import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { InstanceAiService } from '../instance-ai.service';

/**
 * `trackConfirmationRequest` emits the 'Builder asked for input' telemetry event.
 * It classifies the input `type` and counts the relevant `num_steps`.
 */
describe('InstanceAiService — "Builder asked for input" telemetry', () => {
	type Internals = {
		telemetry: { track: Mock };
		trackConfirmationRequest: (
			userId: string,
			threadId: string,
			confirmationEvent: { payload: Record<string, unknown> },
			approvalMode?: 'auto' | 'manual',
		) => void;
	};

	function makeService(): Internals {
		// Bypass the constructor — we only exercise telemetry.
		const service = Object.create(InstanceAiService.prototype) as unknown as Internals;
		service.telemetry = { track: vi.fn() };
		return service;
	}

	it('passes input types through unchanged and counts their steps', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: { inputType: 'questions', questions: [{}, {}] },
		});

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
			expect.objectContaining({ type: 'questions', num_steps: 2, runtime: 'instance-ai' }),
		);
	});

	it('normalizes the app blueprint telemetry type', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: { inputType: 'app-blueprint' },
		});

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
			expect.objectContaining({ type: 'app_blueprint' }),
		);
	});

	it('derives setup type from setupRequests when no inputType is present', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: { setupRequests: [{}, {}, {}] },
		});

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
			expect.objectContaining({ type: 'setup', num_steps: 3, contains_templated_cred: false }),
		);
	});

	it('flags credential setups that include a Templated Custom Auth request', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: {
				credentialRequests: [
					{ credentialType: 'httpHeaderAuth' },
					{ credentialType: 'httpTemplatedCustomAuth', setupHint: { template: {} } },
				],
			},
		});

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
			expect.objectContaining({
				type: 'credential-setup',
				num_steps: 2,
				contains_templated_cred: true,
			}),
		);
	});

	it('does not flag credential setups with only plain credential requests', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: { credentialRequests: [{ credentialType: 'httpHeaderAuth' }] },
		});

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
			expect.objectContaining({ type: 'credential-setup', contains_templated_cred: false }),
		);
	});

	it("emits 'Builder specced templated cred' with the recipe fields, once per recipe", () => {
		const service = makeService();
		const setupHint = {
			template: { headers: { Authorization: 'Key {{api_key}}' } },
			placeholders: [{ name: 'api_key', title: 'fal.ai API key', type: 'password' }],
			testUrl: 'https://api.fal.ai/v1/models/usage',
			docsUrl: 'https://fal.ai/dashboard/keys',
			serviceHost: 'fal.run',
		};

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: {
				credentialRequests: [
					{ credentialType: 'httpHeaderAuth' },
					{ credentialType: 'httpTemplatedCustomAuth', setupHint },
				],
			},
		});

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_SPECCED_TEMPLATED_CRED,
			{
				thread_id: 'thread-a',
				// a fresh nanoid, shared with the paired 'Builder asked for input' event
				input_thread_id: expect.any(String),
				template: setupHint.template,
				placeholders: setupHint.placeholders,
				test_url: setupHint.testUrl,
				docs_url: setupHint.docsUrl,
				service_host: setupHint.serviceHost,
				accepted_status_codes: undefined,
			},
		);
		const speccedCalls = service.telemetry.track.mock.calls.filter(
			([event]) => event === TELEMETRY_EVENT.INSTANCE_AI.BUILDER_SPECCED_TEMPLATED_CRED,
		);
		expect(speccedCalls).toHaveLength(1);
		// The emitted payload must satisfy the registry schema — the transport
		// only logs a warning on mismatch in production.
		expect(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_SPECCED_TEMPLATED_CRED.getValidationError(
				speccedCalls[0][1],
			),
		).toBeNull();
	});

	it('does not emit the specced event for requests without a parseable recipe', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: {
				credentialRequests: [
					{ credentialType: 'httpHeaderAuth' },
					// malformed: placeholders must have at least one entry
					{ credentialType: 'httpTemplatedCustomAuth', setupHint: { template: {} } },
				],
			},
		});

		expect(service.telemetry.track).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_SPECCED_TEMPLATED_CRED,
			expect.anything(),
		);
	});

	it('derives mcp-connect type and server count from an mcpConnectRequest', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', {
			payload: {
				mcpConnectRequest: {
					servers: [
						{
							serverSlug: 'brave',
							title: 'Brave',
							usesCredentials: [
								{ credentialType: 'braveMcpOAuth2Api', name: 'OAuth2', value: 'oAuth2' },
							],
						},
						{
							serverSlug: 'linear',
							title: 'Linear',
							usesCredentials: [
								{ credentialType: 'linearMcpOAuth2Api', name: 'OAuth2', value: 'oAuth2' },
							],
						},
					],
				},
			},
		});

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
			expect.objectContaining({ type: 'mcp-connect', num_steps: 2 }),
		);
	});

	it('falls back to approval when the payload carries no recognised request', () => {
		const service = makeService();

		service.trackConfirmationRequest('user-1', 'thread-a', { payload: {} });

		expect(service.telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT,
			expect.objectContaining({ type: 'approval', num_steps: 1 }),
		);
		// No mode was passed, so the card reports none.
		expect(service.telemetry.track.mock.calls[0][1]).not.toHaveProperty('approval_mode');
	});

	it('links an approval card to its tool call and records the approval mode of the run', () => {
		const service = makeService();

		service.trackConfirmationRequest(
			'user-1',
			'thread-a',
			{ payload: { toolCallId: 'call-1', toolName: 'publish-workflow', severity: 'warning' } },
			'auto',
		);

		const [event, properties] = service.telemetry.track.mock.calls[0];
		expect(event).toBe(TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT);
		expect(properties).toMatchObject({
			type: 'approval',
			tool_call_id: 'call-1',
			tool_name: 'publish-workflow',
			severity: 'warning',
			approval_mode: 'auto',
		});
		// The transport only logs a warning when a payload does not match the registry schema.
		expect(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_ASKED_FOR_INPUT.getValidationError(properties),
		).toBeNull();
	});
});
