import type { FrontendSettings } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import type { CurrentUserResponse } from '@n8n/rest-api-client/api/users';
import { createPinia, setActivePinia } from 'pinia';

import { useModalsStore } from './modals.store';
import { setShellModalCatalogue } from './registries/modalDefinitions';
import { useSettingsStore } from './settings.store';
import { useUsersStore } from './users.store';

const {
	loginCurrentUser,
	inviteUsers,
	login,
	logout,
	getUsers,
	oidcLogout,
	updateCurrentUser,
	updateCurrentUserSettings,
	requestEmailChange,
	resolveEmailChangeToken,
	confirmEmailChange,
} = vi.hoisted(() => {
	return {
		loginCurrentUser: vi.fn(),
		identify: vi.fn(),
		inviteUsers: vi.fn(),
		login: vi.fn(),
		logout: vi.fn(),
		getUsers: vi.fn(),
		oidcLogout: vi.fn(),
		updateCurrentUser: vi.fn(),
		updateCurrentUserSettings: vi.fn(),
		requestEmailChange: vi.fn(),
		resolveEmailChangeToken: vi.fn(),
		confirmEmailChange: vi.fn(),
	};
});

vi.mock('@n8n/rest-api-client/api/users', () => ({
	loginCurrentUser,
	login,
	logout,
	getUsers,
	updateCurrentUser,
	updateCurrentUserSettings,
	requestEmailChange,
	resolveEmailChangeToken,
	confirmEmailChange,
}));

vi.mock('@n8n/rest-api-client/api/sso', () => ({
	oidcLogout,
}));

vi.mock('./invitation.api', () => ({
	inviteUsers,
}));

vi.mock('./useRootStore', () => ({
	useRootStore: vi.fn(() => ({
		instanceId: 'test-instance-id',
		restApiContext: { baseUrl: 'http://localhost', pushRef: '' },
	})),
}));

const mockUser: CurrentUserResponse = {
	id: '1',
	firstName: 'John Doe',
	role: 'global:owner',
	isPending: false,
};

describe('users.store', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		// `restoreMocks`/`vi.restoreAllMocks()` only restore spies created via
		// `vi.spyOn()`; the plain `vi.fn()` mocks created via `vi.hoisted` keep
		// their call history. Clear it explicitly so counts don't leak between tests.
		vi.clearAllMocks();
		setActivePinia(createPinia());
	});

	describe('loginWithCookie', () => {
		it('should set current user', async () => {
			const usersStore = useUsersStore();

			loginCurrentUser.mockResolvedValueOnce(mockUser);

			await usersStore.loginWithCookie();

			expect(loginCurrentUser).toHaveBeenCalled();
			expect(usersStore.currentUserId).toEqual(mockUser.id);
			expect(usersStore.currentUser).toEqual({
				...mockUser,
				fullName: `${mockUser.firstName} `,
				isDefaultUser: false,
				isPendingUser: false,
			});
		});
	});

	describe('inviteUsers', () => {
		it('should add pending user to the store', async () => {
			const usersStore = useUsersStore();

			inviteUsers.mockResolvedValueOnce([
				{
					user: { id: 'random-id', email: 'test@n8n.io', emailSent: true, role: 'global:member' },
				},
			]);

			await usersStore.inviteUsers([{ email: 'test@n8n.io', role: 'global:member' }]);

			expect(usersStore.allUsers[0]).toMatchObject(
				expect.objectContaining({
					id: 'random-id',
					email: 'test@n8n.io',
					role: 'global:member',
					isPending: true,
					isDefaultUser: false,
					isPendingUser: true,
					fullName: undefined,
					emailSent: true,
				}),
			);
		});
	});

	describe('updateUserSettings', () => {
		it.each(['same user', 'different user', 'logged out'] as const)(
			'applies a delayed response only to the initiating user: %s',
			async (session) => {
				const usersStore = useUsersStore();
				const initialSettings = { dismissedCallouts: { existing: true } };
				const updatedSettings = { dismissedCallouts: { existing: true, newCallout: true } };
				usersStore.addUsers([
					{ ...mockUser, settings: initialSettings },
					{ ...mockUser, id: '2', settings: { dismissedCallouts: { other: true } } },
				]);
				usersStore.currentUserId = mockUser.id;
				const response = Promise.withResolvers<typeof updatedSettings>();
				updateCurrentUserSettings.mockReturnValueOnce(response.promise);

				const update = usersStore.updateUserSettings(updatedSettings);
				expect(updateCurrentUserSettings).toHaveBeenCalledWith(
					{ baseUrl: 'http://localhost', pushRef: '' },
					updatedSettings,
				);
				if (session === 'different user') usersStore.currentUserId = '2';
				if (session === 'logged out') usersStore.currentUserId = null;

				response.resolve(updatedSettings);
				await update;

				expect(usersStore.usersById[mockUser.id].settings).toEqual(
					session === 'same user' ? updatedSettings : initialSettings,
				);
				expect(usersStore.usersById['2'].settings).toEqual({
					dismissedCallouts: { other: true },
				});
				if (session === 'logged out') expect(usersStore.currentUser).toBeNull();
			},
		);
	});

	describe('isCalloutDismissed', () => {
		it('should return true if callout is dismissed', () => {
			const usersStore = useUsersStore();

			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
				settings: {
					dismissedCallouts: {
						testCallout: true,
					},
				},
			};
			usersStore.currentUserId = '1';

			const isDismissed = usersStore.isCalloutDismissed('testCallout');
			expect(isDismissed).toBe(true);
		});
	});

	describe('setCalloutDismissed', () => {
		it('should set callout as dismissed in user settings', () => {
			const usersStore = useUsersStore();

			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
				settings: {},
			};
			usersStore.currentUserId = '1';

			usersStore.setCalloutDismissed('testCallout');

			expect(usersStore.usersById['1'].settings?.dismissedCallouts).toEqual({
				testCallout: true,
			});
		});

		it('should not lose existing dismissed callouts', () => {
			const usersStore = useUsersStore();

			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
				settings: {
					dismissedCallouts: {
						previousCallout: true,
					},
				},
			};
			usersStore.currentUserId = '1';

			usersStore.setCalloutDismissed('testCallout');

			expect(usersStore.usersById['1'].settings?.dismissedCallouts).toEqual({
				previousCallout: true,
				testCallout: true,
			});
		});

		it('should set callout as dismissed for a new user without settings', () => {
			const usersStore = useUsersStore();

			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
				settings: null,
			};
			usersStore.currentUserId = '1';

			usersStore.setCalloutDismissed('testCallout');

			expect(usersStore.isCalloutDismissed('testCallout')).toBe(true);
		});
	});

	describe('loggingHooks', () => {
		it('should run all registered loginHooks', async () => {
			const usersStore = useUsersStore();
			loginCurrentUser.mockResolvedValueOnce(mockUser);

			const hook1 = vi.fn(async () => {});
			const hook2 = vi.fn(async () => {});
			const hook3 = vi.fn(async () => {});

			usersStore.registerLoginHook(hook1);
			usersStore.registerLoginHook(hook2);
			usersStore.registerLoginHook(hook3);

			await usersStore.loginWithCookie();

			expect(hook1).toHaveBeenCalled();
			expect(hook2).toHaveBeenCalled();
			expect(hook3).toHaveBeenCalled();
		});

		it('should fail silently if a login hook fails', async () => {
			const usersStore = useUsersStore();
			login.mockResolvedValueOnce(mockUser);

			const errorHook = vi.fn(() => {
				throw new Error('Hook failed');
			});
			const errorAsyncHook = vi.fn().mockRejectedValue(new Error('Hook failed'));
			const successAsyncHook = vi.fn().mockResolvedValue(undefined);
			const successHook = vi.fn();

			usersStore.registerLoginHook(errorHook);
			usersStore.registerLoginHook(errorAsyncHook);
			usersStore.registerLoginHook(successAsyncHook);
			usersStore.registerLoginHook(successHook);

			await usersStore.loginWithCreds({
				emailOrLdapLoginId: 'test@n8n.io',
				password: 'test-password',
			});

			expect(errorHook).toHaveBeenCalled();
			expect(errorAsyncHook).toHaveBeenCalled();
			expect(successAsyncHook).toHaveBeenCalled();
			expect(successHook).toHaveBeenCalled();
		});
	});

	describe('showPersonalizationSurvey', () => {
		const enableSurvey = () => {
			// Assign the settings ref directly; setSettings() runs extra bootstrap logic
			// (auth cookie handling) that a partial fixture can't satisfy.
			useSettingsStore().settings = {
				telemetry: { enabled: true },
				personalizationSurveyEnabled: true,
			} as unknown as FrontendSettings;
		};

		const setCurrentUser = (usersStore: ReturnType<typeof useUsersStore>) => {
			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
			};
			usersStore.currentUserId = '1';
		};

		// Define the key, so opening it does not log the unknown-key warning.
		beforeEach(() => {
			setShellModalCatalogue({ personalization: { open: false } });
		});

		it('opens the personalization modal in the modal store', () => {
			const usersStore = useUsersStore();
			enableSurvey();
			setCurrentUser(usersStore);

			usersStore.showPersonalizationSurvey();

			// The store opens the app's personalization modal key.
			expect(useModalsStore().modalsById.personalization.open).toBe(true);
			expect(useModalsStore().activeModals).toEqual(['personalization']);
		});

		it('does not open the modal when the survey is disabled', () => {
			const usersStore = useUsersStore();
			setCurrentUser(usersStore);

			usersStore.showPersonalizationSurvey();

			expect(useModalsStore().isAnyModalOpen).toBe(false);
		});
	});

	describe('logout', () => {
		it('should call the standard logout API by default and return no redirect URL', async () => {
			const usersStore = useUsersStore();

			const result = await usersStore.logout();

			expect(logout).toHaveBeenCalledTimes(1);
			expect(oidcLogout).not.toHaveBeenCalled();
			expect(result).toEqual({ redirectUrl: null });
		});

		it('should call the OIDC logout API and return its redirect URL when signing out via OIDC', async () => {
			const usersStore = useUsersStore();
			const redirectUrl = 'https://idp.example.com/logout?id_token_hint=abc';
			oidcLogout.mockResolvedValueOnce({ redirectUrl });

			const result = await usersStore.logout({ viaOidc: true });

			expect(oidcLogout).toHaveBeenCalledTimes(1);
			expect(logout).not.toHaveBeenCalled();
			expect(result).toEqual({ redirectUrl });
		});

		it('should return a null redirect URL when the session was not established through OIDC', async () => {
			const usersStore = useUsersStore();
			oidcLogout.mockResolvedValueOnce({ redirectUrl: null });

			const result = await usersStore.logout({ viaOidc: true });

			expect(result).toEqual({ redirectUrl: null });
		});

		it('should fall back to the standard logout API when the OIDC logout API fails', async () => {
			const usersStore = useUsersStore();
			oidcLogout.mockRejectedValueOnce(new Error('license expired'));

			const result = await usersStore.logout({ viaOidc: true });

			expect(oidcLogout).toHaveBeenCalledTimes(1);
			expect(logout).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ redirectUrl: null });
		});

		it('should clear the current user and still run logout hooks when signing out via OIDC', async () => {
			const usersStore = useUsersStore();
			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
			};
			usersStore.currentUserId = '1';
			oidcLogout.mockResolvedValueOnce({ redirectUrl: null });

			const hook = vi.fn();
			usersStore.registerLogoutHook(hook);

			await usersStore.logout({ viaOidc: true });

			expect(usersStore.currentUser).toBeNull();
			expect(hook).toHaveBeenCalled();
		});

		it('should clear the current user and still run logout hooks when the session was already invalid server-side', async () => {
			const usersStore = useUsersStore();
			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
			};
			usersStore.currentUserId = '1';
			logout.mockRejectedValueOnce(new ResponseError('Unauthorized', { httpStatusCode: 401 }));

			const hook = vi.fn();
			usersStore.registerLogoutHook(hook);

			await usersStore.logout();

			expect(usersStore.currentUser).toBeNull();
			expect(hook).toHaveBeenCalled();
		});

		it('should propagate a genuine logout failure instead of silently completing', async () => {
			const usersStore = useUsersStore();
			logout.mockRejectedValueOnce(new Error('Network Error'));

			await expect(usersStore.logout()).rejects.toThrow('Network Error');
		});

		it('should propagate a genuine failure from the OIDC fallback logout call', async () => {
			const usersStore = useUsersStore();
			oidcLogout.mockRejectedValueOnce(new Error('license expired'));
			logout.mockRejectedValueOnce(new Error('Network Error'));

			await expect(usersStore.logout({ viaOidc: true })).rejects.toThrow('Network Error');
		});

		it('should clear the current user when the OIDC fallback logout call fails because the session was already invalid', async () => {
			const usersStore = useUsersStore();
			usersStore.usersById['1'] = {
				...mockUser,
				isDefaultUser: false,
				isPendingUser: false,
				mfaEnabled: false,
			};
			usersStore.currentUserId = '1';
			oidcLogout.mockRejectedValueOnce(new Error('license expired'));
			logout.mockRejectedValueOnce(new ResponseError('Unauthorized', { httpStatusCode: 401 }));

			await usersStore.logout({ viaOidc: true });

			expect(usersStore.currentUser).toBeNull();
		});
	});

	describe('logoutHooks', () => {
		it('should run all registered logoutHooks', async () => {
			const usersStore = useUsersStore();

			const hook1 = vi.fn();
			const hook2 = vi.fn(async () => {});
			const hook3 = vi.fn(async () => {});

			usersStore.registerLogoutHook(hook1);
			usersStore.registerLogoutHook(hook2);
			usersStore.registerLogoutHook(hook3);

			await usersStore.logout();

			expect(hook1).toHaveBeenCalled();
			expect(hook2).toHaveBeenCalled();
			expect(hook3).toHaveBeenCalled();
		});

		it('should fail silently if a logout hook fails', async () => {
			const usersStore = useUsersStore();
			logout.mockResolvedValueOnce(mockUser);

			const errorHook = vi.fn(() => {
				throw new Error('Hook failed');
			});
			const errorAsyncHook = vi.fn().mockRejectedValue(new Error('Hook failed'));
			const successAsyncHook = vi.fn().mockResolvedValue(undefined);
			const successHook = vi.fn();

			usersStore.registerLogoutHook(errorHook);
			usersStore.registerLogoutHook(errorAsyncHook);
			usersStore.registerLogoutHook(successAsyncHook);
			usersStore.registerLogoutHook(successHook);

			await usersStore.logout();

			expect(errorHook).toHaveBeenCalled();
			expect(errorAsyncHook).toHaveBeenCalled();
			expect(successAsyncHook).toHaveBeenCalled();
			expect(successHook).toHaveBeenCalled();
		});
	});

	describe('updateUserName', () => {
		it('sends only the name to PATCH /me', async () => {
			const usersStore = useUsersStore();
			loginCurrentUser.mockResolvedValueOnce(mockUser);
			await usersStore.loginWithCookie();
			updateCurrentUser.mockResolvedValueOnce({ ...mockUser, firstName: 'Jane' });

			await usersStore.updateUserName({ firstName: 'Jane', lastName: 'Doe' });

			expect(updateCurrentUser).toHaveBeenCalledWith(expect.anything(), {
				firstName: 'Jane',
				lastName: 'Doe',
			});
		});
	});

	describe('requestEmailChange', () => {
		it('passes the params through and returns the response', async () => {
			const usersStore = useUsersStore();
			requestEmailChange.mockResolvedValueOnce({ status: 'confirmation-sent' });

			const result = await usersStore.requestEmailChange({
				email: 'new@email.com',
				currentPassword: 'secret',
			});

			expect(requestEmailChange).toHaveBeenCalledWith(expect.anything(), {
				email: 'new@email.com',
				currentPassword: 'secret',
			});
			expect(result).toEqual({ status: 'confirmation-sent' });
		});

		it('adds the user to the store when the change applies immediately', async () => {
			const usersStore = useUsersStore();
			const changedUser = { id: '2', firstName: 'Jane', role: 'global:member', email: 'x@y.com' };
			requestEmailChange.mockResolvedValueOnce({ status: 'changed', user: changedUser });

			await usersStore.requestEmailChange({ email: 'x@y.com', currentPassword: 'secret' });

			expect(usersStore.usersById['2']).toMatchObject({ id: '2', email: 'x@y.com' });
		});
	});

	describe('resolveEmailChangeToken / confirmEmailChange', () => {
		it('resolves the token via the API', async () => {
			const usersStore = useUsersStore();
			resolveEmailChangeToken.mockResolvedValueOnce({ email: 'new@email.com' });

			const result = await usersStore.resolveEmailChangeToken({ token: 'abc' });

			expect(resolveEmailChangeToken).toHaveBeenCalledWith(expect.anything(), { token: 'abc' });
			expect(result).toEqual({ email: 'new@email.com' });
		});

		it('confirms the change via the API', async () => {
			const usersStore = useUsersStore();
			confirmEmailChange.mockResolvedValueOnce({ success: true });

			await usersStore.confirmEmailChange({ token: 'abc' });

			expect(confirmEmailChange).toHaveBeenCalledWith(expect.anything(), { token: 'abc' });
		});
	});

	describe('fetchUsers', () => {
		it('does not fetch when the injected permission check denies listing (default)', async () => {
			const usersStore = useUsersStore();

			await usersStore.fetchUsers();

			expect(getUsers).not.toHaveBeenCalled();
		});

		it('fetches when the injected permission check allows listing users', async () => {
			const usersStore = useUsersStore();
			usersStore.setPermissionsResolvers({ listUsers: () => true });
			getUsers.mockResolvedValueOnce({ count: 0, items: [] });

			await usersStore.fetchUsers();

			expect(getUsers).toHaveBeenCalled();
		});
	});
});
