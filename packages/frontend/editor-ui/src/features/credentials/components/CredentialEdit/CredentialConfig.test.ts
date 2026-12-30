import CredentialConfig from './CredentialConfig.vue';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type {
	ICredentialDataDecryptedObject,
	ICredentialType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { createTestingPinia } from '@pinia/testing';
import type { RenderOptions } from '@/__tests__/render';
import { createComponentRenderer } from '@/__tests__/render';
import { STORES } from '@n8n/stores';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { QuickConnectOption } from '@n8n/api-types';
import { vi } from 'vitest';
import { useCredentialsStore } from '../../credentials.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { mockedStore } from '@/__tests__/utils';
import { addCredentialTranslation } from '@n8n/i18n';
import type { INodeUi } from '@/Interface';
import { computed, toValue } from 'vue';
import { useGatewayCreditsPromotion } from '../../gatewayCreditsPromotion/useGatewayCreditsPromotion';

// Instantiates a store that derives the workflow id from the route. These tests run
// without a router, so resolve the id directly.
vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => ''),
		useRouteWorkflowId: () => computed(() => ''),
	};
});

vi.mock('../../gatewayCreditsPromotion/useGatewayCreditsPromotion', () => ({
	useGatewayCreditsPromotion: vi.fn(() => ({
		promotionText: computed<string | undefined>(() => undefined),
	})),
}));

vi.mock('@n8n/i18n', async () => {
	const actual = await vi.importActual('@n8n/i18n');
	return {
		...actual,
		addCredentialTranslation: vi.fn(),
	};
});

const mockCredentialType: ICredentialType = {
	name: 'testCredential',
	displayName: 'Test Credential',
	properties: [],
};

const defaultRenderOptions: RenderOptions<typeof CredentialConfig> = {
	pinia: createTestingPinia({
		initialState: {
			[STORES.SETTINGS]: {
				settings: {
					enterprise: {
						sharing: false,
						externalSecrets: false,
					},
				},
			},
		},
	}),
	props: {
		isManaged: true,
		mode: 'edit',
		credentialType: mockCredentialType,
		credentialProperties: [],
		credentialData: {} as ICredentialDataDecryptedObject,
		credentialPermissions: {
			share: false,
			move: false,
			create: false,
			read: false,
			update: false,
			delete: false,
			list: false,
		},
	},
};

const renderComponent = createComponentRenderer(CredentialConfig, defaultRenderOptions);

describe('CredentialConfig', () => {
	it('should display a warning when isManaged is true', async () => {
		renderComponent();
		expect(
			screen.queryByText('This is a managed credential and cannot be edited.'),
		).toBeInTheDocument();
	});

	it('should not display a warning when isManaged is false', async () => {
		renderComponent({ props: { isManaged: false } }, { merge: true });
		expect(
			screen.queryByText('This is a managed credential and cannot be edited.'),
		).not.toBeInTheDocument();
	});

	it('should show the Gateway credits nudge and emit its action', async () => {
		const { emitted } = renderComponent(
			{
				props: {
					isManaged: false,
					showAiGatewayErrorNudge: true,
				},
			},
			{ merge: true },
		);

		expect(screen.getByTestId('gateway-credits-credential-error-nudge')).toBeVisible();
		expect(screen.getByText('No API key needed')).toBeVisible();
		expect(screen.getByText(/Use your instance’s balance instead/)).toBeVisible();
		await userEvent.click(screen.getByTestId('gateway-credits-credential-error-nudge-action'));

		expect(emitted().useGatewayCredits).toHaveLength(1);
	});

	it('should promote free credits when they are available', () => {
		renderComponent(
			{
				props: {
					isManaged: false,
					showAiGatewayErrorNudge: true,
					aiGatewayCreditsAreFree: true,
				},
			},
			{ merge: true },
		);

		expect(screen.getByText(/Start with free credits/)).toBeVisible();
		expect(screen.getByRole('button', { name: 'Use free credits' })).toBeVisible();
	});

	it('should not show the Gateway credits nudge when it is not eligible', () => {
		renderComponent(
			{ props: { isManaged: false, showAiGatewayErrorNudge: false } },
			{ merge: true },
		);

		expect(screen.queryByTestId('gateway-credits-credential-error-nudge')).not.toBeInTheDocument();
	});

	describe('Gateway credits promotion', () => {
		const promotionOptions = () => vi.mocked(useGatewayCreditsPromotion).mock.lastCall?.[0];

		it('looks up the promotion by the node that opened the modal and shows it', () => {
			vi.mocked(useGatewayCreditsPromotion).mockReturnValueOnce({
				promotionText: computed<string | undefined>(() => 'Free until December 1, 2026.'),
			});
			// Without `merge`, so the context node does not leak into the shared default props.
			renderComponent({
				props: {
					...defaultRenderOptions.props,
					isManaged: false,
					contextNode: {
						id: 'node-1',
						name: 'Google Gemini',
						type: '@n8n/n8n-nodes-langchain.googleGemini',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				},
			});

			expect(toValue(promotionOptions()?.nodeType)).toBe('@n8n/n8n-nodes-langchain.googleGemini');
			expect(toValue(promotionOptions()?.credentialType)).toBe('testCredential');
			expect(screen.getByTestId('gateway-credits-promotion')).toHaveTextContent(
				'Free until December 1, 2026.',
			);
		});

		it('looks up the promotion without a node when no node opened the modal', () => {
			renderComponent({ props: { isManaged: false } }, { merge: true });

			expect(toValue(promotionOptions()?.nodeType)).toBeUndefined();
			expect(screen.queryByTestId('gateway-credits-promotion')).not.toBeInTheDocument();
		});
	});

	it('should not call addCredentialTranslation when getCredentialTranslation returns null', async () => {
		const testCredentialType = {
			name: 'testCredential',
			displayName: 'Test Credential',
		} as ICredentialType;

		const pinia = createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							sharing: false,
							externalSecrets: false,
						},
					},
				},
				[STORES.ROOT]: {
					defaultLocale: 'de', // Non-English locale to trigger translation loading
				},
			},
			stubActions: false,
		});

		// Mock the getCredentialTranslation method to return null
		const credentialsStore = useCredentialsStore();
		credentialsStore.getCredentialTranslation = vi.fn().mockResolvedValue(null);

		// Clear any previous calls to addCredentialTranslation
		vi.mocked(addCredentialTranslation).mockClear();

		renderComponent(
			{
				props: {
					credentialType: testCredentialType,
				},
				pinia,
			},
			{ merge: true },
		);

		// Wait for the component to mount and onBeforeMount to complete
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Verify that addCredentialTranslation was not called
		expect(addCredentialTranslation).not.toHaveBeenCalled();
	});

	it('should not call addCredentialTranslation when getCredentialTranslation returns undefined', async () => {
		const testCredentialType2 = {
			name: 'testCredential',
			displayName: 'Test Credential',
		} as ICredentialType;

		const pinia = createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							sharing: false,
							externalSecrets: false,
						},
					},
				},
				[STORES.ROOT]: {
					defaultLocale: 'de', // Non-English locale to trigger translation loading
				},
			},
			stubActions: false,
		});

		// Mock the getCredentialTranslation method to return undefined
		const credentialsStore = useCredentialsStore();
		credentialsStore.getCredentialTranslation = vi.fn().mockResolvedValue(undefined);

		// Clear any previous calls to addCredentialTranslation
		vi.mocked(addCredentialTranslation).mockClear();

		renderComponent(
			{
				props: {
					credentialType: testCredentialType2,
				},
				pinia,
			},
			{ merge: true },
		);

		// Wait for the component to mount and onBeforeMount to complete
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Verify that addCredentialTranslation was not called
		expect(addCredentialTranslation).not.toHaveBeenCalled();
	});

	describe('Dynamic Credentials Section', () => {
		// Seeds the credentials store with a stored credential so the component can
		// resolve its home project type (used for edit-mode cases).
		const createPiniaWithStoredCredential = (projectType: 'personal' | 'team') =>
			createTestingPinia({
				initialState: {
					[STORES.SETTINGS]: {
						settings: {
							enterprise: {
								sharing: false,
								externalSecrets: false,
							},
						},
					},
					[STORES.CREDENTIALS]: {
						state: {
							credentialTypes: {},
							credentials: {
								'cred-1': {
									id: 'cred-1',
									homeProject: { id: 'project-1', type: projectType },
								},
							},
						},
					},
				},
			});

		it('should not display dynamic credentials section when isPrivateCredentialsEnabled is false', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: false,
					isOAuthType: true,
					isNewCredential: true,
					credentialPermissions: {
						create: true,
						update: true,
						read: true,
						delete: true,
						share: true,
						list: true,
						move: true,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it('should not display dynamic credentials section when isOAuthType is false', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: false,
					isNewCredential: true,
					credentialPermissions: {
						create: true,
						update: true,
						read: true,
						delete: true,
						share: true,
						list: true,
						move: true,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it('should not display dynamic credentials section when user lacks create permission for new credential', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: true,
					credentialPermissions: {
						create: false,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it('should not display dynamic credentials section when user lacks update permission for existing credential', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					credentialPermissions: {
						create: false,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it.each(['new', 'edit'])(
			'hides credential type selection for fixed-only %s modals',
			async (mode) => {
				const { rerender } = renderComponent({
					pinia: createPiniaWithStoredCredential('team'),
					props: {
						isManaged: false,
						mode,
						credentialId: 'cred-1',
						credentialType: mockCredentialType,
						credentialProperties: [],
						credentialData: {},
						isPrivateCredentialsEnabled: true,
						isOAuthType: true,
						isNewCredential: mode === 'new',
						newCredentialProjectType: 'team',
						fixedCredentialsOnly: true,
						credentialPermissions: {
							create: true,
							createEndUser: true,
							update: true,
							read: true,
							delete: false,
							share: false,
							list: true,
							move: false,
						},
					},
				});

				expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();

				await rerender({ fixedCredentialsOnly: false });

				expect(screen.getByTestId('credential-type-selector')).toBeInTheDocument();
			},
		);

		it('should display dynamic credentials section when all conditions are met for new credential', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: true,
					isResolvable: false,
					newCredentialProjectType: 'team',
					credentialPermissions: {
						create: true,
						createEndUser: true,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.getByTestId('credential-type-selector')).toBeInTheDocument();
			expect(screen.getByTestId('credential-type-select')).toBeInTheDocument();
		});

		it('should display dynamic credentials section when all conditions are met for existing credential', async () => {
			renderComponent({
				pinia: createPiniaWithStoredCredential('team'),
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialId: 'cred-1',
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: false,
					credentialPermissions: {
						create: false,
						createEndUser: true,
						update: true,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.getByTestId('credential-type-selector')).toBeInTheDocument();
			expect(screen.getByTestId('credential-type-select')).toBeInTheDocument();
		});

		it('should keep the credential type selector enabled when the credential is already shared', async () => {
			renderComponent({
				pinia: createPiniaWithStoredCredential('team'),
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialId: 'cred-1',
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: false,
					credentialPermissions: {
						create: false,
						createEndUser: true,
						update: true,
						read: true,
						delete: false,
						share: true,
						list: true,
						move: false,
					},
				},
			});

			const input = screen.getByTestId('credential-type-select').querySelector('input');
			expect(input).not.toBeDisabled();
		});

		it('should hide the type selector when the user cannot manage end-user credentials', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: false,
					credentialPermissions: {
						create: false,
						createEndUser: false,
						update: true,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it('should hide the type selector on an end-user credential when the user cannot manage end-user credentials', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: true,
					credentialPermissions: {
						create: false,
						createEndUser: false,
						update: true,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it('should show the type selector disabled when the user can manage end-user credentials but cannot edit', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: true,
					credentialPermissions: {
						create: false,
						createEndUser: true,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.getByTestId('credential-type-selector')).toBeInTheDocument();
			const input = screen.getByTestId('credential-type-select').querySelector('input');
			expect(input).toBeDisabled();
		});

		it('should show the type selector for an end-user credential with the createEndUser permission', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: true,
					credentialPermissions: {
						create: false,
						createEndUser: true,
						update: true,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.getByTestId('credential-type-selector')).toBeInTheDocument();
		});

		it('should hide the type selector for a new credential in a personal project', async () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: true,
					isResolvable: false,
					newCredentialProjectType: 'personal',
					credentialPermissions: {
						create: true,
						createEndUser: true,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it('should hide the type selector for an existing fixed credential in a personal project', async () => {
			renderComponent({
				pinia: createPiniaWithStoredCredential('personal'),
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialId: 'cred-1',
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: false,
					credentialPermissions: {
						create: false,
						createEndUser: true,
						update: true,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByTestId('credential-type-selector')).not.toBeInTheDocument();
		});

		it('should show the type selector for an existing end-user credential in a personal project', async () => {
			renderComponent({
				pinia: createPiniaWithStoredCredential('personal'),
				props: {
					isManaged: false,
					mode: 'edit',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialId: 'cred-1',
					isPrivateCredentialsEnabled: true,
					isOAuthType: true,
					isNewCredential: false,
					isResolvable: true,
					credentialPermissions: {
						create: false,
						createEndUser: true,
						update: true,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.getByTestId('credential-type-selector')).toBeInTheDocument();
		});
	});

	describe('Connected state buttons on success banner', () => {
		const writePermissions = {
			create: true,
			update: true,
			read: true,
			delete: false,
			share: false,
			list: true,
			move: false,
			connect: true,
		};

		const oAuthConnectedProps = {
			isManaged: false,
			mode: 'edit' as const,
			credentialType: mockCredentialType,
			credentialProperties: [],
			credentialData: {} as ICredentialDataDecryptedObject,
			isOAuthType: true,
			isOAuthConnected: true,
			requiredPropertiesFilled: true,
			credentialPermissions: writePermissions,
		};

		it('renders Disconnect and Switch account for a connected end-user credential', () => {
			renderComponent({
				props: {
					...oAuthConnectedProps,
					isPrivateCredentialsEnabled: true,
					isResolvable: true,
					connectedByMe: true,
				},
			});

			expect(screen.getByTestId('oauth-disconnect-button')).toBeInTheDocument();
			expect(screen.getByTestId('oauth-switch-account-button')).toBeInTheDocument();
		});

		it('renders Disconnect and Switch account for a connected fixed credential', () => {
			renderComponent({
				props: {
					...oAuthConnectedProps,
					isPrivateCredentialsEnabled: true,
					isResolvable: false,
					connectedByMe: false,
				},
			});

			expect(screen.getByTestId('oauth-disconnect-button')).toBeInTheDocument();
			expect(screen.getByTestId('oauth-switch-account-button')).toBeInTheDocument();
		});

		it('hides the connected buttons when the user cannot connect', () => {
			renderComponent({
				props: {
					...oAuthConnectedProps,
					credentialPermissions: {
						create: false,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
						connect: false,
					},
					isPrivateCredentialsEnabled: true,
					isResolvable: true,
					connectedByMe: true,
				},
			});

			expect(screen.queryByTestId('oauth-disconnect-button')).not.toBeInTheDocument();
			expect(screen.queryByTestId('oauth-switch-account-button')).not.toBeInTheDocument();
		});

		it('emits disconnect when clicking Disconnect', async () => {
			const { emitted } = renderComponent({
				props: {
					...oAuthConnectedProps,
					isPrivateCredentialsEnabled: true,
					isResolvable: true,
					connectedByMe: true,
				},
			});

			await screen.getByTestId('oauth-disconnect-button').click();
			expect(emitted().disconnect).toBeTruthy();
		});

		it('emits oauth when clicking Switch account', async () => {
			const { emitted } = renderComponent({
				props: {
					...oAuthConnectedProps,
					isPrivateCredentialsEnabled: true,
					isResolvable: true,
					connectedByMe: true,
				},
			});

			await screen.getByTestId('oauth-switch-account-button').click();
			expect(emitted().oauth).toBeTruthy();
		});

		describe('connected account label', () => {
			it('names the provider account an end-user credential is connected as', () => {
				renderComponent({
					props: {
						...oAuthConnectedProps,
						isPrivateCredentialsEnabled: true,
						isResolvable: true,
						connectedByMe: true,
						connectedAccountIdentifier: 'jane@gmail.com',
					},
				});

				expect(screen.getByTestId('oauth-connect-success-banner')).toHaveTextContent(
					'Connected as jane@gmail.com',
				);
			});

			it('stays generic rather than naming the n8n account when the provider tells us none', () => {
				renderComponent({
					pinia: createTestingPinia({
						initialState: {
							[STORES.USERS]: {
								currentUserId: 'user-1',
								usersById: { 'user-1': { id: 'user-1', email: 'signed-in@n8n.io' } },
							},
						},
					}),
					props: {
						...oAuthConnectedProps,
						isPrivateCredentialsEnabled: true,
						isResolvable: true,
						connectedByMe: true,
					},
				});

				const banner = screen.getByTestId('oauth-connect-success-banner');
				expect(banner).toHaveTextContent('Account connected');
				expect(banner).not.toHaveTextContent('signed-in@n8n.io');
			});

			it('names the provider account a fixed credential is connected as', () => {
				renderComponent({
					props: {
						...oAuthConnectedProps,
						isResolvable: false,
						credentialData: { accountIdentifier: 'octocat' } as ICredentialDataDecryptedObject,
					},
				});

				expect(screen.getByTestId('oauth-connect-success-banner')).toHaveTextContent(
					'Connected as octocat',
				);
			});
		});

		it('shows stale-connection actions and emits their events on auth error', async () => {
			const { emitted } = renderComponent({
				props: {
					...oAuthConnectedProps,
					authError: 'Token expired',
				},
			});

			const switchAccount = screen.getByTestId('oauth-stale-switch-account-button');
			const disconnect = screen.getByTestId('oauth-stale-disconnect-button');
			expect(switchAccount).toBeInTheDocument();
			expect(disconnect).toBeInTheDocument();

			await switchAccount.click();
			expect(emitted().oauth).toBeTruthy();

			await disconnect.click();
			expect(emitted().disconnect).toBeTruthy();
		});
	});

	describe('Connect banner gating for private credentials', () => {
		const notConnectedProps = {
			isManaged: false,
			mode: 'edit' as const,
			credentialType: mockCredentialType,
			credentialProperties: [],
			credentialData: {} as ICredentialDataDecryptedObject,
			isOAuthType: true,
			isOAuthConnected: false,
			requiredPropertiesFilled: true,
			isPrivateCredentialsEnabled: true,
			isResolvable: true,
		};

		it('shows the connect button when the user has the connect scope but cannot edit', () => {
			renderComponent({
				props: {
					...notConnectedProps,
					credentialPermissions: { read: true, connect: true },
				},
			});

			expect(screen.getByTestId('quick-connect-button')).toBeInTheDocument();
		});

		it('hides the connect button when the user lacks the connect scope', () => {
			renderComponent({
				props: {
					...notConnectedProps,
					credentialPermissions: { read: true },
				},
			});

			expect(screen.queryByTestId('quick-connect-button')).not.toBeInTheDocument();
		});
	});

	describe('OAuth Redirect URL', () => {
		const writePermissions = {
			create: true,
			update: true,
			read: true,
			delete: true,
			share: true,
			list: true,
			move: true,
		};

		it('should show redirect URL for OAuth credentials without managed OAuth', () => {
			renderComponent({
				pinia: createTestingPinia({
					initialState: {
						[STORES.SETTINGS]: {
							settings: { enterprise: { sharing: false, externalSecrets: false } },
						},
						[STORES.ROOT]: {
							oauthCallbackUrls: { oauth2: 'https://example.com/callback' },
						},
					},
				}),
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isOAuthType: true,
					managedOauthAvailable: false,
					useCustomOauth: false,
					credentialPermissions: writePermissions,
				},
			});

			expect(screen.getByTestId('copy-input')).toBeInTheDocument();
		});

		it('should show redirect URL when managed OAuth is available but user chose custom', () => {
			renderComponent({
				pinia: createTestingPinia({
					initialState: {
						[STORES.SETTINGS]: {
							settings: { enterprise: { sharing: false, externalSecrets: false } },
						},
						[STORES.ROOT]: {
							oauthCallbackUrls: { oauth2: 'https://example.com/callback' },
						},
					},
				}),
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isOAuthType: true,
					managedOauthAvailable: true,
					useCustomOauth: true,
					credentialPermissions: writePermissions,
				},
			});

			expect(screen.getByTestId('copy-input')).toBeInTheDocument();
		});

		it('should not show redirect URL when using managed OAuth', () => {
			renderComponent({
				pinia: createTestingPinia({
					initialState: {
						[STORES.SETTINGS]: {
							settings: { enterprise: { sharing: false, externalSecrets: false } },
						},
						[STORES.ROOT]: {
							oauthCallbackUrls: { oauth2: 'https://example.com/callback' },
						},
					},
				}),
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isOAuthType: true,
					managedOauthAvailable: true,
					useCustomOauth: false,
					credentialPermissions: writePermissions,
				},
			});

			expect(screen.queryByTestId('copy-input')).not.toBeInTheDocument();
		});

		it('should not show redirect URL for non-OAuth credentials', () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: mockCredentialType,
					credentialProperties: [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isOAuthType: false,
					managedOauthAvailable: false,
					useCustomOauth: false,
					credentialPermissions: writePermissions,
				},
			});

			expect(screen.queryByTestId('copy-input')).not.toBeInTheDocument();
		});
	});

	describe('Mode Selector visibility', () => {
		const dropboxApiType: ICredentialType = {
			name: 'dropboxApi',
			displayName: 'Dropbox API',
			properties: [
				{ displayName: 'Access Token', name: 'accessToken', type: 'string', default: '' },
			],
		};

		const dropboxOAuth2ApiType: ICredentialType = {
			name: 'dropboxOAuth2Api',
			extends: ['oAuth2Api'],
			displayName: 'Dropbox OAuth2 API',
			properties: [],
		};

		const twoAuthNodeType = {
			displayName: 'Dropbox',
			name: 'n8n-nodes-base.dropbox',
			group: ['input'],
			version: 1,
			description: 'Access data on Dropbox',
			defaults: { name: 'Dropbox' },
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			credentials: [
				{
					name: 'dropboxApi',
					required: true,
					displayOptions: { show: { authentication: ['accessToken'] } },
				},
				{
					name: 'dropboxOAuth2Api',
					required: true,
					displayOptions: { show: { authentication: ['oAuth2'] } },
				},
			],
			properties: [
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [
						{ name: 'Access Token', value: 'accessToken' },
						{ name: 'OAuth2', value: 'oAuth2' },
					],
					default: 'accessToken',
				},
			],
		} as unknown as INodeTypeDescription;

		const writePermissions = {
			create: true,
			update: true,
			read: true,
			delete: true,
			share: true,
			list: true,
			move: true,
		};

		function setupMultiAuthStores() {
			const pinia = createTestingPinia({
				stubActions: false,
				initialState: {
					[STORES.SETTINGS]: {
						settings: { enterprise: { sharing: false, externalSecrets: false } },
					},
				},
			});

			const workflowsStore = useWorkflowsStore();
			workflowsStore.setWorkflowId('test-workflow-id');
			const ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id'));
			ndvStore.activeNode = {
				parameters: { authentication: 'accessToken' },
				type: 'n8n-nodes-base.dropbox',
				typeVersion: 1,
				position: [0, 0],
				id: 'test-node-id',
				name: 'Test Node',
				credentials: {},
			} as INodeUi;

			const nodeTypesStore = mockedStore(useNodeTypesStore);
			nodeTypesStore.setNodeTypes([twoAuthNodeType]);

			const credStore = useCredentialsStore();
			credStore.state.credentialTypes = {
				dropboxApi: dropboxApiType,
				dropboxOAuth2Api: dropboxOAuth2ApiType,
			};

			return pinia;
		}

		it('should show mode selector for existing credential with update permission', () => {
			const pinia = setupMultiAuthStores();

			renderComponent({
				pinia,
				props: {
					isManaged: false,
					mode: 'edit',
					credentialId: 'existing-cred-123',
					credentialType: dropboxApiType,
					credentialProperties: dropboxApiType.properties,
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialPermissions: writePermissions,
				},
			});

			expect(screen.getByTestId('credential-mode-selector')).toBeInTheDocument();
		});

		it('should show mode selector for new credential with create permission', () => {
			const pinia = setupMultiAuthStores();

			renderComponent({
				pinia,
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: dropboxApiType,
					credentialProperties: dropboxApiType.properties,
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialPermissions: writePermissions,
				},
			});

			expect(screen.getByTestId('credential-mode-selector')).toBeInTheDocument();
		});

		it('should not show mode selector for existing credential without update permission', () => {
			const pinia = setupMultiAuthStores();

			renderComponent({
				pinia,
				props: {
					isManaged: false,
					mode: 'edit',
					credentialId: 'existing-cred-123',
					credentialType: dropboxApiType,
					credentialProperties: dropboxApiType.properties,
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialPermissions: {
						create: false,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByTestId('credential-mode-selector')).not.toBeInTheDocument();
		});
	});

	describe('Quick connect on node-less surfaces', () => {
		const pineconeCredentialType: ICredentialType = {
			name: 'pineconeApi',
			displayName: 'Pinecone API',
			properties: [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }],
		};

		const pineconeOption: QuickConnectOption = {
			packageName: '@n8n/n8n-nodes-langchain',
			credentialType: 'pineconeApi',
			text: 'Connect to Pinecone in one click',
			quickConnectType: 'pinecone',
			config: { integrationId: 'test-integration-id' },
		};

		const writePermissions = {
			create: true,
			update: true,
			read: true,
			delete: false,
			share: false,
			list: true,
			move: false,
		};

		function renderInQuickConnectMode(quickConnectOptions?: { options: QuickConnectOption[] }) {
			const pinia = createTestingPinia({
				initialState: {
					[STORES.SETTINGS]: {
						settings: { enterprise: { sharing: false, externalSecrets: false } },
					},
				},
			});

			if (quickConnectOptions) {
				const settingsStore = mockedStore(useSettingsStore);
				settingsStore.moduleSettings['quick-connect'] = quickConnectOptions;
			}

			return renderComponent({
				pinia,
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: pineconeCredentialType,
					credentialProperties: pineconeCredentialType.properties ?? [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isQuickConnectMode: true,
					credentialPermissions: writePermissions,
				},
			});
		}

		it('shows the quick connect banner from a credential-type match without an active node', () => {
			renderInQuickConnectMode({ options: [pineconeOption] });

			expect(screen.getByTestId('quick-connect-banner')).toHaveTextContent(
				'Connect to Pinecone in one click',
			);
			expect(screen.getByTestId('quick-connect-modal-button')).toBeInTheDocument();
		});

		it('shows no quick connect banner when no option is configured for the credential type', () => {
			renderInQuickConnectMode();

			expect(screen.queryByTestId('quick-connect-banner')).not.toBeInTheDocument();
		});

		it('keeps the node-scoped package match when an active node is present', () => {
			const pinia = createTestingPinia({
				stubActions: false,
				initialState: {
					[STORES.SETTINGS]: {
						settings: { enterprise: { sharing: false, externalSecrets: false } },
					},
				},
			});

			const workflowsStore = useWorkflowsStore();
			workflowsStore.setWorkflowId('test-workflow-id');
			const ndvStore = mockedStore(useNDVStore, createWorkflowDocumentId('test-workflow-id'));
			ndvStore.activeNode = {
				parameters: {},
				type: 'other-package.pinecone',
				typeVersion: 1,
				position: [0, 0],
				id: 'test-node-id',
				name: 'Test Node',
				credentials: {},
			} as INodeUi;

			const settingsStore = mockedStore(useSettingsStore);
			settingsStore.moduleSettings['quick-connect'] = { options: [pineconeOption] };

			renderComponent({
				pinia,
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: pineconeCredentialType,
					credentialProperties: pineconeCredentialType.properties ?? [],
					credentialData: {} as ICredentialDataDecryptedObject,
					isQuickConnectMode: true,
					credentialPermissions: writePermissions,
				},
			});

			expect(screen.queryByTestId('quick-connect-banner')).not.toBeInTheDocument();
		});
	});

	describe('Docs callout visibility', () => {
		const credentialTypeWithDocs: ICredentialType = {
			name: 'testCredential',
			displayName: 'Test Credential',
			documentationUrl: 'https://example.com/docs',
			properties: [{ displayName: 'Key', name: 'key', type: 'string', default: '' }],
		};

		it('should not show docs callout when user lacks write permission', () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'edit',
					credentialId: 'existing-cred-123',
					credentialType: credentialTypeWithDocs,
					credentialProperties: credentialTypeWithDocs.properties,
					credentialData: {} as ICredentialDataDecryptedObject,
					credentialPermissions: {
						create: false,
						update: false,
						read: true,
						delete: false,
						share: false,
						list: true,
						move: false,
					},
				},
			});

			expect(screen.queryByText('Need help filling out these fields?')).not.toBeInTheDocument();
		});
	});

	describe('Ask assistant button', () => {
		const optionalField = {
			displayName: 'User Principal Name',
			name: 'userPrincipalName',
			type: 'string' as const,
			default: '',
		};

		const renderOAuthCredential = (requiredPropertiesFilled: boolean) =>
			renderComponent({
				pinia: createTestingPinia({
					initialState: {
						[STORES.SETTINGS]: {
							settings: {
								enterprise: { sharing: false, externalSecrets: false },
								aiAssistant: { enabled: true, setup: true },
							},
						},
					},
					stubActions: false,
				}),
				props: {
					isManaged: false,
					mode: 'new',
					credentialType: { ...mockCredentialType, documentationUrl: 'slack' },
					credentialProperties: [optionalField],
					credentialData: {} as ICredentialDataDecryptedObject,
					isOAuthType: true,
					requiredPropertiesFilled,
					credentialPermissions: { create: true, read: true, update: true },
				},
			});

		it('is hidden when an OAuth credential has only optional fields left', () => {
			renderOAuthCredential(true);

			expect(screen.getByTestId('credential-connection-parameter')).toBeInTheDocument();
			expect(screen.queryByTestId('credential-edit-ask-assistant-button')).not.toBeInTheDocument();
		});

		it('is shown when an OAuth credential has required fields to fill', () => {
			renderOAuthCredential(false);

			expect(screen.getByTestId('credential-edit-ask-assistant-button')).toBeInTheDocument();
		});
	});

	describe('Read-only access (view without edit)', () => {
		const credentialTypeWithField: ICredentialType = {
			name: 'testCredential',
			displayName: 'Test Credential',
			properties: [{ displayName: 'Key', name: 'key', type: 'string', default: '' }],
		};

		const readOnlyPermissions = {
			create: false,
			update: false,
			read: true,
			delete: false,
			share: false,
			list: true,
			move: false,
		};

		it('does not render credential inputs for users without edit permission', () => {
			renderComponent({
				props: {
					isManaged: false,
					mode: 'edit',
					credentialId: 'existing-cred-123',
					credentialType: credentialTypeWithField,
					credentialProperties: credentialTypeWithField.properties,
					credentialData: { key: 'secret' } as ICredentialDataDecryptedObject,
					credentialPermissions: readOnlyPermissions,
				},
			});

			expect(screen.queryByTestId('credential-connection-parameter')).not.toBeInTheDocument();
		});
	});

	describe('Connect banner gating', () => {
		const oAuthNotConnectedProps = {
			isManaged: false,
			mode: 'edit' as const,
			credentialId: 'existing-cred-123',
			credentialType: mockCredentialType,
			credentialProperties: [],
			credentialData: {} as ICredentialDataDecryptedObject,
			isOAuthType: true,
			isOAuthConnected: false,
			requiredPropertiesFilled: true,
			isResolvable: true,
		};

		it('shows the connect button for a private credential when the user can connect', () => {
			renderComponent({
				props: {
					...oAuthNotConnectedProps,
					credentialPermissions: { read: true, connect: true },
				},
			});

			expect(screen.getByTestId('quick-connect-button')).toBeInTheDocument();
		});

		it('hides the connect button for a private credential when the user cannot connect', () => {
			renderComponent({
				props: {
					...oAuthNotConnectedProps,
					credentialPermissions: { read: true, connect: false },
				},
			});

			expect(screen.getByTestId('oauth-not-connected-banner')).toBeInTheDocument();
			expect(screen.queryByTestId('quick-connect-button')).not.toBeInTheDocument();
		});

		it('hides the connect banner while required properties are not filled', () => {
			renderComponent({
				props: {
					...oAuthNotConnectedProps,
					requiredPropertiesFilled: false,
					credentialPermissions: { read: true, connect: true },
				},
			});

			expect(screen.getByTestId('oauth-not-connected-banner')).not.toBeVisible();
		});
	});

	describe('templated custom auth pane', () => {
		const templatedProps = {
			...defaultRenderOptions.props,
			isManaged: false,
			credentialId: 'cred-1',
			credentialType: {
				name: 'httpTemplatedCustomAuth',
				displayName: 'Simplified Custom Auth',
				properties: [],
			},
			credentialData: {
				template: JSON.stringify({ headers: { Authorization: 'Bearer {{api_key}}' } }),
			} as unknown as ICredentialDataDecryptedObject,
			credentialPermissions: {
				...(defaultRenderOptions.props?.credentialPermissions ?? {}),
				update: true,
			},
		};

		it('defaults to the guided form and switches to edit setup in place', async () => {
			renderComponent({ props: templatedProps });

			expect(screen.getByTestId('templated-auth-simple-view')).toBeInTheDocument();
			expect(screen.getByTestId('templated-auth-value-input')).toBeInTheDocument();

			await userEvent.click(screen.getByTestId('templated-auth-edit-setup'));

			expect(screen.getByTestId('templated-auth-template-input')).toBeInTheDocument();
			expect(screen.queryByTestId('templated-auth-value-input')).not.toBeInTheDocument();

			await userEvent.click(screen.getByTestId('templated-auth-back'));

			expect(screen.getByTestId('templated-auth-value-input')).toBeInTheDocument();
		});

		it('opens on edit setup when the template has no markers', () => {
			renderComponent({
				props: {
					...templatedProps,
					credentialData: {
						template: JSON.stringify({ headers: { Accept: 'application/json' } }),
					} as unknown as ICredentialDataDecryptedObject,
				},
			});

			expect(screen.getByTestId('templated-auth-template-input')).toBeInTheDocument();
			expect(screen.queryByTestId('templated-auth-value-input')).not.toBeInTheDocument();
		});

		it('switches to the guided form when the credential data loads with markers', async () => {
			// the modal loads credential data asynchronously — the pane mounts with
			// an empty template and must follow the data once it arrives
			const { rerender } = renderComponent({
				props: {
					...templatedProps,
					credentialData: {} as ICredentialDataDecryptedObject,
				},
			});

			expect(screen.getByTestId('templated-auth-template-input')).toBeInTheDocument();

			await rerender({ credentialData: templatedProps.credentialData });

			expect(screen.getByTestId('templated-auth-value-input')).toBeInTheDocument();
			expect(screen.queryByTestId('templated-auth-template-input')).not.toBeInTheDocument();
		});

		it('stays on edit setup while the user is editing the template', async () => {
			const { rerender } = renderComponent({
				props: {
					...templatedProps,
					credentialData: {} as ICredentialDataDecryptedObject,
				},
			});

			await userEvent.type(screen.getByTestId('templated-auth-template-input'), '{{');

			// adding the first marker to the template must not eject the user from
			// the editor mid-typing
			await rerender({ credentialData: templatedProps.credentialData });

			expect(screen.getByTestId('templated-auth-template-input')).toBeInTheDocument();
			expect(screen.queryByTestId('templated-auth-value-input')).not.toBeInTheDocument();
		});

		it('hands the AI help handler the guided-form labels and key page of a pre-filled credential', async () => {
			const helpSpy = vi.fn().mockResolvedValue(false);
			renderComponent({
				props: {
					...templatedProps,
					credentialData: {
						...templatedProps.credentialData,
						docsUrl: 'https://replicate.com/account/api-tokens',
					} as unknown as ICredentialDataDecryptedObject,
					credentialProperties: [
						{ displayName: 'Template', name: 'template', type: 'json', default: '' },
					],
					instanceAiCredentialHelp: helpSpy,
				},
			});

			const button = screen
				.getByTestId('credential-edit-instance-ai-help-button')
				.querySelector('button');
			await userEvent.click(button!);

			// no defs stored → the start-cased marker name stands in as the label; the
			// recipe's key page rides along so the thread can link the exact URL
			expect(helpSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					credentialType: 'httpTemplatedCustomAuth',
					placeholderTitles: ['Api Key'],
					docsUrl: 'https://replicate.com/account/api-tokens',
				}),
			);
		});

		it('renders the raw field set for other credential types', () => {
			renderComponent({
				props: {
					...templatedProps,
					credentialType: mockCredentialType,
					credentialData: {} as ICredentialDataDecryptedObject,
				},
			});

			expect(screen.queryByTestId('templated-auth-simple-view')).not.toBeInTheDocument();
			expect(screen.queryByTestId('templated-auth-edit-setup')).not.toBeInTheDocument();
		});
	});
});
