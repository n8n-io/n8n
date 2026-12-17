import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { nextTick } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, waitAllPromises } from '@/__tests__/utils';
import { isModalPrefetchEnabled } from '@/__tests__/prefetchModals';

vi.mock('@/app/composables/usePrefetchModals');
import { useUsageStore } from '../usage.store';
import SettingsUsageAndPlan from './SettingsUsageAndPlan.vue';
import { useUIStore } from '@/app/stores/ui.store';
import { COMMUNITY_PLUS_ENROLLMENT_MODAL } from '../usage.constants';
import { useUsersStore } from '@n8n/stores/users.store';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useToast } from '@n8n/composables/useToast';
import { waitFor } from '@testing-library/vue';
import { useRBACStore } from '@n8n/stores/rbac.store';

vi.mock('@n8n/composables/useToast', () => ({
	useToast: vi.fn(),
}));

vi.mock('@/app/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({
		set: vi.fn(),
	}),
}));

vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({
		goToUpgrade: vi.fn(),
	}),
}));

const mockRouteQuery: Record<string, string> = vi.hoisted(() => ({}));
const mockReplace = vi.fn();

vi.mock('vue-router', () => {
	return {
		useRoute: () => ({
			query: mockRouteQuery,
		}),
		useRouter: () => ({
			replace: mockReplace,
		}),
		RouterLink: {
			template: '<a><slot /></a>',
		},
	};
});

let usageStore: ReturnType<typeof mockedStore<typeof useUsageStore>>;
let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;
let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;
let rbacStore: ReturnType<typeof mockedStore<typeof useRBACStore>>;
let mockToast: ReturnType<typeof useToast>;

const pinia = createTestingPinia({ stubActions: false });
const renderComponent = createComponentRenderer(SettingsUsageAndPlan, { pinia });

describe('SettingsUsageAndPlan', () => {
	beforeEach(async () => {
		// A dialog can leave pointer-events set to none on the body after it unmounts.
		// Flush that update, then clear the style before the next test clicks the page.
		await nextTick();
		document.body.style.pointerEvents = '';

		usageStore = mockedStore(useUsageStore);
		uiStore = mockedStore(useUIStore);
		usersStore = mockedStore(useUsersStore);
		rbacStore = mockedStore(useRBACStore);

		rbacStore.setGlobalScopes([]);

		mockToast = {
			showMessage: vi.fn(),
			showError: vi.fn(),
		} as unknown as ReturnType<typeof useToast>;
		vi.mocked(useToast).mockReturnValue(mockToast);

		usageStore.viewPlansUrl = 'https://subscription.n8n.io';
		usageStore.managePlanUrl = 'https://subscription.n8n.io';
		usageStore.isLoading = false;
		usageStore.setLoading = vi.fn((value: boolean) => {
			usageStore.isLoading = value;
		});
		usageStore.getLicenseInfo = vi.fn().mockResolvedValue(undefined);
		usageStore.activateLicense = vi.fn().mockResolvedValue(undefined);
		usageStore.refreshLicenseManagementToken = vi.fn().mockResolvedValue(undefined);

		mockReplace.mockReset();
		Object.keys(mockRouteQuery).forEach((key) => {
			delete mockRouteQuery[key];
		});
	});

	it('should not throw errors when rendering', async () => {
		expect(() => renderComponent()).not.toThrow();
	});

	it('should render the title only while loading', async () => {
		usageStore.isLoading = true;
		const { getByRole } = renderComponent();
		expect(getByRole('heading', { level: 2 })).toBeInTheDocument();
		expect(getByRole('heading').nextElementSibling).toBeNull();
	});

	it('should not show badge but unlock notice', async () => {
		usageStore.isLoading = false;
		usageStore.planName = 'Community';
		usersStore.currentUser = {
			globalScopes: ['community:register'],
		} as IUser;
		const { getByRole, container } = renderComponent();
		expect(getByRole('heading', { level: 3 })).toHaveTextContent('Community');
		expect(container.querySelector('.n8n-badge')).toBeNull();

		expect(getByRole('button', { name: 'Unlock' })).toBeVisible();

		await userEvent.click(getByRole('button', { name: 'Unlock' }));
		expect(uiStore.openModalWithData).toHaveBeenCalledWith(
			expect.objectContaining({ name: COMMUNITY_PLUS_ENROLLMENT_MODAL }),
		);
	});

	it('should show community registered badge', async () => {
		usageStore.isLoading = false;
		usageStore.planName = 'Registered Community';
		const { getByRole, getByText } = renderComponent();
		const heading = getByRole('heading', { level: 3 });
		const badgeLabel = getByText('Registered');
		expect(heading).toHaveTextContent('Community Edition');
		expect(heading).toContainElement(badgeLabel);
	});

	it('should render the community registered badge as a direct child of the centering container', async () => {
		usageStore.isLoading = false;
		usageStore.planName = 'Registered Community';
		const { container } = renderComponent();

		const badge = container.querySelector('.n8n-badge');
		// The element that centers the badge against the heading text
		// (`display: flex; align-items: center`).
		const centeringContainer = container.querySelector('.titleTooltip');

		expect(badge).not.toBeNull();
		expect(centeringContainer).not.toBeNull();

		// Only a direct child is a flex item. A tooltip trigger wrapper in between
		// would take the centering instead, and the inline-flex badge would sit on
		// the wrapper's line box baseline rather than on the optical center.
		expect(badge?.parentElement).toBe(centeringContainer);
	});

	it('should prompt for a restart after license activation', async () => {
		usageStore.isLoading = false;
		usageStore.planName = 'Business';
		usageStore.planId = 'business-2024';
		usersStore.currentUser = {
			globalScopes: ['license:manage'],
		} as IUser;
		rbacStore.setGlobalScopes(['license:manage']);
		usageStore.activateLicense.mockImplementation(async () => {});

		const { findByRole, findByTestId, getByRole, queryByRole } = renderComponent();

		await userEvent.click(getByRole('button', { name: /activation/i }));
		const input = document.querySelector('input') as HTMLInputElement;
		await userEvent.type(input, 'test-key-123');
		await userEvent.click(getByRole('button', { name: /activate/i }));

		await waitFor(() => {
			expect(usageStore.activateLicense).toHaveBeenCalledTimes(1);
			expect(usageStore.activateLicense).toHaveBeenLastCalledWith('test-key-123', undefined);
		});

		const successDialog = await findByRole('dialog', { name: 'License activated' });
		expect(successDialog).toHaveTextContent('Restart n8n to make all licensed features available.');

		await userEvent.click(await findByTestId('license-activation-success-close-button'));
		await waitFor(() => expect(queryByRole('dialog', { name: 'License activated' })).toBeNull());
	});

	describe('License activation with EULA', () => {
		it('should show EULA modal when activation fails with 400 error and eulaUrl', async () => {
			usageStore.isLoading = false;
			usageStore.planName = 'Community';
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);

			const { getByRole, findByTestId } = renderComponent();

			const activationButton = getByRole('button', { name: /activation/i });
			await userEvent.click(activationButton);

			const input = document.querySelector('input') as HTMLInputElement;
			await userEvent.type(input, 'test-key-123');

			usageStore.activateLicense.mockRejectedValueOnce({
				httpStatusCode: 400,
				meta: { eulaUrl: 'https://example.com/eula.pdf' },
			});

			const activateButton = getByRole('button', { name: /activate/i });
			await userEvent.click(activateButton);

			await waitFor(async () => {
				const eulaModal = await findByTestId('eula-acceptance-modal');
				expect(eulaModal).toBeInTheDocument();
			});
		});

		it('should handle EULA acceptance and retry license activation', async () => {
			usageStore.isLoading = false;
			usageStore.planName = 'Enterprise';
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);
			usageStore.activateLicense
				.mockRejectedValueOnce({
					httpStatusCode: 400,
					meta: { eulaUrl: 'https://example.com/eula.pdf' },
				})
				.mockResolvedValueOnce(undefined);

			const { getByRole, findByTestId } = renderComponent();

			await userEvent.click(getByRole('button', { name: /activation/i }));
			const input = document.querySelector('input') as HTMLInputElement;
			await userEvent.type(input, 'test-key-123');
			await userEvent.click(getByRole('button', { name: /activate/i }));

			const eulaModal = await findByTestId('eula-acceptance-modal');
			expect(eulaModal).toBeInTheDocument();

			const checkbox = await findByTestId('eula-checkbox');
			await userEvent.click(checkbox);

			const acceptButton = await findByTestId('eula-accept-button');
			await userEvent.click(acceptButton);

			await waitFor(() => {
				expect(usageStore.activateLicense).toHaveBeenCalledTimes(2);
				expect(usageStore.activateLicense).toHaveBeenLastCalledWith(
					'test-key-123',
					'https://example.com/eula.pdf',
				);
			});

			expect(await findByTestId('license-activation-success-dialog')).toHaveTextContent(
				'Restart n8n to make all licensed features available.',
			);
		});

		it('should handle EULA cancellation', async () => {
			usageStore.isLoading = false;
			usageStore.planName = 'Community';
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);
			usageStore.activateLicense.mockRejectedValueOnce({
				httpStatusCode: 400,
				meta: { eulaUrl: 'https://example.com/eula.pdf' },
			});

			const { getByRole, findByTestId } = renderComponent();

			await userEvent.click(getByRole('button', { name: /activation/i }));
			const input = document.querySelector('input') as HTMLInputElement;
			await userEvent.type(input, 'test-key-123');
			await userEvent.click(getByRole('button', { name: /activate/i }));

			const eulaModal = await findByTestId('eula-acceptance-modal');
			expect(eulaModal).toBeInTheDocument();

			const cancelButton = await findByTestId('eula-cancel-button');
			await userEvent.click(cancelButton);

			expect(usageStore.activateLicense).toHaveBeenCalledTimes(1);
		});

		it('should preserve activation key during EULA flow and send it with acceptance', async () => {
			usageStore.isLoading = false;
			usageStore.planName = 'Community';
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);
			usageStore.activateLicense
				.mockRejectedValueOnce({
					httpStatusCode: 400,
					meta: { eulaUrl: 'https://example.com/eula.pdf' },
				})
				.mockResolvedValueOnce(undefined);

			const { getByRole, findByTestId } = renderComponent();

			// Open activation modal and enter key
			await userEvent.click(getByRole('button', { name: /activation/i }));
			const input = document.querySelector('input') as HTMLInputElement;
			await userEvent.type(input, 'test-key-123');

			// Click activate - this should trigger EULA modal
			await userEvent.click(getByRole('button', { name: /activate/i }));

			// EULA modal should appear
			const eulaModal = await findByTestId('eula-acceptance-modal');
			expect(eulaModal).toBeInTheDocument();

			// Accept EULA
			const checkbox = await findByTestId('eula-checkbox');
			await userEvent.click(checkbox);

			const acceptButton = await findByTestId('eula-accept-button');
			await userEvent.click(acceptButton);

			// Verify the activation key was preserved and sent with EULA acceptance
			await waitFor(() => {
				expect(usageStore.activateLicense).toHaveBeenCalledTimes(2);
				// First call without EULA
				expect(usageStore.activateLicense).toHaveBeenNthCalledWith(1, 'test-key-123', undefined);
				// Second call with EULA URL - key should still be present
				expect(usageStore.activateLicense).toHaveBeenNthCalledWith(
					2,
					'test-key-123',
					'https://example.com/eula.pdf',
				);
			});
		});

		it('should show error when activation fails without EULA requirement', async () => {
			usageStore.isLoading = false;
			usageStore.planName = 'Community';
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);

			const { getByRole } = renderComponent();

			await userEvent.click(getByRole('button', { name: /activation/i }));
			const input = document.querySelector('input') as HTMLInputElement;
			await userEvent.type(input, 'test-key-123');

			const error = new Error('Invalid activation key');
			usageStore.activateLicense.mockRejectedValueOnce(error);

			await userEvent.click(getByRole('button', { name: /activate/i }));

			await waitFor(() => {
				expect(mockToast.showError).toHaveBeenCalledWith(error, 'Activation failed');
			});
		});
	});

	describe('License activation with query parameter', () => {
		it('should activate license from query param on mount', async () => {
			Object.assign(mockRouteQuery, { key: 'query-param-key' });
			usageStore.activateLicense.mockResolvedValueOnce(undefined);

			const { findByTestId } = renderComponent();

			await waitFor(
				() => {
					expect(usageStore.activateLicense).toHaveBeenCalledWith('query-param-key');
					expect(mockReplace).toHaveBeenCalledWith({ query: {} });
				},
				{ timeout: 2000 },
			);
			expect(await findByTestId('license-activation-success-dialog')).toHaveTextContent(
				'Restart n8n to make all licensed features available.',
			);
		});

		it('should handle error when activating license from query param', async () => {
			Object.assign(mockRouteQuery, { key: 'invalid-key' });
			const error = new Error('Invalid key');
			usageStore.activateLicense.mockRejectedValueOnce(error);

			renderComponent();

			await waitFor(
				() => {
					expect(mockToast.showError).toHaveBeenCalledWith(error, 'Activation failed');
				},
				{ timeout: 2000 },
			);
		});

		describe('when the license from the query param requires EULA acceptance', () => {
			const eulaRequiredError = {
				httpStatusCode: 400,
				meta: { eulaUrl: 'https://example.com/eula.pdf' },
			};

			beforeEach(() => {
				Object.assign(mockRouteQuery, { key: 'query-param-key' });
				usersStore.currentUser = {
					globalScopes: ['license:manage'],
				} as IUser;
				rbacStore.setGlobalScopes(['license:manage']);
			});

			it('should open the EULA modal and show no error toast', async () => {
				usageStore.activateLicense.mockRejectedValueOnce(eulaRequiredError);

				const { findByTestId } = renderComponent();

				expect(await findByTestId('eula-acceptance-modal')).toBeInTheDocument();
				expect(await findByTestId('eula-link')).toHaveAttribute(
					'href',
					'https://example.com/eula.pdf',
				);
				expect(mockToast.showError).not.toHaveBeenCalled();
			});

			it('should resend the activation with the EULA URL and clear the query param on accept', async () => {
				usageStore.activateLicense
					.mockRejectedValueOnce(eulaRequiredError)
					.mockResolvedValueOnce(undefined);

				const { findByTestId } = renderComponent();

				await userEvent.click(await findByTestId('eula-checkbox'));
				await userEvent.click(await findByTestId('eula-accept-button'));

				await waitFor(
					() => {
						expect(usageStore.activateLicense).toHaveBeenCalledTimes(2);
						expect(usageStore.activateLicense).toHaveBeenLastCalledWith(
							'query-param-key',
							'https://example.com/eula.pdf',
						);
					},
					{ timeout: 2000 },
				);

				expect(mockReplace).toHaveBeenCalledWith({ query: {} });
				expect(await findByTestId('license-activation-success-dialog')).toHaveTextContent(
					'Restart n8n to make all licensed features available.',
				);
			});

			it('should not activate and should clear the query param on cancel', async () => {
				usageStore.activateLicense.mockRejectedValueOnce(eulaRequiredError);

				const { findByTestId } = renderComponent();

				await userEvent.click(await findByTestId('eula-cancel-button'));

				await waitFor(
					() => {
						expect(mockReplace).toHaveBeenCalledWith({ query: {} });
					},
					{ timeout: 2000 },
				);

				expect(usageStore.activateLicense).toHaveBeenCalledTimes(1);
				expect(mockToast.showError).not.toHaveBeenCalled();
			});
		});
	});

	describe('License management token refresh', () => {
		it('should refresh license management token when user can activate license', async () => {
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);

			renderComponent();

			await waitAllPromises();

			await waitFor(
				() => {
					expect(usageStore.refreshLicenseManagementToken).toHaveBeenCalled();
				},
				{ timeout: 2000 },
			);
		});

		it('should get license info when user cannot activate license', async () => {
			usersStore.currentUser = {
				id: '1',
				email: 'test@example.com',
				firstName: 'Test',
				lastName: 'User',
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
				globalScopes: [],
			} as IUser;

			renderComponent();

			await waitAllPromises();

			await waitFor(
				() => {
					expect(usageStore.getLicenseInfo).toHaveBeenCalled();
					expect(usageStore.refreshLicenseManagementToken).not.toHaveBeenCalled();
				},
				{ timeout: 2000 },
			);
		});
	});

	describe('Activation modal interactions', () => {
		it('should open activation modal and show input', async () => {
			usageStore.isLoading = false;
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);

			const { getByRole } = renderComponent();

			await waitAllPromises();

			await waitFor(() => {
				expect(usageStore.refreshLicenseManagementToken).toHaveBeenCalled();
			});

			await userEvent.click(getByRole('button', { name: /activation/i }));

			await waitFor(
				() => {
					const input = document.querySelector('input') as HTMLInputElement;
					expect(input).toBeTruthy();
					expect(input).toBeVisible();
					expect(input.placeholder).toBe('Activation key');
				},
				{ timeout: 2000 },
			);
		});

		it('should handle modal close and reopen', async () => {
			usageStore.isLoading = false;
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);

			const { getByRole, findByPlaceholderText } = renderComponent();

			await waitAllPromises();

			await waitFor(() => {
				expect(usageStore.refreshLicenseManagementToken).toHaveBeenCalled();
			});

			await userEvent.click(getByRole('button', { name: /activation/i }));
			const input = await findByPlaceholderText('Activation key');
			expect(input).toBeInTheDocument();

			await userEvent.type(input, 'test-key');

			const cancelButton = getByRole('button', { name: /cancel/i });
			await userEvent.click(cancelButton);

			await waitAllPromises();

			await userEvent.click(getByRole('button', { name: /activation/i }));

			await waitFor(async () => {
				const reopenedInput = await findByPlaceholderText('Activation key');
				expect(reopenedInput).toBeInTheDocument();
			});
		});

		it('should clear activation key when cancel button is clicked', async () => {
			usageStore.isLoading = false;
			usersStore.currentUser = {
				globalScopes: ['license:manage'],
			} as IUser;
			rbacStore.setGlobalScopes(['license:manage']);

			const { getByRole, findByPlaceholderText } = renderComponent();

			await waitAllPromises();

			// Open activation modal
			await userEvent.click(getByRole('button', { name: /activation/i }));
			const input = await findByPlaceholderText('Activation key');
			expect(input).toBeInTheDocument();

			// Enter activation key
			await userEvent.type(input, 'test-key-should-be-cleared');
			expect(input).toHaveValue('test-key-should-be-cleared');

			// Click cancel
			const cancelButton = getByRole('button', { name: /cancel/i });
			await userEvent.click(cancelButton);

			await waitAllPromises();

			// Reopen modal
			await userEvent.click(getByRole('button', { name: /activation/i }));

			// Input should be cleared
			await waitFor(async () => {
				const reopenedInput = await findByPlaceholderText('Activation key');
				expect(reopenedInput).toHaveValue('');
			});
		});
	});

	describe('modal prefetch', () => {
		beforeEach(() => {
			usersStore.currentUser = { globalScopes: ['community:register'] } as IUser;
		});

		it('prefetches the enrollment modal after the Community plan loads', async () => {
			usageStore.planName = 'Community';
			// The page catches errors from this call, so record the value and assert it below.
			let enabledWhileLoading: boolean | undefined;
			usageStore.getLicenseInfo = vi.fn(async () => {
				enabledWhileLoading = isModalPrefetchEnabled(COMMUNITY_PLUS_ENROLLMENT_MODAL);
			});

			renderComponent();
			await waitAllPromises();

			expect(enabledWhileLoading).toBe(false);
			expect(isModalPrefetchEnabled(COMMUNITY_PLUS_ENROLLMENT_MODAL)).toBe(true);
		});

		it('does not prefetch the enrollment modal on another plan', async () => {
			usageStore.planName = 'Enterprise';

			renderComponent();
			await waitAllPromises();

			expect(isModalPrefetchEnabled(COMMUNITY_PLUS_ENROLLMENT_MODAL)).toBe(false);
		});

		it('does not prefetch the enrollment modal for a user who cannot register', async () => {
			usageStore.planName = 'Community';
			usersStore.currentUser = { globalScopes: [] } as unknown as IUser;

			renderComponent();
			await waitAllPromises();

			expect(isModalPrefetchEnabled(COMMUNITY_PLUS_ENROLLMENT_MODAL)).toBe(false);
		});
	});

	describe('license renewal failure warning', () => {
		const failingLicenseData = (overrides: Record<string, string | null> = {}) => ({
			usage: {
				activeWorkflowTriggers: { limit: -1, value: 0, warningThreshold: 0.8 },
				workflowsHavingEvaluations: { value: 0, limit: 0 },
			},
			license: {
				planId: 'enterprise-2024',
				planName: 'Enterprise',
				expiresAt: '2026-12-17T12:00:00.000Z',
				lastRenewalAttemptAt: '2026-12-14T12:00:00.000Z',
				lastRenewalSuccessAt: '2026-12-10T12:00:00.000Z',
				lastRenewalError: 'ECONNREFUSED 10.0.0.5:443 internal-host',
				renewalFailingSince: '2026-12-14T12:00:00.000Z',
				...overrides,
			},
		});

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
			vi.setSystemTime(new Date('2026-12-14T13:00:00.000Z'));
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('shows the warning with failing-since and expiry dates to license:manage users and omits raw error text', async () => {
			rbacStore.setGlobalScopes(['license:manage']);
			usageStore.setData(failingLicenseData());

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			const notice = getByTestId('license-renewal-warning');
			expect(notice).toBeVisible();
			expect(notice).toHaveTextContent(
				'License renewal failing since Dec 14, 2026, expires Dec 17, 2026.',
			);
			expect(notice).not.toHaveTextContent('ECONNREFUSED');
			expect(notice).not.toHaveTextContent('internal-host');
		});

		it('switches to "expired on ..." once expiresAt is in the past', async () => {
			vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'));
			rbacStore.setGlobalScopes(['license:manage']);
			usageStore.setData(failingLicenseData());

			const { getByTestId } = renderComponent();
			await waitAllPromises();

			expect(getByTestId('license-renewal-warning')).toHaveTextContent(
				'License renewal failing since Dec 14, 2026, expired on Dec 17, 2026.',
			);
		});

		it('switches to "expired on ..." when expiry passes while the page is open', async () => {
			vi.setSystemTime(new Date('2026-12-17T11:59:30.000Z'));
			rbacStore.setGlobalScopes(['license:manage']);
			usageStore.setData(failingLicenseData());

			const { getByTestId } = renderComponent();
			await waitAllPromises();
			expect(getByTestId('license-renewal-warning')).toHaveTextContent('expires Dec 17, 2026');

			vi.advanceTimersByTime(60_000);
			await nextTick();

			expect(getByTestId('license-renewal-warning')).toHaveTextContent('expired on Dec 17, 2026');
		});

		it('hides the warning for users without license:manage', async () => {
			rbacStore.setGlobalScopes([]);
			usageStore.setData(failingLicenseData());

			const { queryByTestId } = renderComponent();
			await waitAllPromises();

			expect(queryByTestId('license-renewal-warning')).toBeNull();
		});

		it('hides the warning when renewal is healthy', async () => {
			rbacStore.setGlobalScopes(['license:manage']);
			usageStore.setData(
				failingLicenseData({
					lastRenewalAttemptAt: '2026-12-14T12:00:00.000Z',
					lastRenewalSuccessAt: '2026-12-14T12:00:00.000Z',
					lastRenewalError: null,
					renewalFailingSince: null,
				}),
			);

			const { queryByTestId } = renderComponent();
			await waitAllPromises();

			expect(queryByTestId('license-renewal-warning')).toBeNull();
		});
	});
});
