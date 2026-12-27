import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import userEvent from '@testing-library/user-event';
import { defineComponent, h, nextTick, ref } from 'vue';
import { createThreadComponentRenderer } from './createThreadComponentRenderer';
import type { InstanceAiCredentialRequest } from '@n8n/api-types';
import type { ICredentialType } from 'n8n-workflow';
import InstanceAiCredentialSetup from '../components/InstanceAiCredentialSetup.vue';
import { useInstanceAiStore } from '../instanceAi.store';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import * as credentialsApi from '@/features/credentials/credentials.api';
import { useUIStore } from '@/app/stores/ui.store';
import { INSTANCE_AI_BROWSER_USE_SETUP_MODAL_KEY } from '../constants';
import { ASSISTANT_RUNTIME } from '../assistantRuntime';

// Toggleable state for the "Set up automatically" switch and easy-setup detection.
const experiment = vi.hoisted(() => ({ enabled: false }));
const easySetup = vi.hoisted(() => ({ available: false }));
const mockTelemetryTrack = vi.hoisted(() => vi.fn());
const mockBrowserModalOpened = vi.hoisted(() => vi.fn());

vi.mock('../constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('../constants')>()),
	get INSTANCE_AI_BROWSER_CREDENTIAL_SETUP_ENABLED() {
		return experiment.enabled;
	},
}));

vi.mock('@/features/credentials/quickConnect/composables/useQuickConnect', () => ({
	useQuickConnect: () => ({
		getQuickConnectOptionByCredentialTypes: () =>
			easySetup.available ? { packageName: 'x' } : undefined,
	}),
}));

vi.mock('@/features/credentials/composables/useCredentialOAuth', () => ({
	useCredentialOAuth: () => ({
		canOAuthCredentialQuickConnect: () => false,
		isOAuthCredentialType: (type: string) => type.endsWith('OAuth2Api'),
	}),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTelemetryTrack }),
}));

vi.mock('../instanceAiBrowserUse.telemetry', () => ({
	useInstanceAiBrowserUseTelemetry: () => ({ trackModalOpened: mockBrowserModalOpened }),
}));

// Lightweight N8nActionDropdown: renders the activator slot plus one button per
// item so tests can select a choice without the real dropdown's teleport.
vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	return {
		...actual,
		N8nActionDropdown: defineComponent({
			name: 'N8nActionDropdown',
			props: { items: { type: Array, default: () => [] } },
			emits: ['select'],
			setup(props, { emit, slots }) {
				return () =>
					h('div', { 'data-test-id': 'setup-choice-dropdown' }, [
						slots.activator?.(),
						...(props.items as Array<{ id: string; label: string }>).map((item) =>
							h(
								'button',
								{
									'data-test-id': `setup-choice-${item.id}`,
									onClick: () => emit('select', item.id),
								},
								item.label,
							),
						),
					]);
			},
		}),
	};
});

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({
		baseText: (key: string, opts?: { interpolate?: Record<string, unknown> }) =>
			opts?.interpolate ? `${key}: ${JSON.stringify(opts.interpolate)}` : key,
	}),
}));

vi.mock('@/features/credentials/components/CredentialIcon.vue', () => ({
	default: {
		template: '<span data-test-id="credential-icon" />',
		props: ['credentialTypeName', 'size'],
	},
}));

vi.mock('@/features/credentials/components/NodeCredentials.vue', () => ({
	default: {
		props: [
			'node',
			'overrideCredType',
			'projectId',
			'standalone',
			'hideIssues',
			'credentials',
			'forAgent',
		],
		emits: ['credentialSelected'],
		setup(props: { overrideCredType: string }, { emit }: { emit: Function }) {
			const onClick = () => {
				emit('credentialSelected', {
					properties: {
						credentials: { [props.overrideCredType]: { id: 'cred-123', name: 'Test Cred' } },
					},
				});
			};
			return { onClick };
		},
		template:
			'<div data-test-id="credential-picker" :data-cred-count="credentials ? credentials.length : 0" :data-for-agent="forAgent ? \'true\' : \'false\'" @click="onClick" />',
	},
}));

const instanceAiHandoffMock = vi.hoisted(() => ({
	startThread: vi.fn(),
}));

vi.mock('../composables/useInstanceAiAvailability', async () => {
	const { computed } = await import('vue');
	return {
		useInstanceAiAvailable: () => computed(() => true),
		useInstanceAiReady: () => computed(() => true),
	};
});

vi.mock('../composables/useInstanceAiHandoff', async (importOriginal) => {
	const original = await importOriginal<typeof import('../composables/useInstanceAiHandoff')>();
	return {
		...original,
		useInstanceAiHandoff: () => ({ startThread: instanceAiHandoffMock.startThread }),
	};
});

const renderCard = createThreadComponentRenderer(InstanceAiCredentialSetup);

/** The card emits its answer. These tests check the emitted body and resolution. */
const decide = vi.fn();

function renderComponent(options: Parameters<typeof renderCard>[0] = {}) {
	return renderCard({
		...options,
		props: { threadId: 'thread-1', onDecide: decide, ...options.props },
	});
}

beforeEach(() => {
	decide.mockReset();
});

// getUsableCredentialByType is a computed returning a function — vi.spyOn's accessor
// overloads can't type a getter whose value is a function, so override it directly.
function stubUsableCredentials(
	store: ReturnType<typeof useCredentialsStore>,
	getCredentials: (type: string) => ICredentialsResponse[],
) {
	Object.defineProperty(store, 'getUsableCredentialByType', {
		configurable: true,
		get: () => getCredentials,
	});
}

function stubCredentialTypes(
	store: ReturnType<typeof useCredentialsStore>,
	getType: (name: string) => ICredentialType | undefined,
) {
	Object.defineProperty(store, 'getCredentialTypeByName', {
		configurable: true,
		get: () => getType,
	});
}

/** Creates requests with no existing credentials (shows setup button) */
function makeCredentialRequests(count: number): InstanceAiCredentialRequest[] {
	return Array.from({ length: count }, (_, i) => ({
		credentialType: `type${i + 1}`,
		reason: `Reason for type ${i + 1}`,
		existingCredentials: [],
	}));
}

/** Creates requests with exactly one existing credential (auto-selected on init) */
function makeCredentialRequestsWithSingleExisting(count: number): InstanceAiCredentialRequest[] {
	return Array.from({ length: count }, (_, i) => ({
		credentialType: `type${i + 1}`,
		reason: `Reason for type ${i + 1}`,
		existingCredentials: [{ id: `existing-${i + 1}`, name: `Existing Cred ${i + 1}` }],
	}));
}

/** Creates requests with existing credentials (shows dropdown picker) */
function makeCredentialRequestsWithExisting(count: number): InstanceAiCredentialRequest[] {
	return Array.from({ length: count }, (_, i) => ({
		credentialType: `type${i + 1}`,
		reason: `Reason for type ${i + 1}`,
		existingCredentials: [
			{ id: `existing-${i + 1}`, name: `Existing Cred ${i + 1}` },
			{ id: `existing-${i + 1}-b`, name: `Existing Cred ${i + 1} B` },
		],
	}));
}

describe('InstanceAiCredentialSetup', () => {
	let store: ReturnType<typeof useInstanceAiStore>;

	beforeEach(() => {
		const pinia = createTestingPinia({ stubActions: false });
		setActivePinia(pinia);
		store = useInstanceAiStore();
		store.getOrCreateRuntime('thread-1');

		const credentialsStore = useCredentialsStore();
		vi.spyOn(credentialsStore, 'fetchAllCredentials').mockResolvedValue([]);
		vi.spyOn(credentialsStore, 'fetchUsableCredentials').mockResolvedValue([]);
		vi.spyOn(credentialsStore, 'fetchCredentialTypes').mockResolvedValue(undefined);
		stubCredentialTypes(credentialsStore, (name) => ({ name, displayName: name, properties: [] }));
		// The card renders the NodeCredentials picker when the store has a usable
		// credential of the type; default to one so the picker-based tests render it.
		stubUsableCredentials(credentialsStore, () => [
			{ id: 'existing-1', name: 'Existing Cred' } as ICredentialsResponse,
		]);
	});

	describe('credential list', () => {
		it('shows all credential types via wizard navigation', async () => {
			const requests = makeCredentialRequests(3);
			const { getByText, getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			expect(getByText('Reason for type 1')).toBeTruthy();
			expect(getByText('instanceAi.credential.stepCounter: {"current":1,"total":3}')).toBeTruthy();

			await userEvent.click(getByTestId('instance-ai-credential-next'));
			expect(getByText('Reason for type 2')).toBeTruthy();
			expect(getByText('instanceAi.credential.stepCounter: {"current":2,"total":3}')).toBeTruthy();

			await userEvent.click(getByTestId('instance-ai-credential-next'));
			expect(getByText('Reason for type 3')).toBeTruthy();
			expect(getByText('instanceAi.credential.stepCounter: {"current":3,"total":3}')).toBeTruthy();
		});

		it('uses the localized labels for the step arrows and the step counter', () => {
			const requests = makeCredentialRequests(3);
			const { getByRole, getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			expect(getByRole('button', { name: 'instanceAi.credential.prevStep' })).toBeTruthy();
			expect(getByRole('button', { name: 'instanceAi.credential.nextStep' })).toBeTruthy();
			expect(getByText('instanceAi.credential.stepCounter: {"current":1,"total":3}')).toBeTruthy();
		});

		it('renders a credential picker when existing credentials exist', async () => {
			const requests = makeCredentialRequestsWithExisting(3);
			const { getAllByTestId, getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			expect(getAllByTestId('credential-picker')).toHaveLength(1);

			await userEvent.click(getByTestId('instance-ai-credential-next'));
			expect(getAllByTestId('credential-picker')).toHaveLength(1);

			await userEvent.click(getByTestId('instance-ai-credential-next'));
			expect(getAllByTestId('credential-picker')).toHaveLength(1);
		});

		it('preloads only project-scoped credentials when a projectId is provided', async () => {
			const credentialsStore = useCredentialsStore();
			const requests = makeCredentialRequestsWithExisting(1);
			renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					projectId: 'project-team-1',
				},
			});
			await nextTick();

			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'project-team-1',
				forAssistant: true,
			});
			expect(credentialsStore.fetchAllCredentials).not.toHaveBeenCalled();
		});

		it('offers only credentials that Agents can use when the request is for an Agent', async () => {
			const credentialsStore = useCredentialsStore();
			const requests = makeCredentialRequests(1).map((request) => ({
				...request,
				target: 'agent' as const,
			}));
			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					projectId: 'project-team-1',
				},
			});
			await nextTick();

			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'project-team-1',
				forAssistant: true,
				forAgent: true,
			});
			expect(getByTestId('credential-picker').getAttribute('data-for-agent')).toBe('true');
		});

		it('offers only fixed credentials when it creates a credential for an Agent', async () => {
			const credentialsStore = useCredentialsStore();
			stubUsableCredentials(credentialsStore, () => []);
			const requests = makeCredentialRequests(1).map((request) => ({
				...request,
				existingCredentials: [],
				target: 'agent' as const,
			}));
			const { getByTestId } = renderComponent({
				props: { credentialRequests: requests, message: 'Set up credentials' },
			});

			await userEvent.click(getByTestId('instance-ai-credential-setup-button'));

			const options = vi.mocked(useUIStore().openNewCredential).mock.calls[0][7];
			expect(options).toMatchObject({ fixedCredentialsOnly: true });
		});

		it('renders the setup button (modal path) for a plain type with no usable credentials', () => {
			const credentialsStore = useCredentialsStore();
			stubUsableCredentials(credentialsStore, () => []);

			const requests = makeCredentialRequests(1);
			const { getByTestId, queryByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			expect(getByTestId('instance-ai-credential-setup-button')).toBeTruthy();
			expect(queryByTestId('credential-picker')).toBeNull();
		});

		it('opens the credential modal pre-filled with the recipe for a Templated Custom Auth request', async () => {
			const credentialsStore = useCredentialsStore();
			stubUsableCredentials(credentialsStore, () => []);

			const setupHint = {
				template: { headers: { Authorization: 'Key {{api_key}}' } },
				placeholders: [{ name: 'api_key', title: 'fal.ai API key' }],
				suggestedName: 'fal.ai API Key',
			};
			const requests: InstanceAiCredentialRequest[] = [
				{
					credentialType: 'httpTemplatedCustomAuth',
					reason: 'For calling the fal.ai API',
					existingCredentials: [],
					setupHint,
				},
			];
			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			await userEvent.click(getByTestId('instance-ai-credential-setup-button'));

			expect(useUIStore().openNewCredential).toHaveBeenCalledWith(
				'httpTemplatedCustomAuth',
				false,
				false,
				undefined,
				undefined,
				undefined,
				undefined,
				{
					closeOnSave: true,
					credentialSetupHint: setupHint,
					instanceAiCredentialHelp: expect.any(Function),
				},
			);
		});

		it('hands the modal a help handler that opens a new thread named after the recipe service', async () => {
			instanceAiHandoffMock.startThread.mockClear();
			stubUsableCredentials(useCredentialsStore(), () => []);

			const requests: InstanceAiCredentialRequest[] = [
				{
					credentialType: 'httpTemplatedCustomAuth',
					reason: 'For calling the fal.ai API',
					existingCredentials: [],
					setupHint: {
						template: { headers: { Authorization: 'Key {{api_key}}' } },
						placeholders: [{ name: 'api_key', title: 'fal.ai API key' }],
						suggestedName: 'fal.ai API Key',
					},
				},
			];
			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					projectId: 'project-1',
				},
			});

			await userEvent.click(getByTestId('instance-ai-credential-setup-button'));

			const options = vi.mocked(useUIStore().openNewCredential).mock.calls[0][7];
			// The modal reports the generic type name; the recipe's service name replaces it.
			const shouldCloseModal = await options?.instanceAiCredentialHelp?.({
				credentialType: 'httpTemplatedCustomAuth',
				displayName: 'Simplified Custom Auth',
			});

			// New tab → the credential modal stays open.
			expect(shouldCloseModal).toBe(false);
			expect(instanceAiHandoffMock.startThread).toHaveBeenCalledWith(
				'project-1',
				expect.stringContaining('fal.ai API Key'),
				{ kind: 'prefill', prefillType: 'handoff_credential_setup' },
				{ source: 'credential_edit', origin: 'internal' },
				undefined,
				undefined,
				expect.objectContaining({
					newTab: true,
					context: expect.objectContaining({
						source: 'credential-modal',
						credential: expect.objectContaining({ displayName: 'fal.ai API Key' }),
					}),
				}),
			);
		});

		it('renders a single credential with picker when existing credentials', () => {
			const requests = makeCredentialRequestsWithExisting(1);
			const { getAllByTestId, getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			expect(getByText('Reason for type 1')).toBeTruthy();
			expect(getAllByTestId('credential-picker')).toHaveLength(1);
		});

		// AGENT-799: the reusable-credentials dropdown must render from the
		// backend-supplied existingCredentials list even when the shared
		// usable-credentials slice is empty (e.g. a competing scoped fetch on the
		// canvas cleared it, or no projectId was available to scope the fetch).
		it('renders the picker from payload existingCredentials when the usable slice is empty', () => {
			const credentialsStore = useCredentialsStore();
			// Slice empty — the pre-fix bug: the card would render the setup button
			// instead of the picker.
			stubUsableCredentials(credentialsStore, () => []);

			const requests: InstanceAiCredentialRequest[] = [
				{
					credentialType: 'linearApi',
					reason: 'For the Linear tool',
					existingCredentials: [
						{ id: 'lin-1', name: 'Linear Team' },
						{ id: 'lin-2', name: 'Personal Linear' },
					],
				},
			];

			const { getByTestId, queryByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			const picker = getByTestId('credential-picker');
			expect(picker).toBeTruthy();
			// The setup button must not render alongside the picker.
			expect(queryByTestId('instance-ai-credential-setup-button')).toBeNull();
			// The backend-supplied list is forwarded to the picker verbatim.
			expect(picker.getAttribute('data-cred-count')).toBe('2');
		});
	});

	describe('credential selection', () => {
		it('shows check icon when credential is selected', async () => {
			// Use multi-step to prevent auto-continue on first selection
			const requests = makeCredentialRequestsWithExisting(2);
			const { getByTestId, container } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// No check icon before selection
			expect(container.querySelector('[data-icon="check"]')).toBeNull();

			// Select on step 1 — auto-advance moves to step 2
			await userEvent.click(getByTestId('credential-picker'));

			// Navigate back to step 1 to verify check icon
			await userEvent.click(getByTestId('instance-ai-credential-prev'));
			expect(getByTestId('instance-ai-credential-step-check')).toBeTruthy();
		});

		it('enables continue button when at least one credential is selected', async () => {
			// Use multi-step to prevent auto-continue
			const requests = makeCredentialRequestsWithExisting(2);
			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			expect(getByTestId('instance-ai-credential-continue-button')).toBeDisabled();

			await userEvent.click(getByTestId('credential-picker'));

			expect(getByTestId('instance-ai-credential-continue-button')).not.toBeDisabled();
		});

		it('disables continue button when not all credentials are selected', () => {
			const requests = makeCredentialRequestsWithExisting(2);
			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			const continueBtn = getByTestId('instance-ai-credential-continue-button');
			expect(continueBtn).toBeDisabled();
		});
	});

	describe('submit actions', () => {
		it('calls confirmAction with credential map on continue', async () => {
			const requests = makeCredentialRequestsWithExisting(2);
			const confirmSpy = decide;

			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// Select first credential
			await userEvent.click(getByTestId('credential-picker'));

			// Navigate to second step and select
			await userEvent.click(getByTestId('instance-ai-credential-next'));
			await userEvent.click(getByTestId('credential-picker'));

			// Auto-continue fires since all are selected
			expect(confirmSpy).toHaveBeenCalledWith(expect.anything(), 'approved');
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: {
					type1: 'cred-123',
					type2: 'cred-123',
				},
			});
		});

		it('calls confirmAction with false on defer', async () => {
			const requests = makeCredentialRequests(1);
			const confirmSpy = decide;

			const { getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// Click "Later"
			await userEvent.click(getByText('instanceAi.credential.deny'));

			expect(confirmSpy).toHaveBeenCalledWith(expect.anything(), 'deferred');
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'approval',
				approved: false,
			});
		});

		it('auto-continues when single credential is selected', async () => {
			const requests = makeCredentialRequestsWithExisting(1);
			const confirmSpy = decide;

			const { getByTestId, getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// Select credential — auto-continue should fire
			await userEvent.click(getByTestId('credential-picker'));

			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { type1: 'cred-123' },
			});
			expect(getByText('instanceAi.credential.allSelected')).toBeTruthy();
		});

		it.each([
			['the current runtime', undefined, 'instance-ai'],
			['an Assistant agent thread', 'agents', 'agents'],
		] as const)(
			'reports the runtime of %s with the input',
			async (_name, providedRuntime, expectedRuntime) => {
				mockTelemetryTrack.mockReset();
				const { getByTestId } = renderComponent({
					props: {
						credentialRequests: makeCredentialRequestsWithExisting(1),
						message: 'Set up credentials',
					},
					...(providedRuntime
						? { global: { provide: { [ASSISTANT_RUNTIME as symbol]: providedRuntime } } }
						: {}),
				});

				await userEvent.click(getByTestId('credential-picker'));

				expect(mockTelemetryTrack).toHaveBeenCalledWith(
					'User finished providing input',
					expect.objectContaining({ type: 'credential-setup', runtime: expectedRuntime }),
				);
			},
		);

		// INS-361: when the user asked for a new credential, the sole existing one
		// must not be preselected — let alone auto-submitted before they see the card.
		it('does not preselect or auto-submit when the request prefers a new credential', async () => {
			const [request] = makeCredentialRequestsWithSingleExisting(1);
			const confirmSpy = decide;

			renderComponent({
				props: {
					credentialRequests: [{ ...request, preferNew: true }],
					message: 'Set up credentials',
				},
			});

			await nextTick();
			expect(confirmSpy).not.toHaveBeenCalled();
		});

		it('auto-submits a single pre-selected existing credential without user input', async () => {
			const requests = makeCredentialRequestsWithSingleExisting(1);
			const confirmSpy = decide;

			const { getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// The single existing credential is auto-selected on init and
			// submitted without any user interaction.
			await vi.waitFor(() => {
				expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
					kind: 'credentialSelection',
					credentials: { type1: 'existing-1' },
				});
			});
			expect(confirmSpy).toHaveBeenCalledWith(expect.anything(), 'approved');
			expect(getByText('instanceAi.credential.allSelected')).toBeTruthy();
		});

		it('waits for Continue when a sole existing credential requires user selection', async () => {
			const requests = makeCredentialRequestsWithSingleExisting(1);
			const confirmSpy = decide;

			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					requireUserSelection: true,
				},
			});

			await nextTick();
			await nextTick();
			expect(confirmSpy).not.toHaveBeenCalled();

			await userEvent.click(getByTestId('instance-ai-credential-continue-button'));
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { type1: 'existing-1' },
			});
		});

		it('waits for Continue after creating a credential when user selection is required', async () => {
			const credentialsStore = useCredentialsStore();
			const requests = makeCredentialRequestsWithSingleExisting(1);
			const confirmSpy = decide;
			vi.spyOn(credentialsApi, 'createNewCredential').mockResolvedValue({
				id: 'created-1',
				name: 'Created Cred',
				type: 'type1',
			} as ICredentialsResponse);

			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					requireUserSelection: true,
				},
			});

			await credentialsStore.createNewCredential({
				id: '',
				name: 'Created Cred',
				type: 'type1',
				data: {},
			});
			await nextTick();
			await nextTick();
			expect(confirmSpy).not.toHaveBeenCalled();

			await userEvent.click(getByTestId('instance-ai-credential-continue-button'));
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { type1: 'created-1' },
			});
		});

		describe('OAuth credential', () => {
			const oauthRequests: InstanceAiCredentialRequest[] = [
				{ credentialType: 'linearMcpOAuth2Api', reason: 'Linear MCP', existingCredentials: [] },
			];
			const created = {
				id: 'oauth-1',
				name: 'Linear MCP account',
				type: 'linearMcpOAuth2Api',
				updatedAt: '2026-09-30T10:00:00.000Z',
			} as ICredentialsResponse;
			const payload = { id: '', name: created.name, type: created.type };
			const signedIn = { ...created, data: { oauthTokenData: { access_token: 'token' } } };

			beforeEach(() => {
				vi.spyOn(credentialsApi, 'createNewCredential').mockResolvedValue(created);
			});

			function renderOAuthCard(credentialRequests = oauthRequests) {
				return renderComponent({
					props: { credentialRequests, message: 'Set up credentials' },
				});
			}

			function expectSubmitted(confirmSpy: typeof decide) {
				return vi.waitFor(() =>
					expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
						kind: 'credentialSelection',
						credentials: { linearMcpOAuth2Api: 'oauth-1' },
					}),
				);
			}

			it('submits a new credential only after the sign-in completes', async () => {
				const credentialsStore = useCredentialsStore();
				const getDataSpy = vi
					.spyOn(credentialsStore, 'getCredentialData')
					.mockResolvedValue({ ...created, data: {} } as never);
				const confirmSpy = decide;
				const { getByTestId } = renderOAuthCard();

				// The credential modal saves the credential before the sign-in popup completes.
				await credentialsStore.createNewCredential({ ...payload, data: {} });
				await vi.waitFor(() => expect(getDataSpy).toHaveBeenCalled());
				await nextTick();
				expect(confirmSpy).not.toHaveBeenCalled();
				expect(getByTestId('instance-ai-credential-continue-button')).toBeDisabled();

				// The popup saves the token. Then the modal refreshes the store.
				getDataSpy.mockResolvedValue(signedIn as never);
				credentialsStore.upsertCredential({ ...created, updatedAt: '2026-09-30T10:01:00.000Z' });

				await expectSubmitted(confirmSpy);
			});

			it('does not submit an existing credential that is not connected', async () => {
				const credentialsStore = useCredentialsStore();
				credentialsStore.upsertCredential(created);
				const getDataSpy = vi
					.spyOn(credentialsStore, 'getCredentialData')
					.mockResolvedValue({ ...created, data: {} } as never);
				const confirmSpy = decide;
				const { getByTestId } = renderOAuthCard([
					{ ...oauthRequests[0], existingCredentials: [{ id: created.id, name: created.name }] },
				]);

				await vi.waitFor(() => expect(getDataSpy).toHaveBeenCalledWith({ id: 'oauth-1' }));
				await nextTick();
				expect(confirmSpy).not.toHaveBeenCalled();
				expect(getByTestId('instance-ai-credential-continue-button')).toBeDisabled();
			});

			it('submits an existing credential that is connected', async () => {
				const credentialsStore = useCredentialsStore();
				credentialsStore.upsertCredential(created);
				vi.spyOn(credentialsStore, 'getCredentialData').mockResolvedValue(signedIn as never);
				const confirmSpy = decide;
				renderOAuthCard([
					{ ...oauthRequests[0], existingCredentials: [{ id: created.id, name: created.name }] },
				]);

				await expectSubmitted(confirmSpy);
			});

			it('keeps Continue disabled while a selected credential waits for its sign-in', async () => {
				const credentialsStore = useCredentialsStore();
				credentialsStore.upsertCredential(created);
				const getDataSpy = vi
					.spyOn(credentialsStore, 'getCredentialData')
					.mockResolvedValue({ ...created, data: {} } as never);
				const confirmSpy = decide;
				const { getByTestId } = renderOAuthCard([
					{
						credentialType: 'slackApi',
						reason: 'Slack',
						existingCredentials: [{ id: 'api-1', name: 'Slack' }],
					},
					{ ...oauthRequests[0], existingCredentials: [{ id: created.id, name: created.name }] },
				]);

				await vi.waitFor(() => expect(getDataSpy).toHaveBeenCalledWith({ id: 'oauth-1' }));
				await nextTick();
				expect(confirmSpy).not.toHaveBeenCalled();
				expect(getByTestId('instance-ai-credential-continue-button')).toBeDisabled();

				getDataSpy.mockResolvedValue(signedIn as never);
				credentialsStore.upsertCredential({ ...created, updatedAt: '2026-09-30T10:01:00.000Z' });

				await vi.waitFor(() =>
					expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
						kind: 'credentialSelection',
						credentials: { slackApi: 'api-1', linearMcpOAuth2Api: 'oauth-1' },
					}),
				);
			});

			it('submits a credential right away when its grant type needs no sign-in', async () => {
				const credentialsStore = useCredentialsStore();
				vi.spyOn(credentialsStore, 'getCredentialData').mockResolvedValue({
					...created,
					data: { grantType: 'clientCredentials' },
				} as never);
				const confirmSpy = decide;
				renderOAuthCard();

				await credentialsStore.createNewCredential({ ...payload, data: {} });

				await expectSubmitted(confirmSpy);
			});

			it('ignores a credential that a connection flow creates before authorization', async () => {
				const credentialsStore = useCredentialsStore();
				const confirmSpy = decide;
				const { queryByTestId } = renderOAuthCard();

				await credentialsStore.createNewCredential({ ...payload, data: {} }, undefined, undefined, {
					skipStoreUpdate: true,
					pendingAuthorization: true,
				});
				await nextTick();
				await nextTick();

				expect(confirmSpy).not.toHaveBeenCalled();
				expect(queryByTestId('instance-ai-credential-step-check')).not.toBeInTheDocument();
			});
		});

		it('auto-continues only after credential types load', async () => {
			const typesLoaded = ref(false);
			stubCredentialTypes(useCredentialsStore(), (name) =>
				typesLoaded.value ? { name, displayName: name, properties: [] } : undefined,
			);
			const confirmSpy = decide;

			renderComponent({
				props: {
					credentialRequests: makeCredentialRequestsWithSingleExisting(1),
					message: 'Set up credentials',
				},
			});
			await nextTick();
			await nextTick();
			expect(confirmSpy).not.toHaveBeenCalled();

			typesLoaded.value = true;

			await vi.waitFor(() =>
				expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
					kind: 'credentialSelection',
					credentials: { type1: 'existing-1' },
				}),
			);
		});

		it('keeps a sole generic auth credential preselected but does not auto-submit', async () => {
			const requests: InstanceAiCredentialRequest[] = [
				{
					credentialType: 'httpBearerAuth',
					reason: 'Authenticate the MCP server',
					existingCredentials: [{ id: 'existing-bearer', name: 'Bearer Auth account' }],
				},
			];
			const confirmSpy = decide;

			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// Give the immediate watcher a tick — it must not resolve the card.
			await nextTick();
			await nextTick();
			expect(confirmSpy).not.toHaveBeenCalled();

			// User confirms the preselected credential explicitly.
			await userEvent.click(getByTestId('instance-ai-credential-continue-button'));
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { httpBearerAuth: 'existing-bearer' },
			});
		});

		it('does not auto-submit a generic auth credential picked after the initial render', async () => {
			const requests: InstanceAiCredentialRequest[] = [
				{
					credentialType: 'httpBearerAuth',
					reason: 'Authenticate the MCP server',
					existingCredentials: [
						{ id: 'existing-bearer', name: 'Bearer Auth account' },
						{ id: 'existing-bearer-b', name: 'Other Bearer account' },
					],
				},
			];
			const confirmSpy = decide;

			const { getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// Two candidates, so nothing is preselected — picking one must not submit.
			await userEvent.click(getByTestId('credential-picker'));
			expect(confirmSpy).not.toHaveBeenCalled();

			await userEvent.click(getByTestId('instance-ai-credential-continue-button'));
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { httpBearerAuth: 'cred-123' },
			});
		});

		it('does not submit a preselected generic auth credential when the other step is skipped', async () => {
			const requests: InstanceAiCredentialRequest[] = [
				{
					credentialType: 'slackApi',
					reason: 'Post the message',
					existingCredentials: [],
				},
				{
					credentialType: 'httpBearerAuth',
					reason: 'Authenticate the MCP server',
					existingCredentials: [{ id: 'existing-bearer', name: 'Bearer Auth account' }],
				},
			];
			const confirmSpy = decide;

			const { getByText, getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			// Skipping the only open step leaves the bearer credential selected — it
			// must still wait for Continue rather than being submitted here.
			await userEvent.click(getByText('instanceAi.credential.deny'));
			expect(confirmSpy).not.toHaveBeenCalled();

			await userEvent.click(getByTestId('instance-ai-credential-continue-button'));
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { httpBearerAuth: 'existing-bearer' },
			});
		});

		it('waits for Continue when the remaining step is skipped and user selection is required', async () => {
			const requests: InstanceAiCredentialRequest[] = [
				{
					credentialType: 'slackApi',
					reason: 'Post the message',
					existingCredentials: [{ id: 'existing-slack', name: 'Slack account' }],
				},
				{
					credentialType: 'notionApi',
					reason: 'Create the page',
					existingCredentials: [],
				},
			];
			const confirmSpy = decide;

			const { getByText, getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					requireUserSelection: true,
				},
			});

			await vi.waitFor(() =>
				expect(
					getByText('instanceAi.credential.stepCounter: {"current":2,"total":2}'),
				).toBeTruthy(),
			);
			await userEvent.click(getByText('instanceAi.credential.deny'));
			expect(confirmSpy).not.toHaveBeenCalled();

			await userEvent.click(getByTestId('instance-ai-credential-continue-button'));
			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { slackApi: 'existing-slack' },
			});
		});

		it('shows deferred state after skip', async () => {
			const requests = makeCredentialRequests(1);

			const { getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			await userEvent.click(getByText('instanceAi.credential.deny'));

			expect(getByText('instanceAi.credential.finalize.deferred')).toBeTruthy();
		});

		it('shows the form again when the parent could not send the deferral', async () => {
			const requests = makeCredentialRequests(1);
			const props = { credentialRequests: requests, message: 'Set up credentials' };

			const { getByText, queryByText, rerender } = renderComponent({ props });

			await userEvent.click(getByText('instanceAi.credential.deny'));
			expect(decide).toHaveBeenCalledWith({ kind: 'approval', approved: false }, 'deferred');
			expect(queryByText('instanceAi.credential.deny')).toBeNull();

			await rerender({ threadId: 'thread-1', onDecide: decide, ...props, failedAttempts: 1 });

			expect(getByText('instanceAi.credential.deny')).toBeTruthy();
		});

		it('submits the selected credential and marks the skipped one when skipping the first of two', async () => {
			const requests = makeCredentialRequestsWithExisting(2);
			const confirmSpy = decide;

			const { getByText, getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			await userEvent.click(getByText('instanceAi.credential.deny'));
			expect(getByText('instanceAi.credential.stepCounter: {"current":2,"total":2}')).toBeTruthy();

			await userEvent.click(getByTestId('credential-picker'));

			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialSelection',
				credentials: { type2: 'cred-123' },
			});
			expect(confirmSpy).toHaveBeenCalledWith(expect.anything(), 'approved');
			expect(getByText('instanceAi.credential.someSkipped')).toBeTruthy();
		});

		it('auto-advances after a selection that follows a skipped step', async () => {
			const requests = makeCredentialRequestsWithExisting(3);

			const { getByText, getByTestId } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			await userEvent.click(getByText('instanceAi.credential.deny'));
			expect(getByText('instanceAi.credential.stepCounter: {"current":2,"total":3}')).toBeTruthy();

			await userEvent.click(getByTestId('credential-picker'));
			expect(getByText('instanceAi.credential.stepCounter: {"current":3,"total":3}')).toBeTruthy();
		});

		it('defers the whole card once every credential slot has been skipped', async () => {
			const requests = makeCredentialRequests(2);
			const confirmSpy = decide;

			const { getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
				},
			});

			await userEvent.click(getByText('instanceAi.credential.deny'));
			await userEvent.click(getByText('instanceAi.credential.deny'));

			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'approval',
				approved: false,
			});
			expect(confirmSpy).toHaveBeenCalledWith(expect.anything(), 'deferred');
		});
	});

	describe('browser-use setup choice', () => {
		let settingsStore: ReturnType<typeof useInstanceAiSettingsStore>;

		beforeEach(() => {
			experiment.enabled = false;
			easySetup.available = false;
			mockTelemetryTrack.mockClear();
			mockBrowserModalOpened.mockClear();

			settingsStore = useInstanceAiSettingsStore();
			// @ts-expect-error Getters are writable in testing pinia
			settingsStore.isBrowserUseAvailable = true;
			vi.spyOn(settingsStore, 'fetchBrowserStatus').mockResolvedValue(undefined);
			settingsStore.browserConnected = false;
			settingsStore.browserStatusLoaded = true;

			// The choice only shows with no usable credentials in the store —
			// override the suite-level default of one.
			stubUsableCredentials(useCredentialsStore(), () => []);
		});

		function renderCard(requests: InstanceAiCredentialRequest[]) {
			return renderComponent({
				props: { credentialRequests: requests, message: 'Set up credentials' },
			});
		}

		it('shows the automatic/manual choice under the variant when no easier path exists', () => {
			experiment.enabled = true;
			const { getByTestId } = renderCard(makeCredentialRequests(1));

			expect(getByTestId('setup-choice-ai')).toBeTruthy();
			expect(getByTestId('setup-choice-manual')).toBeTruthy();
			expect(mockTelemetryTrack).toHaveBeenCalledWith(
				'Instance AI Browser Use credential setup choice shown',
				expect.objectContaining({
					credential_type: 'type1',
					browser_connection_state: 'disconnected',
				}),
			);
		});

		it('hides the choice when Browser Use is unavailable', () => {
			experiment.enabled = true;
			// @ts-expect-error Getters are writable in testing pinia
			settingsStore.isBrowserUseAvailable = false;

			const { queryByTestId, getByTestId } = renderCard(makeCredentialRequests(1));

			expect(queryByTestId('setup-choice-ai')).toBeNull();
			expect(getByTestId('instance-ai-credential-setup-button')).toBeTruthy();
		});

		it('reports the connected state on the shown event', () => {
			experiment.enabled = true;
			settingsStore.browserConnected = true;

			renderCard(makeCredentialRequests(1));

			expect(mockTelemetryTrack).toHaveBeenCalledWith(
				'Instance AI Browser Use credential setup choice shown',
				expect.objectContaining({ browser_connection_state: 'connected' }),
			);
		});

		it('holds the shown event back until the browser status has loaded', async () => {
			experiment.enabled = true;
			settingsStore.browserStatusLoaded = false;

			renderCard(makeCredentialRequests(1));

			expect(mockTelemetryTrack).not.toHaveBeenCalledWith(
				'Instance AI Browser Use credential setup choice shown',
				expect.anything(),
			);

			settingsStore.browserConnected = true;
			settingsStore.browserStatusLoaded = true;
			await nextTick();

			expect(mockTelemetryTrack).toHaveBeenCalledWith(
				'Instance AI Browser Use credential setup choice shown',
				expect.objectContaining({ browser_connection_state: 'connected' }),
			);
		});

		it('does not show the choice when the experiment is off', () => {
			const { queryByTestId } = renderCard(makeCredentialRequests(1));

			expect(queryByTestId('setup-choice-ai')).toBeNull();
			expect(mockTelemetryTrack).not.toHaveBeenCalledWith(
				'Instance AI Browser Use credential setup choice shown',
				expect.anything(),
			);
		});

		it('does not show the choice when easy setup is available', () => {
			experiment.enabled = true;
			easySetup.available = true;
			const { queryByTestId } = renderCard(makeCredentialRequests(1));

			expect(queryByTestId('setup-choice-ai')).toBeNull();
		});

		it('does not show the choice when credentials already exist', () => {
			experiment.enabled = true;
			stubUsableCredentials(useCredentialsStore(), () => [
				{ id: 'existing-1', name: 'Existing Cred' } as ICredentialsResponse,
			]);
			const { queryByTestId } = renderCard(makeCredentialRequestsWithExisting(1));

			expect(queryByTestId('setup-choice-ai')).toBeNull();
		});

		it('tracks and opens the credential modal on manual choice', async () => {
			experiment.enabled = true;

			const { getByTestId } = renderCard(makeCredentialRequests(1));

			await userEvent.click(getByTestId('setup-choice-manual'));

			expect(useUIStore().openNewCredential).toHaveBeenCalledWith(
				'type1',
				false,
				false,
				undefined,
				undefined,
				undefined,
				undefined,
				{ closeOnSave: true, instanceAiCredentialHelp: expect.any(Function) },
			);
			expect(mockTelemetryTrack).toHaveBeenCalledWith(
				'Instance AI Browser Use User clicked credential setup option',
				expect.objectContaining({ credential_type: 'type1', choice: 'manual' }),
			);
		});

		it('submits auto setup immediately when the browser is connected', async () => {
			experiment.enabled = true;
			settingsStore.browserConnected = true;
			const confirmSpy = decide;

			const { getByTestId } = renderCard(makeCredentialRequests(1));
			await userEvent.click(getByTestId('setup-choice-ai'));

			expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
				kind: 'credentialAutoSetup',
				credentialType: 'type1',
				attemptId: expect.any(String),
			});
			expect(confirmSpy).toHaveBeenCalledWith(expect.anything(), 'approved');
			const confirmedAttemptId = (
				confirmSpy.mock.calls[0][0] as { kind: string; attemptId: string }
			).attemptId;
			expect(mockTelemetryTrack).toHaveBeenCalledWith(
				'Instance AI Browser Use User clicked credential setup option',
				expect.objectContaining({
					credential_type: 'type1',
					choice: 'ai',
					credential_setup_attempt_id: confirmedAttemptId,
					browser_connection_state: 'connected',
				}),
			);
		});

		it('opens the connect modal and continues once the browser connects', async () => {
			experiment.enabled = true;
			settingsStore.browserConnected = false;
			const uiStore = useUIStore();
			const openModalSpy = vi.spyOn(uiStore, 'openModal').mockImplementation(() => {});
			const closeModalSpy = vi.spyOn(uiStore, 'closeModal').mockImplementation(() => {});
			const confirmSpy = decide;

			const { getByTestId } = renderCard(makeCredentialRequests(1));
			await userEvent.click(getByTestId('setup-choice-ai'));

			expect(openModalSpy).toHaveBeenCalledWith(INSTANCE_AI_BROWSER_USE_SETUP_MODAL_KEY);
			expect(mockBrowserModalOpened).toHaveBeenCalledWith('credential_setup');
			expect(confirmSpy).not.toHaveBeenCalled();
			expect(mockTelemetryTrack).toHaveBeenCalledWith(
				'Instance AI Browser Use User clicked credential setup option',
				expect.objectContaining({ choice: 'ai', browser_connection_state: 'disconnected' }),
			);

			// Simulate the browser connecting (push updates the store).
			settingsStore.browserConnected = true;

			await vi.waitFor(() => {
				expect(confirmSpy.mock.calls.map(([body]) => body)).toContainEqual({
					kind: 'credentialAutoSetup',
					credentialType: 'type1',
					attemptId: expect.any(String),
				});
			});
			expect(closeModalSpy).toHaveBeenCalledWith(INSTANCE_AI_BROWSER_USE_SETUP_MODAL_KEY);
		});

		it('does not submit auto setup once the connect modal is dismissed without connecting', async () => {
			experiment.enabled = true;
			settingsStore.browserConnected = false;
			const uiStore = useUIStore();
			const confirmSpy = decide;

			const { getByTestId } = renderCard(makeCredentialRequests(1));
			await userEvent.click(getByTestId('setup-choice-ai'));

			uiStore.closeModal(INSTANCE_AI_BROWSER_USE_SETUP_MODAL_KEY);
			await nextTick();

			settingsStore.browserConnected = true;
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(confirmSpy).not.toHaveBeenCalled();
		});

		it('tracks skip when deferring while the choice is shown', async () => {
			experiment.enabled = true;

			const { getByText } = renderCard(makeCredentialRequests(1));
			await userEvent.click(getByText('instanceAi.credential.deny'));

			expect(mockTelemetryTrack).toHaveBeenCalledWith(
				'Instance AI Browser Use User clicked credential setup option',
				expect.objectContaining({ credential_type: 'type1', choice: 'skip' }),
			);
		});
	});

	describe('finalize mode', () => {
		it('shows finalize button labels', () => {
			const requests = makeCredentialRequests(1);
			const { getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					credentialFlow: { stage: 'finalize' as const },
				},
			});

			expect(getByText('instanceAi.credential.finalize.later')).toBeTruthy();
		});

		it('shows finalize applied state after submit', async () => {
			const requests = makeCredentialRequestsWithExisting(1);

			const { getByTestId, getByText } = renderComponent({
				props: {
					credentialRequests: requests,
					message: 'Set up credentials',
					credentialFlow: { stage: 'finalize' as const },
				},
			});

			// Select credential — auto-continue fires
			await userEvent.click(getByTestId('credential-picker'));

			expect(getByText('instanceAi.credential.finalize.applied')).toBeTruthy();
		});
	});
});
