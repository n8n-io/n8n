import { createClient } from '@1password/sdk';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import get from 'lodash/get';
import toPath from 'lodash/toPath';
import { UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { OnePasswordProvider, type OnePasswordContext } from '../one-password';

const mockListVaults = vi.fn();
const mockListItems = vi.fn();
const mockGetItemById = vi.fn();

const mockGetVariables = vi.fn();

vi.mock('@1password/connect', () => ({
	OnePasswordConnect: vi.fn(() => ({
		listVaults: mockListVaults,
		listItems: mockListItems,
		getItemById: mockGetItemById,
	})),
}));

vi.mock('@1password/sdk', () => ({
	createClient: vi.fn(async () => ({
		environments: { getVariables: mockGetVariables },
	})),
}));

const ENVIRONMENT_ID = 'blgexucrwfr2dtsxe2q4uu7dp4';

describe('OnePasswordProvider', () => {
	const logger = mockInstance(Logger);
	logger.scoped.mockReturnValue(logger);
	let provider: OnePasswordProvider;

	beforeEach(() => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		provider = new OnePasswordProvider(logger);
	});

	describe('init validation', () => {
		it('should throw UserError when serverUrl is empty', async () => {
			const settings = { serverUrl: '', accessToken: 'test-token' };
			await expect(provider.init(mock<OnePasswordContext>({ settings }))).rejects.toThrow(
				UserError,
			);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to initialize 1Password provider',
				expect.objectContaining({
					providerName: 'onePassword',
					providerDisplayName: '1Password',
					operation: 'initialize',
					errorName: expect.any(String),
				}),
			);
		});

		it('should throw UserError when serverUrl is whitespace', async () => {
			const settings = { serverUrl: '   ', accessToken: 'test-token' };
			await expect(provider.init(mock<OnePasswordContext>({ settings }))).rejects.toThrow(
				UserError,
			);
		});

		it('should throw UserError when accessToken is empty', async () => {
			const settings = { serverUrl: 'http://localhost:8080', accessToken: '' };
			await expect(provider.init(mock<OnePasswordContext>({ settings }))).rejects.toThrow(
				UserError,
			);
		});

		it('should throw UserError when accessToken is whitespace', async () => {
			const settings = { serverUrl: 'http://localhost:8080', accessToken: '   ' };
			await expect(provider.init(mock<OnePasswordContext>({ settings }))).rejects.toThrow(
				UserError,
			);
		});

		it('should succeed with valid settings', async () => {
			const settings = { serverUrl: 'http://localhost:8080', accessToken: 'test-token' };
			await expect(provider.init(mock<OnePasswordContext>({ settings }))).resolves.not.toThrow();
		});
	});

	describe('connect', () => {
		it('should connect successfully when listVaults succeeds', async () => {
			await provider.init(
				mock<OnePasswordContext>({
					settings: { serverUrl: 'http://localhost:8080', accessToken: 'test-token' },
				}),
			);

			mockListVaults.mockResolvedValue([{ id: 'vault-1', name: 'My Vault' }]);

			await provider.connect();

			expect(provider.state).toBe('connected');
		});

		it('should transition to error state when connection fails', async () => {
			await provider.init(
				mock<OnePasswordContext>({
					settings: { serverUrl: 'http://localhost:8080', accessToken: 'bad-token' },
				}),
			);

			mockListVaults.mockRejectedValue(
				Object.assign(new Error('Unauthorized'), {
					response: { status: 401 },
				}),
			);

			await provider.connect();

			expect(provider.state).toBe('error');
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to connect 1Password provider',
				expect.objectContaining({
					providerName: 'onePassword',
					providerDisplayName: '1Password',
					operation: 'connect',
					errorName: 'Error',
					statusCode: 401,
					serverUrl: 'http://localhost:8080',
				}),
			);
		});
	});

	describe('test', () => {
		it('should return [true] when listVaults succeeds', async () => {
			await provider.init(
				mock<OnePasswordContext>({
					settings: { serverUrl: 'http://localhost:8080', accessToken: 'test-token' },
				}),
			);

			mockListVaults.mockResolvedValue([]);
			await provider.connect();

			mockListVaults.mockResolvedValue([{ id: 'vault-1' }]);
			const result = await provider.test();

			expect(result).toEqual([true]);
		});

		it('should return [false, "Connection refused"] when listVaults fails', async () => {
			await provider.init(
				mock<OnePasswordContext>({
					settings: { serverUrl: 'http://localhost:8080', accessToken: 'test-token' },
				}),
			);

			mockListVaults.mockResolvedValue([]);
			await provider.connect();

			mockListVaults.mockRejectedValue(
				Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }),
			);
			const result = await provider.test();

			expect(result).toEqual([false, 'Connection refused']);
			expect(logger.warn).toHaveBeenCalledWith(
				'1Password provider test failed',
				expect.objectContaining({
					providerName: 'onePassword',
					providerDisplayName: '1Password',
					operation: 'test',
					errorName: 'Error',
					errorCode: 'ECONNREFUSED',
					endpoint: 'vaults',
					serverUrl: 'http://localhost:8080',
				}),
			);
		});
	});

	describe('update', () => {
		beforeEach(async () => {
			await provider.init(
				mock<OnePasswordContext>({
					settings: { serverUrl: 'http://localhost:8080', accessToken: 'test-token' },
				}),
			);

			mockListVaults.mockResolvedValue([{ id: 'vault-1', name: 'My Vault' }]);
			await provider.connect();
		});

		it('should fetch and cache secrets from all vaults', async () => {
			mockListVaults.mockResolvedValue([
				{ id: 'vault-1', name: 'Vault One' },
				{ id: 'vault-2', name: 'Vault Two' },
			]);

			mockListItems
				.mockResolvedValueOnce([
					{ id: 'item-1', title: 'Database Credentials' },
					{ id: 'item-2', title: 'API Key' },
				])
				.mockResolvedValueOnce([{ id: 'item-3', title: 'SSH Key' }]);

			mockGetItemById
				.mockResolvedValueOnce({
					fields: [
						{ label: 'username', value: 'admin' },
						{ label: 'password', value: 'secret123' },
					],
				})
				.mockResolvedValueOnce({
					fields: [{ label: 'key', value: 'sk-abc123' }],
				})
				.mockResolvedValueOnce({
					fields: [{ label: 'private_key', value: 'ssh-rsa AAAA...' }],
				});

			await provider.update();

			expect(mockListItems).toHaveBeenCalledWith('vault-1');
			expect(mockListItems).toHaveBeenCalledWith('vault-2');

			expect(mockGetItemById).toHaveBeenCalledWith('vault-1', 'item-1');
			expect(mockGetItemById).toHaveBeenCalledWith('vault-1', 'item-2');
			expect(mockGetItemById).toHaveBeenCalledWith('vault-2', 'item-3');

			expect(provider.getSecret('Database Credentials')).toEqual({
				username: 'admin',
				password: 'secret123',
			});
			expect(provider.getSecret('API Key')).toEqual({ key: 'sk-abc123' });
			expect(provider.getSecret('SSH Key')).toEqual({ private_key: 'ssh-rsa AAAA...' });
			expect(provider.getSecretNames()).toEqual([
				'Database Credentials.username',
				'Database Credentials.password',
				'API Key.key',
				'SSH Key.private_key',
			]);
		});

		it('should preserve dots in item titles and field labels during discovery', async () => {
			mockListVaults.mockResolvedValue([{ id: 'vault-1' }]);
			mockListItems.mockResolvedValue([{ id: 'item-1', title: 'app.production' }]);
			mockGetItemById.mockResolvedValue({
				fields: [{ label: 'test.1', value: 'literal-value' }],
			});

			await provider.update();

			const [name] = provider.getSecretNames();
			const path = toPath(name);
			expect(path).toEqual(['app.production', 'test.1']);
			expect(get(provider.getSecret(path[0]), path.slice(1))).toBe('literal-value');
		});

		it('should skip items without fields', async () => {
			mockListVaults.mockResolvedValue([{ id: 'vault-1', name: 'Vault' }]);

			mockListItems.mockResolvedValue([
				{ id: 'item-1', title: 'Empty Item' },
				{ id: 'item-2', title: 'Valid Item' },
			]);

			mockGetItemById.mockResolvedValueOnce({ fields: [] }).mockResolvedValueOnce({
				fields: [{ label: 'key', value: 'value' }],
			});

			await provider.update();

			expect(provider.hasSecret('Empty Item')).toBe(false);
			expect(provider.hasSecret('Valid Item')).toBe(true);
		});

		it('should skip fields without labels or values', async () => {
			mockListVaults.mockResolvedValue([{ id: 'vault-1', name: 'Vault' }]);

			mockListItems.mockResolvedValue([{ id: 'item-1', title: 'Mixed Item' }]);

			mockGetItemById.mockResolvedValue({
				fields: [
					{ label: 'valid', value: 'data' },
					{ label: '', value: 'no-label' },
					{ label: 'no-value', value: '' },
					{ label: undefined, value: 'undefined-label' },
					{ label: 'null-value', value: undefined },
				],
			});

			await provider.update();

			expect(provider.getSecret('Mixed Item')).toEqual({ valid: 'data' });
		});

		it('should skip items without id or title', async () => {
			mockListVaults.mockResolvedValue([{ id: 'vault-1', name: 'Vault' }]);

			mockListItems.mockResolvedValue([
				{ id: undefined, title: 'No ID' },
				{ id: 'item-1', title: undefined },
				{ id: 'item-2', title: 'Valid' },
			]);

			mockGetItemById.mockResolvedValue({
				fields: [{ label: 'key', value: 'value' }],
			});

			await provider.update();

			expect(mockGetItemById).toHaveBeenCalledTimes(1);
			expect(mockGetItemById).toHaveBeenCalledWith('vault-1', 'item-2');
			expect(provider.hasSecret('Valid')).toBe(true);
		});

		it('should skip vaults without id', async () => {
			mockListVaults.mockResolvedValue([
				{ id: undefined, name: 'No ID Vault' },
				{ id: 'vault-1', name: 'Valid Vault' },
			]);

			mockListItems.mockResolvedValue([{ id: 'item-1', title: 'Secret' }]);

			mockGetItemById.mockResolvedValue({
				fields: [{ label: 'key', value: 'value' }],
			});

			await provider.update();

			expect(mockListItems).toHaveBeenCalledTimes(1);
			expect(mockListItems).toHaveBeenCalledWith('vault-1');
		});

		it('should skip items where all fields lack values', async () => {
			mockListVaults.mockResolvedValue([{ id: 'vault-1', name: 'Vault' }]);

			mockListItems.mockResolvedValue([{ id: 'item-1', title: 'Empty Fields' }]);

			mockGetItemById.mockResolvedValue({
				fields: [
					{ label: 'field1', value: '' },
					{ label: 'field2', value: undefined },
				],
			});

			await provider.update();

			expect(provider.hasSecret('Empty Fields')).toBe(false);
		});

		it('should log and rethrow update failures', async () => {
			mockListVaults.mockRejectedValue(new Error('Service unavailable'));

			await expect(provider.update()).rejects.toThrow('Service unavailable');

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to update 1Password provider secrets',
				expect.objectContaining({
					providerName: 'onePassword',
					providerDisplayName: '1Password',
					operation: 'update',
					errorName: 'Error',
					endpoint: 'secrets',
					serverUrl: 'http://localhost:8080',
				}),
			);
		});
	});

	describe('getSecret / hasSecret / getSecretNames', () => {
		it('should return undefined for non-existent secrets', () => {
			expect(provider.getSecret('non-existent')).toBeUndefined();
		});

		it('should return false for non-existent secrets', () => {
			expect(provider.hasSecret('non-existent')).toBe(false);
		});

		it('should return no field names before secrets are loaded', () => {
			expect(provider.getSecretNames()).toEqual([]);
		});
	});

	describe('connection type', () => {
		const visibleFields = (connectionType?: string) =>
			provider.properties
				.filter((property) => {
					const show = property.displayOptions?.show?.connectionType;
					const hide = property.displayOptions?.hide?.connectionType;
					if (show) return show.includes(connectionType as string);
					if (hide) return !hide.includes(connectionType as string);
					return property.type !== 'notice';
				})
				.map((property) => property.name);

		it('should default to Connect Server and keep it for connections saved without a type', () => {
			const connectionType = provider.properties.find((p) => p.name === 'connectionType');
			expect(connectionType?.default).toBe('connectServer');
			expect(connectionType?.required).toBeFalsy();
			expect(visibleFields(undefined)).toEqual(['connectionType', 'serverUrl', 'accessToken']);
		});

		it('should show only the Environment fields for the Environment type', () => {
			expect(visibleFields('environment')).toEqual([
				'connectionType',
				'serviceAccountToken',
				'environmentId',
			]);
		});

		it('should use the Connect Server client when the type is missing', async () => {
			await provider.init(
				mock<OnePasswordContext>({
					settings: { serverUrl: 'http://localhost:8080', accessToken: 'test-token' },
				}),
			);
			mockListVaults.mockResolvedValue([]);

			await provider.connect();

			expect(provider.state).toBe('connected');
			expect(mockListVaults).toHaveBeenCalled();
			expect(createClient).not.toHaveBeenCalled();
		});
	});

	describe('Environment', () => {
		const initEnvironment = async (
			settings: Partial<OnePasswordContext['settings']> = {
				serviceAccountToken: 'ops_test-token',
				environmentId: ENVIRONMENT_ID,
			},
		) =>
			await provider.init(
				mock<OnePasswordContext>({ settings: { connectionType: 'environment', ...settings } }),
			);

		describe('init validation', () => {
			it.each([
				['the token is empty', { serviceAccountToken: '', environmentId: ENVIRONMENT_ID }],
				['the token is whitespace', { serviceAccountToken: '   ', environmentId: ENVIRONMENT_ID }],
				['the environment ID is empty', { serviceAccountToken: 'ops_test', environmentId: '' }],
				[
					'the environment ID is not a 1Password ID',
					{ serviceAccountToken: 'ops_test', environmentId: 'Production' },
				],
			])('should throw UserError when %s', async (_, settings) => {
				await expect(initEnvironment(settings)).rejects.toThrow(UserError);
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to initialize 1Password provider',
					expect.objectContaining({ providerName: 'onePassword', operation: 'initialize' }),
				);
			});

			it('should not require the Connect Server fields', async () => {
				await expect(initEnvironment()).resolves.not.toThrow();
			});
		});

		describe('connect', () => {
			it('should create the SDK client with the service account token and read the environment', async () => {
				await initEnvironment();
				mockGetVariables.mockResolvedValue({ variables: [] });

				await provider.connect();

				expect(provider.state).toBe('connected');
				expect(createClient).toHaveBeenCalledWith(
					expect.objectContaining({ auth: 'ops_test-token', integrationName: 'n8n' }),
				);
				expect(mockGetVariables).toHaveBeenCalledWith(ENVIRONMENT_ID);
				expect(mockListVaults).not.toHaveBeenCalled();
			});

			it('should transition to error state without logging the token when reading fails', async () => {
				await initEnvironment();
				mockGetVariables.mockRejectedValue(new Error('environment not found'));

				await provider.connect();

				expect(provider.state).toBe('error');
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to connect 1Password provider',
					expect.objectContaining({
						operation: 'connect',
						connectionType: 'environment',
						environmentId: ENVIRONMENT_ID,
					}),
				);
				expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('ops_test-token');
			});
		});

		describe('test', () => {
			it('should return the error message when the environment cannot be read', async () => {
				await initEnvironment();
				mockGetVariables.mockResolvedValueOnce({ variables: [] });
				await provider.connect();
				mockGetVariables.mockRejectedValueOnce(new Error('access denied'));

				await expect(provider.test()).resolves.toEqual([false, 'access denied']);
			});

			it('should return [true] when the environment can be read', async () => {
				await initEnvironment();
				mockGetVariables.mockResolvedValue({ variables: [] });
				await provider.connect();

				await expect(provider.test()).resolves.toEqual([true]);
			});
		});

		describe('update', () => {
			beforeEach(async () => {
				await initEnvironment();
				mockGetVariables.mockResolvedValue({ variables: [] });
				await provider.connect();
			});

			it('should cache the secrets of the environment by name', async () => {
				mockGetVariables.mockResolvedValue({
					variables: [
						{ name: 'API_KEY', value: 'secret-key', masked: true },
						{ name: 'API_URL', value: 'https://api.example.com', masked: false },
						{ name: '', value: 'orphan', masked: false },
					],
				});

				await provider.update();

				expect(provider.getSecret('API_KEY')).toBe('secret-key');
				expect(provider.hasSecret('API_URL')).toBe(true);
				expect(provider.hasSecret('MISSING')).toBe(false);
				expect(provider.getSecretNames()).toEqual(['API_KEY', 'API_URL']);
			});

			it('should format names with dots for discovery', async () => {
				mockGetVariables.mockResolvedValue({
					variables: [{ name: 'app.token', value: 'value', masked: true }],
				});

				await provider.update();

				expect(provider.getSecret('app.token')).toBe('value');
				expect(provider.getSecretNames()).toEqual(["['app.token']"]);
			});

			it('should keep the previous secrets and throw when reading fails', async () => {
				mockGetVariables.mockResolvedValueOnce({
					variables: [{ name: 'KEY', value: 'value', masked: false }],
				});
				await provider.update();
				mockGetVariables.mockRejectedValueOnce(new Error('rate limited'));

				await expect(provider.update()).rejects.toThrow('rate limited');
				expect(provider.getSecret('KEY')).toBe('value');
			});
		});
	});
});
