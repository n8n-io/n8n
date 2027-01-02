import type { LoginRequestDto } from '@n8n/api-types';
import { ResolveSignupTokenQueryDto, SSO_LOGIN_REQUIRED_ERROR_CODE } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, PostHogClient } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import type { AuthenticatedRequest, User } from '@n8n/db';
import {
	Person,
	PersonRepository,
	ServiceAccount,
	ServiceAccountDetails,
	UserRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { AuthHandlerRegistry } from '@/auth/auth-handler.registry';
import { AuthService } from '@/auth/auth.service';
import type { EmailAuthHandler } from '@/auth/handlers/email.auth-handler';
import config from '@/config';
import { RESPONSE_ERROR_MESSAGES } from '@/constants';
import { AuthError, BadRequestError, ForbiddenError } from '@n8n/errors';
import { License } from '@/license';
import { MfaService } from '@/mfa/mfa.service';
import { LdapService } from '@/modules/ldap.ee/ldap.service.ee';
import type { AuthlessRequest } from '@/requests';
import { UserService } from '@/services/user.service';
import * as ssoHelpers from '@/sso.ee/sso-helpers';

import { AuthController } from '../auth.controller';

describe('AuthController', () => {
	mockInstance(Logger);
	mockInstance(EventService);
	mockInstance(AuthService);
	const mfaService = mockInstance(MfaService);
	mockInstance(UserService);
	mockInstance(UserRepository);
	mockInstance(PersonRepository);
	mockInstance(PostHogClient);
	mockInstance(License);
	const ldapService = mockInstance(LdapService);
	const authHandlerRegistry = mockInstance(AuthHandlerRegistry);
	const emailAuthHandler = mock<EmailAuthHandler>();
	const controller = Container.get(AuthController);
	const userService = vi.mocked(Container.get(UserService));
	const authService = Container.get(AuthService);
	const eventsService = Container.get(EventService);
	const postHog = Container.get(PostHogClient);

	it('loads the signed-in user with their avatar choices', async () => {
		const member = mock<Person>({ id: 'member' });
		userService.findUserWithAuthIdentities.mockResolvedValueOnce(member);

		await controller.currentUser(mock<AuthenticatedRequest>({ user: member }));

		expect(userService.toPublic).toHaveBeenCalledWith(
			member,
			expect.objectContaining({ viewerId: member.id }),
		);
	});

	describe('login', () => {
		beforeEach(() => {
			vi.resetAllMocks();
			// Setup auth handler registry to return handlers
			authHandlerRegistry.get.mockImplementation((method: string) => {
				if (method === 'ldap') {
					return ldapService;
				}
				if (method === 'email') {
					return emailAuthHandler;
				}
				return undefined;
			});
		});

		it('should not validate email in "emailOrLdapLoginId" if LDAP is enabled', async () => {
			// Arrange

			const browserId = '1';

			const member = mock<Person>({
				id: '123',
				role: { slug: 'global:member' },
				mfaEnabled: false,
			});

			const body = mock<LoginRequestDto>({
				emailOrLdapLoginId: 'non email',
				password: 'password',
			});

			const req = mock<AuthenticatedRequest>({
				user: member,
				body,
				browserId,
			});

			const res = mock<Response>();

			emailAuthHandler.handleLogin.mockResolvedValue(member);

			ldapService.handleLogin.mockResolvedValue(member);

			config.set('userManagement.authenticationMethod', 'ldap');

			// Act

			await controller.login(req, res, body);

			// Assert

			expect(emailAuthHandler.handleLogin).toHaveBeenCalledWith(
				body.emailOrLdapLoginId,
				body.password,
			);

			expect(ldapService.handleLogin).toHaveBeenCalledWith(body.emailOrLdapLoginId, body.password);

			expect(authService.issueCookie).toHaveBeenCalledWith(res, member, false, browserId);
			expect(eventsService.emit).toHaveBeenCalledWith('user-logged-in', {
				user: member,
				authenticationMethod: 'ldap',
				usedMfa: false,
			});

			expect(userService.toPublic).toHaveBeenCalledWith(member, {
				viewerId: member.id,
				mfaAuthenticated: false,
				posthog: postHog,
				withScopes: true,
			});
		});

		it('should not allow members to login with email if "OIDC" is the authentication method', async () => {
			const member = mock<Person>({
				id: '123',
				role: { slug: 'global:member' },
				mfaEnabled: false,
			});

			const body = mock<LoginRequestDto>({
				emailOrLdapLoginId: 'user@example.com',
				password: 'password',
			});

			const req = mock<AuthenticatedRequest>({
				user: member,
				body,
				browserId: '1',
			});

			const res = mock<Response>();

			emailAuthHandler.handleLogin.mockResolvedValue(member);
			config.set('userManagement.authenticationMethod', 'oidc');

			// Act

			const execution = controller.login(req, res, body);
			await expect(execution).rejects.toThrow(AuthError);
			await expect(execution).rejects.toThrow('SSO is enabled, please log in with SSO');
			await expect(execution).rejects.toMatchObject({
				errorCode: SSO_LOGIN_REQUIRED_ERROR_CODE,
			});

			// Assert

			expect(emailAuthHandler.handleLogin).toHaveBeenCalledWith(
				body.emailOrLdapLoginId,
				body.password,
			);
			expect(authService.issueCookie).not.toHaveBeenCalled();
			expect(eventsService.emit).toHaveBeenCalledWith('user-login-failed', {
				authenticationMethod: 'email',
				userEmail: body.emailOrLdapLoginId,
				reason: 'SSO is enabled, please log in with SSO',
				reasonCode: 'sso_login_required',
			});
		});

		it('should emit login failed event on invalid password if SSO is enabled', async () => {
			const body = mock<LoginRequestDto>({
				emailOrLdapLoginId: 'user@example.com',
				password: 'wrong-password',
			});

			const req = mock<AuthenticatedRequest>({
				body,
			});
			const res = mock<Response>();

			emailAuthHandler.handleLogin.mockResolvedValue(undefined);
			config.set('userManagement.authenticationMethod', 'oidc');

			const execution = controller.login(req, res, body);
			await expect(execution).rejects.toThrow(AuthError);
			await expect(execution).rejects.toThrow('SSO is enabled, please log in with SSO');
			await expect(execution).rejects.toMatchObject({
				errorCode: SSO_LOGIN_REQUIRED_ERROR_CODE,
			});

			expect(eventsService.emit).toHaveBeenCalledWith('user-login-failed', {
				authenticationMethod: 'email',
				userEmail: body.emailOrLdapLoginId,
				reason: 'SSO is enabled, please log in with SSO',
				reasonCode: 'sso_login_required',
			});
		});

		it('should report a sign-in with MFA as made with MFA', async () => {
			const member = mock<Person>({
				id: '123',
				email: 'user@example.com',
				role: { slug: 'global:member' },
				mfaEnabled: true,
			});
			const body = mock<LoginRequestDto>({
				emailOrLdapLoginId: 'user@example.com',
				password: 'password',
				mfaCode: '123456',
			});
			const req = mock<AuthenticatedRequest>({ body, browserId: '1' });
			const res = mock<Response>();

			emailAuthHandler.handleLogin.mockResolvedValue(member);
			config.set('userManagement.authenticationMethod', 'email');
			mfaService.validateMfa.mockResolvedValue(true);

			await controller.login(req, res, body);

			expect(authService.issueCookie).toHaveBeenCalledWith(res, member, true, '1');
			expect(eventsService.emit).toHaveBeenCalledWith('user-logged-in', {
				user: member,
				authenticationMethod: 'email',
				usedMfa: true,
			});
		});

		it('should emit login failed event when the MFA code is rejected', async () => {
			const member = mock<Person>({
				id: '123',
				email: 'user@example.com',
				role: { slug: 'global:member' },
				mfaEnabled: true,
			});
			const body = mock<LoginRequestDto>({
				emailOrLdapLoginId: 'user@example.com',
				password: 'password',
				mfaCode: '000000',
			});
			const req = mock<AuthenticatedRequest>({ body, browserId: '1' });
			const res = mock<Response>();

			emailAuthHandler.handleLogin.mockResolvedValue(member);
			config.set('userManagement.authenticationMethod', 'email');
			mfaService.validateMfa.mockResolvedValue(false);

			await expect(controller.login(req, res, body)).rejects.toThrow(
				'Invalid mfa token or recovery code',
			);

			expect(authService.issueCookie).not.toHaveBeenCalled();
			expect(eventsService.emit).toHaveBeenCalledWith('user-login-failed', {
				authenticationMethod: 'email',
				userEmail: 'user@example.com',
				reason: 'Invalid mfa token or recovery code',
				reasonCode: 'mfa_rejected',
			});
		});

		it('should allow owners to login with email if "OIDC" is the authentication method', async () => {
			config.set('userManagement.authenticationMethod', 'oidc');

			const member = mock<Person>({
				id: '123',
				role: { slug: 'global:owner' },
				mfaEnabled: false,
			});

			const body = mock<LoginRequestDto>({
				emailOrLdapLoginId: 'user@example.com',
				password: 'password',
			});

			const req = mock<AuthenticatedRequest>({
				user: member,
				body,
				browserId: '1',
			});

			const res = mock<Response>();

			emailAuthHandler.handleLogin.mockResolvedValue(member); // Act

			await controller.login(req, res, body);

			// Assert

			expect(emailAuthHandler.handleLogin).toHaveBeenCalledWith(
				body.emailOrLdapLoginId,
				body.password,
			);
			expect(authService.issueCookie).toHaveBeenCalledWith(res, member, false, '1');
		});
	});

	describe('resolveSignupToken', () => {
		const logger: Logger = mockInstance(Logger);
		const mfaService: MfaService = mockInstance(MfaService);
		const authService: AuthService = mockInstance(AuthService);
		const userService: UserService = mockInstance(UserService);
		const license: License = mockInstance(License);
		const userRepository: UserRepository = mockInstance(UserRepository);
		const personRepository: PersonRepository = mockInstance(PersonRepository);
		const postHog: PostHogClient = mockInstance(PostHogClient);
		const eventService: EventService = mockInstance(EventService);

		it('throws a BadRequestError if SSO is enabled', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(true);
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			const payload = new ResolveSignupTokenQueryDto({
				token,
			});

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow(
				'Invite links are not supported on this system, please use single sign on instead.',
			);
		});

		it('throws a BadRequestError if the inviter and the invitee are the same', async () => {
			vi.mocked(personRepository.findByIdWithRole).mockClear();
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(true);
			const id = uuidv4();
			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId: id,
				inviteeId: id,
			});

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);
			const payload = new ResolveSignupTokenQueryDto({ token: 'valid-jwt-token' });

			const promise = authController.resolveSignupToken(
				mock<AuthlessRequest>({ body: payload }),
				mock<Response>(),
				payload,
			);

			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid invite URL');
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
		});

		it('throws a ForbiddenError if the users quota is reached', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const id = uuidv4();
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			const payload = new ResolveSignupTokenQueryDto({
				token,
			});

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId: uuidv4(),
				inviteeId: id,
			});
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(false);

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(ForbiddenError);
			await expect(promise).rejects.toThrow(RESPONSE_ERROR_MESSAGES.USERS_QUOTA_REACHED);
		});

		it('throws a BadRequestError if the users are not found', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const id = uuidv4();
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			const payload = new ResolveSignupTokenQueryDto({
				token,
			});

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId: uuidv4(),
				inviteeId: id,
			});
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(true);
			vi.mocked(userRepository.findByIdWithRole).mockResolvedValue(null);
			vi.mocked(personRepository.findByIdWithRole).mockResolvedValue(null);

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid invite URL');
		});

		it('throws a BadRequestError if the invitee already has a password', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const id = uuidv4();
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			const payload = new ResolveSignupTokenQueryDto({
				token,
			});

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId: uuidv4(),
				inviteeId: id,
			});
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(true);
			vi.mocked(userRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id,
					password: 'Password123!',
				}),
			);
			vi.mocked(personRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id,
					password: 'Password123!',
				}),
			);

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow(
				'The invitation was likely either deleted or already claimed',
			);
		});

		it('throws a BadRequestError if the inviter does not exist or is not set up', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const id = uuidv4();
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			const payload = new ResolveSignupTokenQueryDto({
				token,
			});

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId: uuidv4(),
				inviteeId: id,
			});
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(true);
			vi.mocked(userRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id,
					email: undefined,
					password: null,
				}),
			);
			vi.mocked(personRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id,
					email: undefined,
					password: null,
				}),
			);

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid request');
		});

		it('returns the inviter if the invitation is valid', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const id = uuidv4();
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			const payload = new ResolveSignupTokenQueryDto({
				token,
			});

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId: uuidv4(),
				inviteeId: id,
			});
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(true);
			vi.mocked(userRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id,
					email: 'inviter@example.com',
					firstName: 'Inviter first name',
					lastName: 'Inviter last name',
					password: null,
				}),
			);
			vi.mocked(personRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id,
					email: 'inviter@example.com',
					firstName: 'Inviter first name',
					lastName: 'Inviter last name',
					password: null,
				}),
			);

			await expect(authController.resolveSignupToken(req, res, payload)).resolves.toEqual({
				inviter: {
					firstName: 'Inviter first name',
					lastName: 'Inviter last name',
				},
			});
		});

		it('validates JWT token and returns inviter if token is valid', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const inviterId = uuidv4();
			const inviteeId = uuidv4();
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			// Use type assertion to bypass zod-class validation for all-optional schemas
			// Validation is handled in the service layer
			const payload = { token } as ResolveSignupTokenQueryDto;

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId,
				inviteeId,
			});
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(true);
			vi.mocked(userRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id: inviterId,
					email: 'inviter@example.com',
					firstName: 'Inviter first name',
					lastName: 'Inviter last name',
					password: null,
				}),
			);
			vi.mocked(personRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), {
					id: inviteeId,
					email: 'invitee@example.com',
					firstName: 'Invitee first name',
					lastName: 'Invitee last name',
					password: null,
				}),
			);

			await expect(authController.resolveSignupToken(req, res, payload)).resolves.toEqual({
				inviter: {
					firstName: 'Inviter first name',
					lastName: 'Inviter last name',
				},
			});

			expect(userService.getInvitationIdsFromPayload).toHaveBeenCalledWith(token);
		});

		it('throws BadRequestError if JWT token is invalid', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const token = 'invalid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			// Use type assertion to bypass zod-class validation for all-optional schemas
			// Validation is handled in the service layer
			const payload = { token } as ResolveSignupTokenQueryDto;

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockRejectedValue(
				new BadRequestError('Invalid invite URL'),
			);

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid invite URL');
		});

		it('throws BadRequestError if JWT token payload is missing inviterId or inviteeId', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const token = 'valid-jwt-token';

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			// Use type assertion to bypass zod-class validation for all-optional schemas
			// Validation is handled in the service layer
			const payload = { token } as ResolveSignupTokenQueryDto;

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			vi.mocked(userService.getInvitationIdsFromPayload).mockRejectedValue(
				new BadRequestError('Invalid invite URL'),
			);

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid invite URL');
		});

		it('throws BadRequestError if token is missing', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);

			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);

			// Create empty payload to test validation when token is missing
			// Use type assertion to bypass zod-class validation for all-optional schemas
			// Validation is handled in the service layer
			const payload = {} as ResolveSignupTokenQueryDto;

			const req = mock<AuthlessRequest>({
				body: payload,
			});
			const res = mock<Response>();

			const promise = authController.resolveSignupToken(req, res, payload);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Token is required');
		});

		it('lets a service account invite and returns its name as the inviter', async () => {
			vi.spyOn(ssoHelpers, 'isSsoCurrentAuthenticationMethod').mockReturnValue(false);
			const inviteeId = uuidv4();
			const authController = new AuthController(
				logger,
				authService,
				mfaService,
				userService,
				license,
				userRepository,
				personRepository,
				eventService,
				authHandlerRegistry,
				postHog,
			);
			vi.mocked(userService.getInvitationIdsFromPayload).mockResolvedValue({
				inviterId: 'sa-1',
				inviteeId,
			});
			vi.mocked(license.isWithinUsersLimit).mockReturnValue(true);
			vi.mocked(userRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new ServiceAccount(), {
					id: 'sa-1',
					details: Object.assign(new ServiceAccountDetails(), { name: 'Deploy bot' }),
				}),
			);
			vi.mocked(personRepository.findByIdWithRole).mockResolvedValue(
				Object.assign(new Person(), { id: inviteeId, password: null }),
			);
			const payload = new ResolveSignupTokenQueryDto({ token: 'valid-jwt-token' });

			const result = await authController.resolveSignupToken(
				mock<AuthlessRequest>({ body: payload }),
				mock<Response>(),
				payload,
			);

			expect(result).toEqual({ inviter: { firstName: 'Deploy bot', lastName: null } });
		});
	});

	describe('logout', () => {
		beforeEach(() => {
			vi.resetAllMocks();
		});

		it('should end the session and emit `user-logged-out` once', async () => {
			const user = mock<User>({ id: '123' });
			const req = mock<AuthenticatedRequest>({ user });
			const res = mock<Response>();

			const result = await controller.logout(req, res);

			expect(authService.invalidateToken).toHaveBeenCalledWith(req);
			expect(authService.clearCookie).toHaveBeenCalledWith(res);
			expect(eventsService.emit).toHaveBeenCalledTimes(1);
			expect(eventsService.emit).toHaveBeenCalledWith('user-logged-out', { user });
			expect(result).toEqual({ loggedOut: true });
		});
	});
});
