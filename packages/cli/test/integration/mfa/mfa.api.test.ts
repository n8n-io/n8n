import { randomValidPassword, uniqueId, testDb, mockInstance } from '@n8n/backend-test-utils';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { LICENSE_FEATURES } from '@n8n/constants';
import { Person, SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomString } from 'n8n-workflow';
import request from 'supertest';

import { AuthService } from '@/auth/auth.service';
import config from '@/config';
import { AUTH_COOKIE_NAME } from '@/constants';
import { BadRequestError } from '@n8n/errors';
import { ExternalHooks } from '@/external-hooks';
import { MFA_ENFORCE_SETTING } from '@/mfa/constants';
import { MFA_CACHE_KEY } from '@/mfa/mfa.service';
import { TOTPService } from '@/mfa/totp.service';
import { CacheService } from '@n8n/backend-services';

import { REST_PATH_SEGMENT } from '../shared/constants';
import { createOwner, createUser, createUserWithMfaEnabled } from '../shared/db/users';
import * as utils from '../shared/utils';

vi.mock('@/telemetry');

let owner: Person;

const externalHooks = mockInstance(ExternalHooks);

const testServer = utils.setupTestServer({
	endpointGroups: ['mfa', 'auth', 'me', 'passwordReset'],
	enabledFeatures: [LICENSE_FEATURES.MFA_ENFORCEMENT],
});

beforeEach(async () => {
	await testDb.truncate(['User']);

	owner = await createOwner();

	owner = await Container.get(DataSource).manager.findOneOrFail(Person, {
		where: { id: owner.id },
		relations: ['role'],
	});

	externalHooks.run.mockReset();

	config.set('userManagement.disabled', false);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('Enable MFA setup', () => {
	describe('Step one', () => {
		test('GET /qr should fail due to unauthenticated user', async () => {
			await testServer.authlessAgent.get('/mfa/qr').expect(401);
		});

		test('GET /qr should reuse secret and recovery codes until setup is complete', async () => {
			const firstCall = await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);

			const secondCall = await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);

			expect(firstCall.body.data.secret).toBe(secondCall.body.data.secret);
			expect(firstCall.body.data.recoveryCodes.join('')).toBe(
				secondCall.body.data.recoveryCodes.join(''),
			);

			const mfaCode = new TOTPService().generateTOTP(firstCall.body.data.secret);
			await testServer.authAgentFor(owner).post('/mfa/disable').send({ mfaCode }).expect(200);

			const thirdCall = await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);

			expect(firstCall.body.data.secret).not.toBe(thirdCall.body.data.secret);
			expect(firstCall.body.data.recoveryCodes.join('')).not.toBe(
				thirdCall.body.data.recoveryCodes.join(''),
			);
		});

		test('GET /qr should return qr, secret and recovery codes', async () => {
			const response = await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);

			const { data } = response.body;

			expect(data.secret).toBeDefined();
			expect(data.qrCode).toBeDefined();
			expect(data.recoveryCodes).toBeDefined();
			expect(data.recoveryCodes).not.toBeEmptyArray();
			expect(data.recoveryCodes.length).toBe(10);
		});
	});

	describe('Step two', () => {
		test('POST /verify should fail due to unauthenticated user', async () => {
			await testServer.authlessAgent.post('/mfa/verify').expect(401);
		});

		test('POST /verify should fail due to invalid MFA code', async () => {
			await testServer.authAgentFor(owner).post('/mfa/verify').send({ mfaCode: '123' }).expect(400);
		});

		test('POST /verify should fail due to missing mfaCode parameter', async () => {
			await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);
			await testServer.authAgentFor(owner).post('/mfa/verify').send({ mfaCode: '' }).expect(400);
		});

		test('POST /verify should validate MFA code', async () => {
			const response = await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);

			const { secret } = response.body.data;
			const mfaCode = new TOTPService().generateTOTP(secret);

			await testServer.authAgentFor(owner).post('/mfa/verify').send({ mfaCode }).expect(200);
		});
	});

	describe('Step three', () => {
		test('POST /enable should fail due to unauthenticated user', async () => {
			await testServer.authlessAgent.post('/mfa/enable').expect(401);
		});

		test('POST /verify should fail due to missing mfaCode parameter', async () => {
			await testServer.authAgentFor(owner).post('/mfa/verify').send({ mfaCode: '' }).expect(400);
		});

		test('POST /enable should fail due to invalid MFA code', async () => {
			await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);
			await testServer.authAgentFor(owner).post('/mfa/enable').send({ mfaCode: '123' }).expect(400);
		});

		test('POST /enable should fail due to empty secret and recovery codes', async () => {
			await testServer.authAgentFor(owner).post('/mfa/enable').expect(400);
		});

		test('POST /enable should enable MFA in account', async () => {
			const response = await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);

			const { secret } = response.body.data;
			const mfaCode = new TOTPService().generateTOTP(secret);

			await testServer.authAgentFor(owner).post('/mfa/verify').send({ mfaCode }).expect(200);
			await testServer.authAgentFor(owner).post('/mfa/enable').send({ mfaCode }).expect(200);

			const person = await Container.get(DataSource).manager.findOneOrFail(Person, {
				where: {},
			});

			expect(person.mfaEnabled).toBe(true);
			expect(person.mfaRecoveryCodes).toBeDefined();
			expect(person.mfaSecret).toBeDefined();
		});

		test('POST /enable should not enable MFA if pre check fails', async () => {
			// This test is to make sure owners verify their email before enabling MFA in cloud

			const response = await testServer.authAgentFor(owner).get('/mfa/qr').expect(200);

			const { secret } = response.body.data;
			const mfaCode = new TOTPService().generateTOTP(secret);

			await testServer.authAgentFor(owner).post('/mfa/verify').send({ mfaCode }).expect(200);

			externalHooks.run.mockRejectedValue(new BadRequestError('Error message'));

			await testServer.authAgentFor(owner).post('/mfa/enable').send({ mfaCode }).expect(400);

			const person = await Container.get(DataSource).manager.findOneOrFail(Person, {
				where: {},
			});

			expect(person.mfaEnabled).toBe(false);
		});
	});
});

describe('Disable MFA setup', () => {
	test('POST /disable should disable login with MFA', async () => {
		const { user, rawSecret } = await createUserWithMfaEnabled();
		const mfaCode = new TOTPService().generateTOTP(rawSecret);

		await testServer
			.authAgentFor(user)
			.post('/mfa/disable')
			.send({
				mfaCode,
			})
			.expect(200);

		const dbPerson = await Container.get(DataSource).manager.findOneOrFail(Person, {
			where: { id: user.id },
		});

		expect(dbPerson.mfaEnabled).toBe(false);
		expect(dbPerson.mfaSecret).toBe(null);
		expect(dbPerson.mfaRecoveryCodes.length).toBe(0);
	});

	test('POST /disable should fail if invalid MFA recovery code is given', async () => {
		const { user } = await createUserWithMfaEnabled();

		await testServer
			.authAgentFor(user)
			.post('/mfa/disable')
			.send({
				mfaRecoveryCode: 'invalid token',
			})
			.expect(403);
	});

	test('POST /disable should fail if invalid MFA code is given', async () => {
		const { user } = await createUserWithMfaEnabled();

		await testServer
			.authAgentFor(user)
			.post('/mfa/disable')
			.send({
				mfaCode: 'invalid token',
			})
			.expect(403);
	});

	test('POST /disable should fail if neither MFA code nor recovery code is sent', async () => {
		const { user } = await createUserWithMfaEnabled();

		await testServer.authAgentFor(user).post('/mfa/disable').send({ anotherParam: '' }).expect(400);
	});

	test('should keep a session issued before disabling MFA invalid after MFA is enabled again', async () => {
		const { user, rawSecret } = await createUserWithMfaEnabled();
		const earlierToken = Container.get(AuthService).issueJWT(user, true, 'test-browser-id');
		const getCurrentUser = async (token: string) =>
			await request(testServer.app)
				.get(`/${REST_PATH_SEGMENT}/login`)
				.set('Cookie', `${AUTH_COOKIE_NAME}=${token}`);

		expect((await getCurrentUser(earlierToken)).status).toBe(200);

		await testServer
			.authAgentFor(user)
			.post('/mfa/disable')
			.send({ mfaCode: new TOTPService().generateTOTP(rawSecret) })
			.expect(200);

		expect((await getCurrentUser(earlierToken)).status).toBe(401);

		const personWithoutMfa = await Container.get(DataSource).manager.findOneOrFail(Person, {
			where: { id: user.id },
		});
		const qrResponse = await testServer.authAgentFor(personWithoutMfa).get('/mfa/qr').expect(200);
		const mfaCode = new TOTPService().generateTOTP(qrResponse.body.data.secret);
		await testServer
			.authAgentFor(personWithoutMfa)
			.post('/mfa/verify')
			.send({ mfaCode })
			.expect(200);
		await testServer
			.authAgentFor(personWithoutMfa)
			.post('/mfa/enable')
			.send({ mfaCode })
			.expect(200);

		// Confirm the final rejection follows a real, different enrollment, not an MFA-less user.
		const personWithNewMfa = await Container.get(DataSource).manager.findOneOrFail(Person, {
			where: { id: user.id },
		});
		expect(personWithNewMfa.mfaEnabled).toBe(true);
		expect(personWithNewMfa.mfaSecret).not.toBe(user.mfaSecret);

		expect((await getCurrentUser(earlierToken)).status).toBe(401);
	});

	test('should keep a pre-MFA session invalid after disabling MFA enabled at generation 0', async () => {
		const { user, rawSecret } = await createUserWithMfaEnabled();
		expect(user.sessionGeneration).toBe(0);
		// Same hash as a session issued before the user enabled MFA.
		const preMfaToken = Container.get(AuthService).issueJWT(
			{ ...user, mfaEnabled: false } as Person,
			false,
			'test-browser-id',
		);
		const getCurrentUser = async (token: string) =>
			await request(testServer.app)
				.get(`/${REST_PATH_SEGMENT}/login`)
				.set('Cookie', `${AUTH_COOKIE_NAME}=${token}`);

		expect((await getCurrentUser(preMfaToken)).status).toBe(401);

		await testServer
			.authAgentFor(user)
			.post('/mfa/disable')
			.send({ mfaCode: new TOTPService().generateTOTP(rawSecret) })
			.expect(200);

		expect((await getCurrentUser(preMfaToken)).status).toBe(401);
	});

	test('should keep a session issued before enabling MFA invalid after disabling MFA with a TOTP code', async () => {
		const user = await createUser();
		const earlierToken = Container.get(AuthService).issueJWT(user, false, 'test-browser-id');
		const getCurrentUser = async (token: string) =>
			await request(testServer.app)
				.get(`/${REST_PATH_SEGMENT}/login`)
				.set('Cookie', `${AUTH_COOKIE_NAME}=${token}`);

		expect((await getCurrentUser(earlierToken)).status).toBe(200);

		const qrResponse = await testServer.authAgentFor(user).get('/mfa/qr').expect(200);
		const { secret } = qrResponse.body.data;
		const mfaCode = new TOTPService().generateTOTP(secret);

		await testServer.authAgentFor(user).post('/mfa/verify').send({ mfaCode }).expect(200);
		const enableResponse = await testServer
			.authAgentFor(user)
			.post('/mfa/enable')
			.send({ mfaCode })
			.expect(200);

		const mfaToken = utils.getAuthToken(enableResponse);
		expect(mfaToken).toBeDefined();
		expect((await getCurrentUser(mfaToken!)).status).toBe(200);
		expect((await getCurrentUser(earlierToken)).status).toBe(401);

		const disableResponse = await request(testServer.app)
			.post(`/${REST_PATH_SEGMENT}/mfa/disable`)
			.set('Cookie', `${AUTH_COOKIE_NAME}=${mfaToken}`)
			.send({ mfaCode: new TOTPService().generateTOTP(secret) })
			.expect(200);

		const postDisableToken = utils.getAuthToken(disableResponse);
		expect(postDisableToken).toBeDefined();
		expect((await getCurrentUser(postDisableToken!)).status).toBe(200);

		const personAfterDisable = await Container.get(DataSource).manager.findOneOrFail(Person, {
			where: { id: user.id },
		});
		expect(personAfterDisable.mfaEnabled).toBe(false);
		expect(personAfterDisable.mfaSecret).toBeNull();

		expect((await getCurrentUser(earlierToken)).status).toBe(401);
	});

	test('should keep a session issued before enabling MFA invalid after disabling MFA with a recovery code', async () => {
		const user = await createUser();
		const earlierToken = Container.get(AuthService).issueJWT(user, false, 'test-browser-id');
		const getCurrentUser = async (token: string) =>
			await request(testServer.app)
				.get(`/${REST_PATH_SEGMENT}/login`)
				.set('Cookie', `${AUTH_COOKIE_NAME}=${token}`);

		expect((await getCurrentUser(earlierToken)).status).toBe(200);

		const qrResponse = await testServer.authAgentFor(user).get('/mfa/qr').expect(200);
		const { secret, recoveryCodes } = qrResponse.body.data;
		const mfaCode = new TOTPService().generateTOTP(secret);

		await testServer.authAgentFor(user).post('/mfa/verify').send({ mfaCode }).expect(200);
		const enableResponse = await testServer
			.authAgentFor(user)
			.post('/mfa/enable')
			.send({ mfaCode })
			.expect(200);

		const mfaToken = utils.getAuthToken(enableResponse);
		expect(mfaToken).toBeDefined();
		expect((await getCurrentUser(mfaToken!)).status).toBe(200);
		expect((await getCurrentUser(earlierToken)).status).toBe(401);

		const disableResponse = await request(testServer.app)
			.post(`/${REST_PATH_SEGMENT}/mfa/disable`)
			.set('Cookie', `${AUTH_COOKIE_NAME}=${mfaToken}`)
			.send({ mfaRecoveryCode: recoveryCodes[0] })
			.expect(200);

		const postDisableToken = utils.getAuthToken(disableResponse);
		expect(postDisableToken).toBeDefined();
		expect((await getCurrentUser(postDisableToken!)).status).toBe(200);

		const personAfterDisable = await Container.get(DataSource).manager.findOneOrFail(Person, {
			where: { id: user.id },
		});
		expect(personAfterDisable.mfaEnabled).toBe(false);
		expect(personAfterDisable.mfaSecret).toBeNull();

		expect((await getCurrentUser(earlierToken)).status).toBe(401);
	});
});

describe('Change password with MFA enabled', () => {
	test('POST /change-password should fail due to missing MFA code', async () => {
		await createUserWithMfaEnabled();

		const newPassword = randomValidPassword();
		const resetPasswordToken = uniqueId();

		await testServer.authlessAgent
			.post('/change-password')
			.send({ password: newPassword, token: resetPasswordToken })
			.expect(404);
	});

	test('POST /change-password should fail due to invalid MFA code', async () => {
		await createUserWithMfaEnabled();

		const newPassword = randomValidPassword();
		const resetPasswordToken = uniqueId();

		await testServer.authlessAgent
			.post('/change-password')
			.send({
				password: newPassword,
				token: resetPasswordToken,
				mfaCode: randomString(10),
			})
			.expect(404);
	});

	test('POST /change-password should update password', async () => {
		const { user, rawSecret } = await createUserWithMfaEnabled();

		const newPassword = randomValidPassword();

		config.set('userManagement.jwtSecret', randomString(5, 10));

		const resetPasswordToken = Container.get(AuthService).generatePasswordResetToken(user);

		const mfaCode = new TOTPService().generateTOTP(rawSecret);

		await testServer.authlessAgent
			.post('/change-password')
			.send({
				password: newPassword,
				token: resetPasswordToken,
				mfaCode,
			})
			.expect(200);

		const loginResponse = await testServer
			.authAgentFor(user)
			.post('/login')
			.send({
				emailOrLdapLoginId: user.email,
				password: newPassword,
				mfaCode: new TOTPService().generateTOTP(rawSecret),
			})
			.expect(200);

		expect(loginResponse.body).toHaveProperty('data');
	});
});

describe('MFA before enable checks', () => {
	test('POST /can-enable should throw error if mfa.beforeSetup returns error', async () => {
		externalHooks.run.mockRejectedValue(new BadRequestError('Error message'));

		await testServer.authAgentFor(owner).post('/mfa/can-enable').expect(400);

		expect(externalHooks.run).toHaveBeenCalledWith('mfa.beforeSetup', [
			expect.objectContaining(owner),
		]);
	});

	test('POST /can-enable should not throw error if mfa.beforeSetup does not exist', async () => {
		externalHooks.run.mockResolvedValue(undefined);

		await testServer.authAgentFor(owner).post('/mfa/can-enable').expect(200);

		expect(externalHooks.run).toHaveBeenCalledWith('mfa.beforeSetup', [
			expect.objectContaining(owner),
		]);
	});
});

describe('Login', () => {
	test('POST /login with email/password should succeed when mfa is disabled', async () => {
		const password = randomString(8);

		const user = await createUser({ password });

		await testServer.authlessAgent
			.post('/login')
			.send({ emailOrLdapLoginId: user.email, password })
			.expect(200);
	});

	test('GET /login should not include mfaSecret and mfaRecoveryCodes property in response', async () => {
		const response = await testServer.authAgentFor(owner).get('/login').expect(200);

		const { data } = response.body;

		expect(data.recoveryCodes).not.toBeDefined();
		expect(data.mfaSecret).not.toBeDefined();
		expect(data.sessionGeneration).not.toBeDefined();
	});

	test('POST /login with email/password should fail when mfa is enabled', async () => {
		const { user, rawPassword } = await createUserWithMfaEnabled();

		await testServer.authlessAgent
			.post('/login')
			.send({ emailOrLdapLoginId: user.email, password: rawPassword })
			.expect(401);
	});

	describe('Login with MFA token', () => {
		test('POST /login should fail due to invalid MFA token', async () => {
			const { user, rawPassword } = await createUserWithMfaEnabled();

			await testServer.authlessAgent
				.post('/login')
				.send({ emailOrLdapLoginId: user.email, password: rawPassword, mfaCode: 'wrongvalue' })
				.expect(401);
		});

		test('POST /login should fail due two MFA step needed', async () => {
			const { user, rawPassword } = await createUserWithMfaEnabled();

			const response = await testServer.authlessAgent
				.post('/login')
				.send({ emailOrLdapLoginId: user.email, password: rawPassword })
				.expect(401);

			expect(response.body.code).toBe(998);
		});

		test('POST /login should succeed with MFA token', async () => {
			const { user, rawSecret, rawPassword } = await createUserWithMfaEnabled();

			const token = new TOTPService().generateTOTP(rawSecret);

			const response = await testServer.authlessAgent
				.post('/login')
				.send({ emailOrLdapLoginId: user.email, password: rawPassword, mfaCode: token })
				.expect(200);

			const data = response.body.data;

			expect(data.mfaEnabled).toBe(true);
		});
	});

	describe('Login with recovery code', () => {
		test('POST /login should fail due to invalid MFA recovery code', async () => {
			const { user, rawPassword } = await createUserWithMfaEnabled();

			await testServer.authlessAgent
				.post('/login')
				.send({
					emailOrLdapLoginId: user.email,
					password: rawPassword,
					mfaRecoveryCode: 'wrongvalue',
				})
				.expect(401);
		});

		test('POST /login should succeed with MFA recovery code', async () => {
			const { user, rawPassword, rawRecoveryCodes } = await createUserWithMfaEnabled();

			const response = await testServer.authlessAgent
				.post('/login')
				.send({
					emailOrLdapLoginId: user.email,
					password: rawPassword,
					mfaRecoveryCode: rawRecoveryCodes[0],
				})
				.expect(200);

			const data = response.body.data;
			expect(data.mfaEnabled).toBe(true);

			const dbPerson = await Container.get(DataSource).manager.findOneOrFail(Person, {
				where: { id: user.id },
			});

			// Make sure the recovery code used was removed
			expect(dbPerson.mfaRecoveryCodes.length).toBe(rawRecoveryCodes.length - 1);
			expect(dbPerson.mfaRecoveryCodes.includes(rawRecoveryCodes[0])).toBe(false);
		});
	});
});

describe('Enforce MFA', () => {
	test('should return 403 when security policy is managed by env', async () => {
		const instanceSettingsLoaderConfig = Container.get(InstanceSettingsLoaderConfig);
		instanceSettingsLoaderConfig.securityPolicyManagedByEnv = true;

		try {
			owner.mfaEnabled = true;
			await testServer
				.authAgentFor(owner)
				.post('/mfa/enforce-mfa')
				.send({ enforce: true })
				.expect(403);
		} finally {
			owner.mfaEnabled = false;
			instanceSettingsLoaderConfig.securityPolicyManagedByEnv = false;
		}
	});

	test('Enforce MFA for the instance', async () => {
		const settingsRepository = Container.get(SettingsRepository);
		const cacheService = Container.get(CacheService);

		await settingsRepository.delete({
			key: MFA_ENFORCE_SETTING,
		});

		await cacheService.delete(MFA_CACHE_KEY);

		let enforced = await settingsRepository.findByKey(MFA_ENFORCE_SETTING);

		let enforcedCache = await cacheService.get(MFA_CACHE_KEY);

		expect(enforced).toBe(null);
		expect(enforcedCache).toBe(undefined);

		owner.mfaEnabled = true;
		await testServer
			.authAgentFor(owner)
			.post('/mfa/enforce-mfa')
			.send({ enforce: true })
			.expect(200);
		owner.mfaEnabled = false;

		enforced = await settingsRepository.findByKey(MFA_ENFORCE_SETTING);
		enforcedCache = await cacheService.get(MFA_CACHE_KEY);

		expect(enforced?.value).toBe('true');
		expect(enforcedCache).toBe('true');

		await settingsRepository.delete({
			key: MFA_ENFORCE_SETTING,
		});
		await cacheService.delete(MFA_CACHE_KEY);
	});

	test('Disable MFA for the instance', async () => {
		const settingsRepository = Container.get(SettingsRepository);
		const cacheService = Container.get(CacheService);

		await settingsRepository.save({
			key: MFA_ENFORCE_SETTING,
			value: 'true',
			loadOnStartup: true,
		});

		await cacheService.set(MFA_CACHE_KEY, 'true');

		let enforced = await settingsRepository.findByKey(MFA_ENFORCE_SETTING);
		let enforcedCache = await cacheService.get(MFA_CACHE_KEY);

		expect(enforced?.value).toBe('true');
		expect(enforcedCache).toBe('true');

		owner.mfaEnabled = true;
		await testServer
			.authAgentFor(owner)
			.post('/mfa/enforce-mfa')
			.send({ enforce: false })
			.expect(200);
		owner.mfaEnabled = false;

		enforced = await settingsRepository.findByKey(MFA_ENFORCE_SETTING);
		enforcedCache = await cacheService.get(MFA_CACHE_KEY);

		expect(enforced?.value).toBe('false');
		expect(enforcedCache).toBe('false');

		await settingsRepository.delete({
			key: MFA_ENFORCE_SETTING,
		});
		await cacheService.delete(MFA_CACHE_KEY);
	});

	test('User without MFA should be able to access MFA setup endpoints when enforcement is enabled', async () => {
		const settingsRepository = Container.get(SettingsRepository);

		// Enable MFA enforcement as owner with MFA
		owner.mfaEnabled = true;
		await testServer
			.authAgentFor(owner)
			.post('/mfa/enforce-mfa')
			.send({ enforce: true })
			.expect(200);
		owner.mfaEnabled = false;

		// Create a regular user without MFA
		const user = await createUser();

		// User should be able to access /mfa/qr to get QR code and secret
		const qrResponse = await testServer.authAgentFor(user).get('/mfa/qr').expect(200);

		const { secret } = qrResponse.body.data;
		expect(secret).toBeDefined();

		// User should be able to verify MFA code
		const mfaCode = new TOTPService().generateTOTP(secret);
		await testServer.authAgentFor(user).post('/mfa/verify').send({ mfaCode }).expect(200);

		// User should be able to enable MFA
		await testServer.authAgentFor(user).post('/mfa/enable').send({ mfaCode }).expect(200);

		// Verify MFA was enabled for the user
		const updatedPerson = await Container.get(DataSource).manager.findOneOrFail(Person, {
			where: { id: user.id },
		});
		expect(updatedPerson.mfaEnabled).toBe(true);

		// Clean up
		await settingsRepository.delete({
			key: MFA_ENFORCE_SETTING,
		});
	});

	test('User without MFA should be blocked from regular endpoints when enforcement is enabled', async () => {
		const settingsRepository = Container.get(SettingsRepository);

		// Enable MFA enforcement
		owner.mfaEnabled = true;
		await testServer
			.authAgentFor(owner)
			.post('/mfa/enforce-mfa')
			.send({ enforce: true })
			.expect(200);
		owner.mfaEnabled = false;

		// Create a regular user without MFA
		const user = await createUser();

		// User should be blocked from accessing change password endpoint
		const response = await testServer
			.authAgentFor(user)
			.patch('/me/password')
			.send({ currentPassword: 'password', newPassword: 'newPassword123!' })
			.expect(401);

		expect(response.body.message).toBe('Unauthorized');
		expect(response.body.mfaRequired).toBe(true);

		// Clean up
		await settingsRepository.delete({
			key: MFA_ENFORCE_SETTING,
		});
	});

	test('User with MFA enabled but not used should be blocked when enforcement is enabled', async () => {
		const settingsRepository = Container.get(SettingsRepository);

		// Enable MFA enforcement
		owner.mfaEnabled = true;
		await testServer
			.authAgentFor(owner)
			.post('/mfa/enforce-mfa')
			.send({ enforce: true })
			.expect(200);
		owner.mfaEnabled = false;

		// Create a user with MFA enabled
		const { user, rawPassword } = await createUserWithMfaEnabled();

		// Login without MFA code should fail with error code 998
		const loginResponse = await testServer.authlessAgent
			.post('/login')
			.send({ emailOrLdapLoginId: user.email, password: rawPassword })
			.expect(401);

		expect(loginResponse.body.code).toBe(998);

		// Clean up
		await settingsRepository.delete({
			key: MFA_ENFORCE_SETTING,
		});
	});
});
