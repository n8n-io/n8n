import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { registerToastNotifier } from '@/app/init/toastNotifier';
import { setNotify, useToast } from '@n8n/composables/useToast';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { useRouter, useRoute } from 'vue-router';
import type { NavigationFailure } from 'vue-router';
import SigninView from './SigninView.vue';
import { useUsersStore } from '@n8n/stores/users.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useNotificationsStore } from '@n8n/stores/notifications.store';
import { useSSOStore } from '@/features/settings/sso/sso.store';
import { VIEWS } from '@n8n/frontend-constants/views';
import { SSO_LOGIN_REQUIRED_ERROR_CODE } from '@n8n/api-types';
import { MFA_AUTHENTICATION_REQUIRED_ERROR_CODE } from '@/app/constants';

vi.mock('vue-router', () => {
	const push = vi.fn();
	return {
		useRouter: () => ({
			push,
		}),
		useRoute: vi.fn().mockReturnValue({
			query: {
				redirect: '/home/workflows',
			},
		}),
		RouterLink: {
			template: '<a><slot /></a>',
		},
	};
});

vi.mock('@n8n/composables/useTelemetry', () => {
	const track = vi.fn();
	return {
		useTelemetry: () => ({
			track,
		}),
	};
});

const showMessage = vi.fn();
const showError = vi.fn();
const clearAllStickyNotifications = vi.fn();

vi.mock('@n8n/composables/useToast', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/composables/useToast')>();
	return {
		...actual,
		useToast: () => {
			const toast = actual.useToast();
			return {
				...toast,
				showMessage: (...args: Parameters<typeof toast.showMessage>) => {
					showMessage(...args);
					return toast.showMessage(...args);
				},
				showError: (...args: Parameters<typeof toast.showError>) => {
					showError(...args);
					return toast.showError(...args);
				},
				clearAllStickyNotifications: () => {
					clearAllStickyNotifications();
					return toast.clearAllStickyNotifications();
				},
			};
		},
	};
});

setNotify(() => undefined);

const renderComponent = createComponentRenderer(SigninView);

let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;
let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
let notificationsStore: ReturnType<typeof mockedStore<typeof useNotificationsStore>>;
let ssoStore: ReturnType<typeof mockedStore<typeof useSSOStore>>;

let router: ReturnType<typeof useRouter>;
let telemetry: ReturnType<typeof useTelemetry>;

describe('SigninView', () => {
	const signInWithValidUser = async () => {
		settingsStore.isCloudDeployment = false;
		settingsStore.activeModules = [];
		usersStore.loginWithCreds.mockResolvedValueOnce();

		const { getByRole, queryByTestId, container } = renderComponent();
		const emailInput = container.querySelector('input[type="email"]');
		const passwordInput = container.querySelector('input[type="password"]');
		const submitButton = getByRole('button', { name: 'Sign in' });

		if (!emailInput || !passwordInput) {
			throw new Error('Inputs not found');
		}

		expect(queryByTestId('mfa-login-form')).not.toBeInTheDocument();

		expect(emailInput).toBeVisible();
		expect(passwordInput).toBeVisible();

		// TODO: Remove manual tabbing when the following issue is fixed (it should fail the test anyway)
		// https://github.com/testing-library/vue-testing-library/issues/317
		await userEvent.tab();
		expect(document.activeElement).toBe(emailInput);

		await userEvent.type(emailInput, 'test@n8n.io');
		await userEvent.type(passwordInput, 'password');

		await userEvent.click(submitButton);
	};

	beforeEach(() => {
		createTestingPinia();
		usersStore = mockedStore(useUsersStore);
		settingsStore = mockedStore(useSettingsStore);
		notificationsStore = mockedStore(useNotificationsStore);
		ssoStore = mockedStore(useSSOStore);

		router = useRouter();
		telemetry = useTelemetry();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should not throw error when opened', () => {
		expect(() => renderComponent()).not.toThrow();
	});

	it('should show a session expired toast when the sessionExpired query parameter is set', () => {
		const route = useRoute();
		vi.spyOn(route, 'query', 'get').mockReturnValue({
			redirect: '/home/workflows',
			sessionExpired: 'true',
		});

		renderComponent();

		expect(showMessage).toHaveBeenCalledWith({
			title: 'Session expired',
			message: 'Your session has expired. Please log in again to continue using n8n.',
			type: 'info',
		});
		// Stepped around suppression to show this toast, then put it right back.
		expect(notificationsStore.setNotificationsSuppressed.mock.calls).toEqual([[false], [true]]);
	});

	it('should not show a session expired toast when the sessionExpired query parameter is absent', () => {
		renderComponent();

		expect(showMessage).not.toHaveBeenCalled();
	});

	it('should show a no-access toast when the SSO login was denied by role mapping', () => {
		const route = useRoute();
		vi.spyOn(route, 'query', 'get').mockReturnValue({
			ssoError: 'access-denied',
		});

		renderComponent();

		expect(showMessage).toHaveBeenCalledWith({
			title: "You don't have access to n8n",
			message:
				'Your role or permissions do not currently give you access to n8n. Please speak to your administrator if you think this is incorrect.',
			type: 'error',
			duration: 0,
		});
		expect(notificationsStore.setNotificationsSuppressed.mock.calls).toEqual([[false], [true]]);
	});

	it('should show an error toast when the SSO login failed', () => {
		const route = useRoute();
		vi.spyOn(route, 'query', 'get').mockReturnValue({
			ssoError: 'login-failed',
		});

		renderComponent();

		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'error', duration: 0 }),
		);
		expect(notificationsStore.setNotificationsSuppressed.mock.calls).toEqual([[false], [true]]);
	});

	it('should not render the SSO card when SSO is not the login method', () => {
		const { queryByTestId, getByTestId } = renderComponent();

		expect(getByTestId('auth-form')).toBeInTheDocument();
		expect(queryByTestId('sso-signin-card')).not.toBeInTheDocument();
	});

	it('should show and submit email/password form (happy path)', async () => {
		await signInWithValidUser();

		expect(usersStore.loginWithCreds).toHaveBeenCalledWith({
			emailOrLdapLoginId: 'test@n8n.io',
			password: 'password',
			mfaCode: undefined,
			mfaRecoveryCode: undefined,
		});

		expect(telemetry.track).toHaveBeenCalledWith('User attempted to login', {
			result: 'success',
		});

		expect(router.push).toHaveBeenCalledWith('/home/workflows');
	});

	it('should unsuppress notifications as soon as a login attempt is submitted', async () => {
		await signInWithValidUser();

		expect(notificationsStore.setNotificationsSuppressed).toHaveBeenCalledWith(false);
	});

	it('should unsuppress notifications when leaving via a route other than a login attempt', () => {
		const { unmount } = renderComponent();

		unmount();

		expect(notificationsStore.setNotificationsSuppressed).toHaveBeenCalledWith(false);
	});

	describe('when the account uses MFA', () => {
		const mfaRequiredError = Object.assign(new Error('MFA required'), {
			errorCode: MFA_AUTHENTICATION_REQUIRED_ERROR_CODE,
		});

		const openMfaForm = async () => {
			settingsStore.isCloudDeployment = false;
			settingsStore.activeModules = [];

			const rendered = renderComponent();
			const emailInput = rendered.container.querySelector('input[type="email"]');
			const passwordInput = rendered.container.querySelector('input[type="password"]');
			if (!emailInput || !passwordInput) {
				throw new Error('Inputs not found');
			}

			await userEvent.type(emailInput, 'test@n8n.io');
			await userEvent.type(passwordInput, 'password');
			await userEvent.click(rendered.getByRole('button', { name: 'Sign in' }));
			await rendered.findByTestId('mfa-login-form');

			return {
				...rendered,
				codeInput: rendered.getByRole('textbox', { name: 'Two-factor code' }),
				continueButton: rendered.getByRole('button', { name: 'Continue' }),
			};
		};

		it('should keep the MFA form busy while the code is verified, and free it when the code is rejected', async () => {
			let rejectCode!: (reason: Error) => void;
			usersStore.loginWithCreds.mockRejectedValueOnce(mfaRequiredError).mockImplementationOnce(
				async () =>
					await new Promise<void>((_, reject) => {
						rejectCode = reject;
					}),
			);

			const { codeInput, continueButton, getByText } = await openMfaForm();

			expect(codeInput).toBeEnabled();
			expect(continueButton).not.toHaveAttribute('aria-busy');

			await userEvent.type(codeInput, '123456');

			expect(usersStore.loginWithCreds).toHaveBeenLastCalledWith(
				expect.objectContaining({ mfaCode: '123456' }),
			);
			expect(codeInput).toBeDisabled();
			expect(continueButton).toHaveAttribute('aria-busy', 'true');

			rejectCode(new Error('Invalid two-factor code.'));

			await waitFor(() => expect(codeInput).toBeEnabled());
			expect(continueButton).not.toHaveAttribute('aria-busy');
			expect(getByText('This code is invalid, try again or')).toBeVisible();
		});

		it('should keep the MFA form busy after a valid code until the next page opens', async () => {
			usersStore.loginWithCreds.mockRejectedValueOnce(mfaRequiredError).mockResolvedValueOnce();

			const { codeInput, continueButton } = await openMfaForm();
			await userEvent.type(codeInput, '123456');

			await waitFor(() => expect(router.push).toHaveBeenCalledWith('/home/workflows'));
			expect(codeInput).toBeDisabled();
			expect(continueButton).toHaveAttribute('aria-busy', 'true');
		});

		it('should free the MFA form when the next page does not open', async () => {
			usersStore.loginWithCreds.mockRejectedValueOnce(mfaRequiredError).mockResolvedValueOnce();
			vi.mocked(router.push).mockResolvedValueOnce(
				Object.assign(new Error('Navigation aborted'), { type: 4 }) as NavigationFailure,
			);

			const { codeInput, continueButton } = await openMfaForm();
			await userEvent.type(codeInput, '123456');

			await waitFor(() => expect(codeInput).toBeEnabled());
			expect(router.push).toHaveBeenCalledWith('/home/workflows');
			expect(continueButton).not.toHaveAttribute('aria-busy');
		});

		it('should free the MFA form without a sign-in error when the next page does not load', async () => {
			usersStore.loginWithCreds.mockRejectedValueOnce(mfaRequiredError).mockResolvedValueOnce();
			vi.mocked(router.push).mockRejectedValueOnce(
				new Error('Failed to fetch dynamically imported module'),
			);

			const { codeInput, continueButton, queryByText } = await openMfaForm();
			await userEvent.type(codeInput, '123456');

			await waitFor(() => expect(codeInput).toBeEnabled());
			expect(continueButton).not.toHaveAttribute('aria-busy');
			expect(queryByText('This code is invalid, try again or')).not.toBeInTheDocument();
			expect(telemetry.track).toHaveBeenCalledWith('User attempted to login', {
				result: 'mfa_success',
			});
			expect(telemetry.track).not.toHaveBeenCalledWith('User attempted to login', {
				result: 'mfa_token_rejected',
			});
		});
	});

	describe('when redirect query parameter is set', () => {
		const ORIGIN_URL = 'https://n8n.local';
		let route: ReturnType<typeof useRoute>;

		beforeEach(() => {
			route = useRoute();
			global.window = Object.create(window);

			Object.defineProperty(window, 'location', {
				value: {
					href: '',
					origin: ORIGIN_URL,
				},
				writable: true,
			});
		});

		it('should redirect to homepage with router if redirect url does not contain the origin domain', async () => {
			vi.spyOn(route, 'query', 'get').mockReturnValue({
				redirect: 'https://n8n.local.evil.com',
			});

			const hrefSpy = vi.spyOn(window.location, 'href', 'set');

			await signInWithValidUser();

			expect(hrefSpy).not.toHaveBeenCalled();
			expect(router.push).toHaveBeenCalledWith({ name: VIEWS.HOMEPAGE });
		});

		it('should redirect to homepage with router if redirect url does not contain a valid URL', async () => {
			vi.spyOn(route, 'query', 'get').mockReturnValue({
				redirect: 'not-a-valid-url',
			});

			const hrefSpy = vi.spyOn(window.location, 'href', 'set');

			await signInWithValidUser();

			expect(hrefSpy).not.toHaveBeenCalled();
			expect(router.push).toHaveBeenCalledWith({ name: VIEWS.HOMEPAGE });
		});

		it('should redirect to given route if redirect url contains the origin domain', async () => {
			const validRedirectUrl = 'https://n8n.local/valid-redirect';
			vi.spyOn(route, 'query', 'get').mockReturnValue({
				redirect: validRedirectUrl,
			});

			const hrefSpy = vi.spyOn(window.location, 'href', 'set');

			await signInWithValidUser();

			expect(hrefSpy).toHaveBeenCalledWith(validRedirectUrl);
			expect(router.push).not.toHaveBeenCalled();
		});

		it('should redirect with router to given route if redirect url is a local path', async () => {
			const validLocalRedirectUrl = '/valid-redirect';
			vi.spyOn(route, 'query', 'get').mockReturnValue({
				redirect: validLocalRedirectUrl,
			});

			const hrefSpy = vi.spyOn(window.location, 'href', 'set');

			await signInWithValidUser();

			expect(hrefSpy).not.toHaveBeenCalled();
			expect(router.push).toHaveBeenCalledWith(validLocalRedirectUrl);
		});

		it('should decode a percent-encoded local path before redirecting', async () => {
			vi.spyOn(route, 'query', 'get').mockReturnValue({
				redirect: '%2Fhome%2Fcredentials',
			});

			const hrefSpy = vi.spyOn(window.location, 'href', 'set');

			await signInWithValidUser();

			expect(hrefSpy).not.toHaveBeenCalled();
			expect(router.push).toHaveBeenCalledWith('/home/credentials');
		});

		it('should redirect to homepage with router if redirect url is empty', async () => {
			vi.spyOn(route, 'query', 'get').mockReturnValue({
				redirect: '',
			});

			const hrefSpy = vi.spyOn(window.location, 'href', 'set');

			await signInWithValidUser();

			expect(hrefSpy).not.toHaveBeenCalled();
			expect(router.push).toHaveBeenCalledWith({ name: VIEWS.HOMEPAGE });
		});
	});

	describe('when SSO is the active login method', () => {
		let route: ReturnType<typeof useRoute>;

		const getEmailInput = (container: Element) => container.querySelector('input[type="email"]');

		const submitPasswordLogin = async (
			container: Element,
			getByRole: ReturnType<typeof renderComponent>['getByRole'],
		) => {
			const emailInput = getEmailInput(container);
			const passwordInput = container.querySelector('input[type="password"]');
			if (!emailInput || !passwordInput) {
				throw new Error('Inputs not found');
			}

			await userEvent.type(emailInput, 'member@n8n.io');
			await userEvent.type(passwordInput, 'password');
			await userEvent.click(getByRole('button', { name: 'Sign in' }));
		};

		beforeEach(() => {
			route = useRoute();
			ssoStore.showSsoLoginButton = true;
			settingsStore.isCloudDeployment = false;
			settingsStore.activeModules = [];

			Object.defineProperty(window, 'location', {
				value: { href: '', origin: 'https://n8n.local' },
				writable: true,
			});
		});

		it('should lead with the SSO button and keep the password form collapsed', () => {
			const { getByTestId, getByRole, queryByTestId, container } = renderComponent();

			expect(getByTestId('sso-signin-card')).toBeInTheDocument();
			expect(queryByTestId('auth-form')).not.toBeInTheDocument();
			expect(getByRole('button', { name: 'Continue with SSO' })).toBeVisible();
			expect(getEmailInput(container)).not.toBeVisible();
		});

		it('should reveal the password form when internalAuth=true is in the URL', () => {
			vi.spyOn(route, 'query', 'get').mockReturnValue({ internalAuth: 'true' });

			const { container } = renderComponent();

			expect(getEmailInput(container)).toBeVisible();
		});

		it('should redirect to the SSO login URL for the requested destination', async () => {
			ssoStore.getSsoLoginUrl.mockResolvedValue('https://idp.example.com/saml');
			const hrefSpy = vi.spyOn(window.location, 'href', 'set');

			const { getByRole } = renderComponent();
			await userEvent.click(getByRole('button', { name: 'Continue with SSO' }));

			expect(ssoStore.getSsoLoginUrl).toHaveBeenCalledWith('/home/workflows');
			expect(hrefSpy).toHaveBeenCalledWith('https://idp.example.com/saml');
		});

		it.each([
			['%2Fhome%2Fcredentials', '/home/credentials'],
			['%2Foauth%2Fconsent', '/oauth/consent'],
		])(
			'should request the SSO login URL with the decoded destination for %s',
			async (redirect, destination) => {
				vi.spyOn(route, 'query', 'get').mockReturnValue({ redirect });
				ssoStore.getSsoLoginUrl.mockResolvedValue('https://idp.example.com/oidc');

				const { getByRole } = renderComponent();
				await userEvent.click(getByRole('button', { name: 'Continue with SSO' }));

				expect(ssoStore.getSsoLoginUrl).toHaveBeenCalledWith(destination);
			},
		);

		it('should show a toast when the SSO login URL cannot be resolved', async () => {
			ssoStore.getSsoLoginUrl.mockRejectedValue(new Error('SAML is not configured'));

			const { getByRole } = renderComponent();
			await userEvent.click(getByRole('button', { name: 'Continue with SSO' }));

			// Lifted so the error is not swallowed after a session-expiry redirect.
			expect(notificationsStore.setNotificationsSuppressed).toHaveBeenCalledWith(false);
			expect(showError).toHaveBeenCalledWith(expect.any(Error), 'Problem logging in');
		});

		it('should show an inline callout instead of a toast when password sign-in requires SSO', async () => {
			vi.spyOn(route, 'query', 'get').mockReturnValue({ internalAuth: 'true' });
			usersStore.loginWithCreds.mockRejectedValueOnce(
				Object.assign(new Error('SSO is enabled, please log in with SSO'), {
					errorCode: SSO_LOGIN_REQUIRED_ERROR_CODE,
				}),
			);

			const { getByRole, getByTestId, queryByTestId, container } = renderComponent();
			expect(queryByTestId('sso-required-callout')).not.toBeInTheDocument();

			await submitPasswordLogin(container, getByRole);

			expect(getByTestId('sso-required-callout')).toBeVisible();
			expect(showError).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith('User attempted to login', {
				result: 'credentials_error',
			});
		});

		it('should still show a toast for other login errors', async () => {
			vi.spyOn(route, 'query', 'get').mockReturnValue({ internalAuth: 'true' });
			usersStore.loginWithCreds.mockRejectedValueOnce(
				Object.assign(new Error('Wrong username or password'), { errorCode: 401 }),
			);

			const { getByRole, queryByTestId, container } = renderComponent();

			await submitPasswordLogin(container, getByRole);

			expect(queryByTestId('sso-required-callout')).not.toBeInTheDocument();
			expect(showError).toHaveBeenCalledWith(expect.any(Error), 'Problem logging in');
		});
	});

	describe('error notifications on repeated sign-in failures', () => {
		const fillCredentials = async (container: Element) => {
			const emailInput = container.querySelector('input[type="email"]');
			const passwordInput = container.querySelector('input[type="password"]');

			if (!emailInput || !passwordInput) {
				throw new Error('Inputs not found');
			}

			await userEvent.type(emailInput, 'test@n8n.io');
			await userEvent.type(passwordInput, 'wrong-password');
		};

		beforeEach(() => {
			settingsStore.isCloudDeployment = false;
			settingsStore.activeModules = [];

			const appEl = document.createElement('div');
			appEl.id = 'n8n-app';
			document.body.appendChild(appEl);

			registerToastNotifier();
		});

		afterEach(() => {
			useToast().clearAllStickyNotifications();
			document.getElementById('n8n-app')?.remove();
			setNotify(() => undefined);
		});

		it('should display an error notification when sign-in fails once', async () => {
			usersStore.loginWithCreds.mockRejectedValueOnce(
				new Error('Wrong username or password. Do you have caps lock on?'),
			);

			const { getByRole, container } = renderComponent();
			await fillCredentials(container);
			await userEvent.click(getByRole('button', { name: 'Sign in' }));

			await waitFor(() => {
				const alerts = screen.getAllByRole('alert');
				expect(alerts).toHaveLength(1);
				expect(alerts[0]).toHaveTextContent('Problem logging in');
				expect(alerts[0]).toHaveTextContent(
					'Wrong username or password. Do you have caps lock on?',
				);
			});
		});

		it('should clear earlier error notifications instead of stacking them on repeated failed sign-in attempts', async () => {
			usersStore.loginWithCreds
				.mockRejectedValueOnce(new Error('Wrong username or password. Do you have caps lock on?'))
				.mockRejectedValueOnce(new Error('Wrong username or password. Do you have caps lock on?'))
				.mockRejectedValueOnce(new Error('Request failed with status code 429'));

			const { getByRole, container } = renderComponent();
			await fillCredentials(container);
			const submitButton = getByRole('button', { name: 'Sign in' });

			await userEvent.click(submitButton);
			await waitFor(() => {
				expect(usersStore.loginWithCreds).toHaveBeenCalledTimes(1);
			});

			await userEvent.click(submitButton);
			await waitFor(() => {
				expect(usersStore.loginWithCreds).toHaveBeenCalledTimes(2);
			});

			await userEvent.click(submitButton);
			await waitFor(() => {
				expect(usersStore.loginWithCreds).toHaveBeenCalledTimes(3);
			});

			await waitFor(() => {
				const alerts = screen.getAllByRole('alert');
				expect(alerts).toHaveLength(1);
				expect(alerts[0]).toHaveTextContent('Problem logging in');
				expect(alerts[0]).toHaveTextContent('Request failed with status code 429');
			});
		});

		it('should clear earlier error notifications on repeated failed SSO sign-in attempts', async () => {
			ssoStore.showSsoLoginButton = true;
			ssoStore.getSsoLoginUrl
				.mockRejectedValueOnce(new Error('SAML is not configured'))
				.mockRejectedValueOnce(new Error('Request failed with status code 429'));

			const { getByRole } = renderComponent();
			const ssoButton = getByRole('button', { name: 'Continue with SSO' });

			await userEvent.click(ssoButton);
			await waitFor(() => {
				const alerts = screen.getAllByRole('alert');
				expect(alerts).toHaveLength(1);
				expect(alerts[0]).toHaveTextContent('SAML is not configured');
			});

			await userEvent.click(ssoButton);
			await waitFor(() => {
				const alerts = screen.getAllByRole('alert');
				expect(alerts).toHaveLength(1);
				expect(alerts[0]).toHaveTextContent('Problem logging in');
				expect(alerts[0]).toHaveTextContent('Request failed with status code 429');
			});
		});

		it('should clear an earlier error notification when a subsequent attempt moves to MFA', async () => {
			usersStore.loginWithCreds
				.mockRejectedValueOnce(new Error('Wrong username or password. Do you have caps lock on?'))
				.mockRejectedValueOnce(
					Object.assign(new Error('MFA required'), {
						errorCode: MFA_AUTHENTICATION_REQUIRED_ERROR_CODE,
					}),
				);

			const { getByRole, getByTestId, container } = renderComponent();
			await fillCredentials(container);
			const submitButton = getByRole('button', { name: 'Sign in' });

			await userEvent.click(submitButton);
			await waitFor(() => {
				expect(screen.getAllByRole('alert')).toHaveLength(1);
			});

			await userEvent.click(submitButton);
			await waitFor(() => {
				expect(getByTestId('mfa-login-form')).toBeInTheDocument();
				expect(screen.queryAllByRole('alert')).toHaveLength(0);
			});
		});

		it('should keep only the latest error notification when overlapping sign-in attempts fail', async () => {
			let rejectFirst!: (reason: Error) => void;
			let rejectSecond!: (reason: Error) => void;

			usersStore.loginWithCreds
				.mockImplementationOnce(
					async () =>
						await new Promise<void>((_, reject) => {
							rejectFirst = reject;
						}),
				)
				.mockImplementationOnce(
					async () =>
						await new Promise<void>((_, reject) => {
							rejectSecond = reject;
						}),
				);

			const { container } = renderComponent();
			await fillCredentials(container);
			const passwordInput = container.querySelector('input[type="password"]');
			if (!passwordInput) {
				throw new Error('Password input not found');
			}

			await userEvent.type(passwordInput, '{Enter}{Enter}');
			await waitFor(() => {
				expect(usersStore.loginWithCreds).toHaveBeenCalledTimes(2);
			});

			rejectFirst(new Error('Wrong username or password. Do you have caps lock on?'));
			await waitFor(() => {
				const alerts = screen.getAllByRole('alert');
				expect(alerts).toHaveLength(1);
				expect(alerts[0]).toHaveTextContent(
					'Wrong username or password. Do you have caps lock on?',
				);
			});

			rejectSecond(new Error('Request failed with status code 429'));
			await waitFor(() => {
				const alerts = screen.getAllByRole('alert');
				expect(alerts).toHaveLength(1);
				expect(alerts[0]).toHaveTextContent('Request failed with status code 429');
			});
		});
	});
});
