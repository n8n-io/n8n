import type { Logger } from '@n8n/backend-common';
import { InstanceSettingsConfig } from '@n8n/config';
import * as fs from 'node:fs';
import { mock } from 'vitest-mock-extended';

vi.mock('node:fs', async () => {
	const { mock: hoistedMock } = await import('vitest-mock-extended');
	const proxy = hoistedMock<typeof fs>();
	return new Proxy(proxy, {
		get: (target, prop, receiver) =>
			prop === 'default' ? receiver : Reflect.get(target, prop, receiver),
		has: (target, prop) => prop === 'default' || Reflect.has(target, prop),
	});
});

import { InstanceSettings } from '../instance-settings';
import { WorkerMissingEncryptionKey } from '../worker-missing-encryption-key.error';

describe('InstanceSettings', () => {
	const userFolder = '/test';

	const mockFs = mock(fs);
	const logger = mock<Logger>();

	const createInstanceSettings = (opts?: Partial<InstanceSettingsConfig>) =>
		new InstanceSettings(
			{
				...new InstanceSettingsConfig(),
				...opts,
			},
			logger,
		);

	const originalArgv = [...process.argv];

	afterAll(() => {
		process.argv = originalArgv;
	});

	beforeEach(() => {
		vi.resetAllMocks();
		mockFs.statSync.mockReturnValue({ mode: 0o600 } as fs.Stats);

		process.argv[2] = 'main';
		process.env = { N8N_USER_FOLDER: userFolder };
	});

	describe('If the settings file exists', () => {
		beforeEach(() => {
			mockFs.existsSync.mockReturnValue(true);
		});

		it('should load settings from the file', () => {
			mockFs.readFileSync.mockReturnValue(JSON.stringify({ encryptionKey: 'test_key' }));
			const settings = createInstanceSettings();
			expect(settings.encryptionKey).toEqual('test_key');
			expect(settings.instanceId).toEqual(
				'6ce26c63596f0cc4323563c529acfca0cccb0e57f6533d79a60a42c9ff862ae7',
			);
		});

		it('should throw error if settings file is not valid JSON', () => {
			mockFs.readFileSync.mockReturnValue('{"encryptionKey":"test_key"');
			expect(() => createInstanceSettings()).toThrowError();
		});

		it('should throw if the env and file keys do not match', () => {
			mockFs.readFileSync.mockReturnValue(JSON.stringify({ encryptionKey: 'key_1' }));
			expect(() => createInstanceSettings({ encryptionKey: 'key_2' })).toThrowError();
		});

		it('should check if the settings file has the correct permissions', () => {
			mockFs.readFileSync.mockReturnValueOnce(JSON.stringify({ encryptionKey: 'test_key' }));
			mockFs.statSync.mockReturnValueOnce({ mode: 0o600 } as fs.Stats);
			const settings = createInstanceSettings({
				encryptionKey: 'test_key',
				enforceSettingsFilePermissions: true,
			});
			expect(settings.encryptionKey).toEqual('test_key');
			expect(settings.instanceId).toEqual(
				'6ce26c63596f0cc4323563c529acfca0cccb0e57f6533d79a60a42c9ff862ae7',
			);
			expect(mockFs.statSync).toHaveBeenCalledWith('/test/.n8n/config');
		});

		it('should check the permissions and fix them if settings file has incorrect permissions by default', () => {
			mockFs.readFileSync.mockReturnValueOnce(JSON.stringify({ encryptionKey: 'test_key' }));
			mockFs.statSync.mockReturnValueOnce({ mode: 0o644 } as fs.Stats);
			createInstanceSettings({
				enforceSettingsFilePermissions: true,
			});
			expect(mockFs.statSync).toHaveBeenCalledWith('/test/.n8n/config');
			expect(mockFs.chmodSync).toHaveBeenCalledWith('/test/.n8n/config', 0o600);
		});

		it("should not check the permissions if 'N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS' is false", () => {
			process.env.N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS = 'false';
			mockFs.readFileSync.mockReturnValueOnce(JSON.stringify({ encryptionKey: 'test_key' }));
			createInstanceSettings({
				enforceSettingsFilePermissions: false,
			});
			expect(mockFs.statSync).not.toHaveBeenCalled();
			expect(mockFs.chmodSync).not.toHaveBeenCalled();
		});

		it("should fix the permissions of the settings file if 'N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS' is true", () => {
			process.env.N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS = 'true';
			mockFs.readFileSync.mockReturnValueOnce(JSON.stringify({ encryptionKey: 'test_key' }));
			mockFs.statSync.mockReturnValueOnce({ mode: 0o644 } as fs.Stats);
			createInstanceSettings({
				enforceSettingsFilePermissions: true,
			});
			expect(mockFs.statSync).toHaveBeenCalledWith('/test/.n8n/config');
			expect(mockFs.chmodSync).toHaveBeenCalledWith('/test/.n8n/config', 0o600);
		});
	});

	describe('If the settings file does not exist', () => {
		beforeEach(() => {
			mockFs.existsSync.mockReturnValue(false);
			mockFs.mkdirSync.mockReturnValue('');
			mockFs.writeFileSync.mockReturnValue();
		});

		it('should create a new settings file with explicit permissions if N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS is not set', () => {
			const settings = createInstanceSettings({
				encryptionKey: 'key_2',
				enforceSettingsFilePermissions: true,
			});
			expect(settings.encryptionKey).not.toEqual('test_key');
			expect(mockFs.mkdirSync).toHaveBeenCalledWith('/test/.n8n', { recursive: true });
			expect(mockFs.writeFileSync).toHaveBeenCalledWith(
				'/test/.n8n/config',
				expect.stringContaining('"encryptionKey":'),
				{
					encoding: 'utf-8',
					mode: 0o600,
				},
			);
		});

		it('should create a new settings file without explicit permissions if N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=false', () => {
			process.env.N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS = 'false';
			const settings = createInstanceSettings({
				encryptionKey: 'key_2',
				enforceSettingsFilePermissions: false,
			});
			expect(settings.encryptionKey).not.toEqual('test_key');
			expect(mockFs.mkdirSync).toHaveBeenCalledWith('/test/.n8n', { recursive: true });
			expect(mockFs.writeFileSync).toHaveBeenCalledWith(
				'/test/.n8n/config',
				expect.stringContaining('"encryptionKey":'),
				{
					encoding: 'utf-8',
					mode: undefined,
				},
			);
		});

		it('should create a new settings file with explicit permissions if N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=true', () => {
			process.env.N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS = 'true';
			const settings = createInstanceSettings({
				enforceSettingsFilePermissions: true,
				encryptionKey: 'key_2',
			});
			expect(settings.encryptionKey).not.toEqual('test_key');
			expect(mockFs.mkdirSync).toHaveBeenCalledWith('/test/.n8n', { recursive: true });
			expect(mockFs.writeFileSync).toHaveBeenCalledWith(
				'/test/.n8n/config',
				expect.stringContaining('"encryptionKey":'),
				{
					encoding: 'utf-8',
					mode: 0o600,
				},
			);
		});

		it('should pick up the encryption key from config', () => {
			const settings = createInstanceSettings({
				encryptionKey: 'env_key',
				enforceSettingsFilePermissions: true,
			});
			expect(settings.encryptionKey).toEqual('env_key');
			expect(settings.instanceId).toEqual(
				'2c70e12b7a0646f92279f427c7b38e7334d8e5389cff167a1dc30e73f826b683',
			);
			expect(settings.encryptionKey).not.toEqual('test_key');
			expect(mockFs.mkdirSync).toHaveBeenCalledWith('/test/.n8n', { recursive: true });
			expect(mockFs.writeFileSync).toHaveBeenCalledWith(
				'/test/.n8n/config',
				expect.stringContaining('"encryptionKey":'),
				{
					encoding: 'utf-8',
					mode: 0o600,
				},
			);
		});

		it("should throw on a worker process, if encryption key isn't set via env", () => {
			process.argv[2] = 'worker';
			expect(() => createInstanceSettings()).toThrowError(WorkerMissingEncryptionKey);
		});
	});

	describe('constructor', () => {
		it('should generate a `hostId`', () => {
			const encryptionKey = 'test_key';
			mockFs.existsSync.mockReturnValueOnce(true);
			mockFs.readFileSync.mockReturnValueOnce(JSON.stringify({ encryptionKey }));

			const settings = createInstanceSettings({ encryptionKey });

			const [instanceType, hostId] = settings.hostId.split('-');
			expect(instanceType).toEqual('main');
			expect(hostId.length).toBeGreaterThan(0); // hostname or nanoID
		});

		it('should detect the engine command as its own instance type', () => {
			process.argv[2] = 'engine';
			mockFs.existsSync.mockReturnValue(true);
			mockFs.readFileSync.mockReturnValue(JSON.stringify({ encryptionKey: 'test_key' }));

			const settings = createInstanceSettings();

			expect(settings.instanceType).toBe('engine');
			expect(settings.hostId.startsWith('engine-')).toBe(true);
		});
	});

	describe('nodeDefinitionsDir', () => {
		it('should return the path to the node definitions directory', () => {
			const encryptionKey = 'test_key';
			mockFs.existsSync.mockReturnValueOnce(true);
			mockFs.readFileSync.mockReturnValueOnce(JSON.stringify({ encryptionKey }));

			const settings = createInstanceSettings({ encryptionKey });

			expect(settings.nodeDefinitionsDir).toEqual('/test/.n8n/node-definitions');
		});
	});

	describe('initialize', () => {
		const mockRepo = {
			findActiveIdentifier: vi.fn(),
			seedActiveIdentifier: vi.fn<(type: string, value: string) => Promise<void>>(),
			findActiveSigningSecret: vi.fn(),
			seedSigningSecret: vi.fn(),
		};

		let settings: InstanceSettings;

		beforeEach(() => {
			mockFs.existsSync.mockReturnValue(false);
			mockFs.mkdirSync.mockReturnValue('');
			mockFs.writeFileSync.mockReturnValue();

			settings = createInstanceSettings({ encryptionKey: 'test_key' });

			// Default: no DB rows, inserts succeed
			mockRepo.findActiveIdentifier.mockResolvedValue(null);
			mockRepo.seedActiveIdentifier.mockResolvedValue(undefined);
			mockRepo.findActiveSigningSecret.mockResolvedValue(null);
			mockRepo.seedSigningSecret.mockResolvedValue(undefined);
		});

		describe('instance.id', () => {
			it('should use N8N_INSTANCE_ID env var and skip DB entirely', async () => {
				process.env.N8N_INSTANCE_ID = 'env-pinned-id';

				await settings.initialize(mockRepo);

				expect(settings.instanceId).toEqual('env-pinned-id');
				expect(mockRepo.findActiveIdentifier).not.toHaveBeenCalledWith('instance.id');
				expect(mockRepo.seedActiveIdentifier).not.toHaveBeenCalledWith(
					'instance.id',
					expect.anything(),
				);
			});

			it('should use the value from the active DB row when one exists', async () => {
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) =>
					type === 'instance.id' ? { value: 'db-stored-id' } : null,
				);

				await settings.initialize(mockRepo);

				expect(settings.instanceId).toEqual('db-stored-id');
				expect(mockRepo.seedActiveIdentifier).not.toHaveBeenCalledWith(
					'instance.id',
					expect.anything(),
				);
			});

			it('should persist the derived instanceId when no active DB row exists and it must be kept', async () => {
				const derivedId = settings.instanceId;

				await settings.initialize(mockRepo, { keepDerivedInstanceId: true });

				expect(mockRepo.seedActiveIdentifier).toHaveBeenCalledWith('instance.id', derivedId);
				expect(settings.instanceId).toEqual(derivedId);
			});

			it('should persist a random instanceId when no active DB row exists and the derived one need not be kept', async () => {
				const derivedId = settings.instanceId;
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) => {
					if (type !== 'instance.id') return null;
					const seeded = mockRepo.seedActiveIdentifier.mock.calls.find(([t]) => t === type);
					return seeded ? { value: seeded[1] as string } : null;
				});

				await settings.initialize(mockRepo, { keepDerivedInstanceId: false });

				const [, seededId] = mockRepo.seedActiveIdentifier.mock.calls[0];
				expect(seededId).toMatch(/^[0-9a-f]{64}$/);
				expect(seededId).not.toEqual(derivedId);
				expect(settings.instanceId).toEqual(seededId);
				expect(settings.derivedInstanceId).toEqual(derivedId);
			});

			it('should give two fresh installs with the same encryption key different instanceIds', async () => {
				const other = createInstanceSettings({ encryptionKey: 'test_key' });

				await settings.initialize(mockRepo, { keepDerivedInstanceId: false });
				await other.initialize(mockRepo, { keepDerivedInstanceId: false });

				const seeded = mockRepo.seedActiveIdentifier.mock.calls
					.filter(([type]) => type === 'instance.id')
					.map(([, value]) => value);
				expect(seeded).toHaveLength(2);
				expect(seeded[0]).not.toEqual(seeded[1]);
			});

			it('should keep a stored instanceId even when the derived one need not be kept', async () => {
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) =>
					type === 'instance.id' ? { value: 'db-stored-id' } : null,
				);

				await settings.initialize(mockRepo, { keepDerivedInstanceId: false });

				expect(settings.instanceId).toEqual('db-stored-id');
				expect(mockRepo.seedActiveIdentifier).not.toHaveBeenCalledWith(
					'instance.id',
					expect.anything(),
				);
			});

			it('should prefer N8N_INSTANCE_ID over a random instanceId', async () => {
				process.env.N8N_INSTANCE_ID = 'env-pinned-id';

				await settings.initialize(mockRepo, { keepDerivedInstanceId: false });

				expect(settings.instanceId).toEqual('env-pinned-id');
				expect(mockRepo.seedActiveIdentifier).not.toHaveBeenCalledWith(
					'instance.id',
					expect.anything(),
				);
			});

			it('should keep derivedInstanceId unchanged when an override is applied', async () => {
				const derived = settings.derivedInstanceId;
				expect(derived).toEqual(settings.instanceId);

				process.env.N8N_INSTANCE_ID = 'env-pinned-id';
				await settings.initialize(mockRepo);

				expect(settings.instanceId).toEqual('env-pinned-id');
				expect(settings.derivedInstanceId).toEqual(derived);
			});

			it('should use the winner row when a concurrent insert is ignored', async () => {
				mockRepo.seedActiveIdentifier.mockImplementation(async (type: string) => {
					if (type === 'instance.id') return undefined;
				});
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) =>
					type === 'instance.id' ? { value: 'winner-id' } : null,
				);

				await settings.initialize(mockRepo);

				expect(settings.instanceId).toEqual('winner-id');
			});

			it('should use the winner row over its own random instanceId when a concurrent insert is ignored', async () => {
				mockRepo.findActiveIdentifier
					.mockResolvedValueOnce(null)
					.mockResolvedValueOnce({ value: 'winner-id' });

				await settings.initialize(mockRepo, { keepDerivedInstanceId: false });

				const [, seededId] = mockRepo.seedActiveIdentifier.mock.calls[0];
				expect(seededId).not.toEqual('winner-id');
				expect(settings.instanceId).toEqual('winner-id');
			});
		});

		describe('install.id', () => {
			const seededInstallIds = () =>
				mockRepo.seedActiveIdentifier.mock.calls
					.filter(([type]) => type === 'install.id')
					.map(([, value]) => value);

			beforeEach(() => {
				// Reads return what was seeded, like the real table.
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) => {
					const seeded = mockRepo.seedActiveIdentifier.mock.calls
						.filter(([t]) => t === type)
						.at(-1);
					return seeded ? { value: seeded[1] } : null;
				});
			});

			it('should persist a random install ID when no active DB row exists', async () => {
				await settings.initialize(mockRepo);

				const [installId] = seededInstallIds();
				expect(installId).toMatch(/^[0-9a-f]{64}$/);
				expect(installId).not.toEqual(settings.instanceId);
				expect(installId).not.toEqual(settings.derivedInstanceId);
				expect(settings.installId).toEqual(installId);
			});

			it('should use the value from the active DB row when one exists', async () => {
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) =>
					type === 'install.id' ? { value: 'db-stored-install-id' } : null,
				);

				await settings.initialize(mockRepo);

				expect(settings.installId).toEqual('db-stored-install-id');
				expect(seededInstallIds()).toHaveLength(0);
			});

			it('should keep the stored instance ID when an existing install gets its install ID', async () => {
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) => {
					if (type === 'instance.id') return { value: 'db-stored-instance-id' };
					const [seeded] = seededInstallIds();
					return seeded ? { value: seeded } : null;
				});

				await settings.initialize(mockRepo);

				expect(settings.instanceId).toEqual('db-stored-instance-id');
				expect(seededInstallIds()).toHaveLength(1);
				expect(settings.installId).toEqual(seededInstallIds()[0]);
			});

			it('should give two installs with the same encryption key different install IDs', async () => {
				const other = createInstanceSettings({ encryptionKey: 'test_key' });

				await settings.initialize(mockRepo);
				mockRepo.seedActiveIdentifier.mockClear();
				await other.initialize(mockRepo);

				expect(settings.instanceId).toEqual(other.instanceId);
				expect(other.installId).toMatch(/^[0-9a-f]{64}$/);
				expect(other.installId).not.toEqual(settings.installId);
			});

			it('should not take the install ID from N8N_INSTANCE_ID', async () => {
				process.env.N8N_INSTANCE_ID = 'env-pinned-id';

				await settings.initialize(mockRepo);

				expect(settings.instanceId).toEqual('env-pinned-id');
				expect(settings.installId).toMatch(/^[0-9a-f]{64}$/);
			});

			it('should use the winner row when a concurrent insert is ignored', async () => {
				mockRepo.findActiveIdentifier.mockImplementation(async (type: string) => {
					if (type !== 'install.id') return null;
					return seededInstallIds().length > 0 ? { value: 'winner-install-id' } : null;
				});

				await settings.initialize(mockRepo);

				expect(settings.installId).toEqual('winner-install-id');
			});

			it('should leave the install ID unset when no row exists and seeding is not allowed', async () => {
				await settings.initialize(mockRepo, { canSeed: false });

				expect(settings.installId).toBeUndefined();
				expect(seededInstallIds()).toHaveLength(0);
			});
		});

		describe('signing.hmac', () => {
			it('should use N8N_HMAC_SIGNATURE_SECRET env var and skip DB entirely', async () => {
				process.env.N8N_HMAC_SIGNATURE_SECRET = 'env-pinned-hmac';

				await settings.initialize(mockRepo);

				expect(settings.hmacSignatureSecret).toEqual('env-pinned-hmac');
				expect(mockRepo.findActiveSigningSecret).not.toHaveBeenCalled();
				expect(mockRepo.seedSigningSecret).not.toHaveBeenCalled();
			});

			it('should use the value from the active DB row when one exists', async () => {
				mockRepo.findActiveSigningSecret.mockImplementation(async (type: string) =>
					type === 'signing.hmac' ? 'db-stored-hmac' : null,
				);

				await settings.initialize(mockRepo);

				expect(settings.hmacSignatureSecret).toEqual('db-stored-hmac');
				// A seeding process may also upgrade a row still in the pre-wrap form.
				expect(mockRepo.findActiveSigningSecret).toHaveBeenCalledWith('signing.hmac', {
					rewrapLegacy: true,
				});
				expect(mockRepo.seedSigningSecret).not.toHaveBeenCalled();
			});

			it('should persist the derived HMAC secret when no active DB row exists', async () => {
				const derivedHmac = settings.hmacSignatureSecret;

				await settings.initialize(mockRepo);

				expect(mockRepo.seedSigningSecret).toHaveBeenCalledWith('signing.hmac', derivedHmac);
				expect(settings.hmacSignatureSecret).toEqual(derivedHmac);
			});

			it('should use the winner row when a concurrent insert is ignored', async () => {
				mockRepo.findActiveSigningSecret
					.mockResolvedValueOnce(null)
					.mockResolvedValueOnce('winner-hmac');

				await settings.initialize(mockRepo);

				expect(settings.hmacSignatureSecret).toEqual('winner-hmac');
			});
		});

		describe('canSeed: false', () => {
			it('should not create missing rows and keep the derived values', async () => {
				const derivedId = settings.instanceId;
				const derivedHmac = settings.hmacSignatureSecret;

				await settings.initialize(mockRepo, { canSeed: false, keepDerivedInstanceId: false });

				expect(mockRepo.seedActiveIdentifier).not.toHaveBeenCalled();
				expect(mockRepo.seedSigningSecret).not.toHaveBeenCalled();
				expect(settings.instanceId).toEqual(derivedId);
				expect(settings.hmacSignatureSecret).toEqual(derivedHmac);
			});

			it('should read secrets without upgrading rows still in the pre-wrap form', async () => {
				mockRepo.findActiveSigningSecret.mockResolvedValue('db-stored-hmac');

				await settings.initialize(mockRepo, { canSeed: false });

				expect(settings.hmacSignatureSecret).toEqual('db-stored-hmac');
				expect(mockRepo.findActiveSigningSecret).toHaveBeenCalledWith('signing.hmac', {
					rewrapLegacy: false,
				});
			});

			it('should expose the seeding permission as canSeedDeploymentState', async () => {
				expect(settings.canSeedDeploymentState).toBe(true);

				await settings.initialize(mockRepo, { canSeed: false });
				expect(settings.canSeedDeploymentState).toBe(false);

				await settings.initialize(mockRepo, { canSeed: true });
				expect(settings.canSeedDeploymentState).toBe(true);
			});

			it('should still adopt env vars and existing DB rows', async () => {
				process.env.N8N_INSTANCE_ID = 'env-pinned-id';
				mockRepo.findActiveSigningSecret.mockImplementation(async (type: string) =>
					type === 'signing.hmac' ? 'db-stored-hmac' : null,
				);

				await settings.initialize(mockRepo, { canSeed: false });

				expect(settings.instanceId).toEqual('env-pinned-id');
				expect(settings.hmacSignatureSecret).toEqual('db-stored-hmac');
				expect(mockRepo.seedActiveIdentifier).not.toHaveBeenCalled();
				expect(mockRepo.seedSigningSecret).not.toHaveBeenCalled();
			});
		});
	});

	describe('isDocker', () => {
		it('should return true if /.dockerenv exists', () => {
			mockFs.existsSync.mockImplementation((path) => path === '/.dockerenv');
			const settings = createInstanceSettings();
			expect(settings.isDocker).toBe(true);
			expect(mockFs.existsSync).toHaveBeenCalledWith('/.dockerenv');
			expect(mockFs.readFileSync).not.toHaveBeenCalledWith('/proc/self/cgroup', 'utf8');
		});

		it('should return true if /run/.containerenv exists', () => {
			mockFs.existsSync.mockImplementation((path) => path === '/run/.containerenv');
			const settings = createInstanceSettings();
			expect(settings.isDocker).toBe(true);
			expect(mockFs.existsSync).toHaveBeenCalledWith('/run/.containerenv');
			expect(mockFs.readFileSync).not.toHaveBeenCalledWith('/proc/self/cgroup', 'utf8');
		});

		test.each(['docker', 'kubepods', 'containerd'])(
			'should return true if /proc/self/cgroup contains %s',
			(str) => {
				mockFs.existsSync.mockReturnValueOnce(false);
				mockFs.readFileSync.calledWith('/proc/self/cgroup', 'utf8').mockReturnValueOnce(str);

				const settings = createInstanceSettings();
				expect(settings.isDocker).toBe(true);
				expect(mockFs.existsSync).toHaveBeenCalledWith('/.dockerenv');
				expect(mockFs.readFileSync).toHaveBeenCalledWith('/proc/self/cgroup', 'utf8');
			},
		);

		test.each(['docker', 'kubelet', 'containerd'])(
			'should return true if /proc/self/mountinfo contains %s',
			(str) => {
				mockFs.existsSync.mockReturnValueOnce(false);
				mockFs.readFileSync.calledWith('/proc/self/cgroup', 'utf8').mockReturnValueOnce('');
				mockFs.readFileSync.calledWith('/proc/self/mountinfo', 'utf8').mockReturnValueOnce(str);

				const settings = createInstanceSettings();
				expect(settings.isDocker).toBe(true);
				expect(mockFs.existsSync).toHaveBeenCalledWith('/.dockerenv');
				expect(mockFs.readFileSync).toHaveBeenCalledWith('/proc/self/cgroup', 'utf8');
				expect(mockFs.readFileSync).toHaveBeenCalledWith('/proc/self/mountinfo', 'utf8');
			},
		);

		it('should return false if no docker indicators are found', () => {
			mockFs.existsSync.calledWith('/.dockerenv').mockReturnValueOnce(false);
			mockFs.readFileSync.calledWith('/proc/self/cgroup', 'utf8').mockReturnValueOnce('');
			mockFs.readFileSync.calledWith('/proc/self/mountinfo', 'utf8').mockReturnValueOnce('');
			const settings = createInstanceSettings();
			expect(settings.isDocker).toBe(false);
		});

		it('should return false if reading any of these files throws an error', () => {
			mockFs.existsSync.mockReturnValue(false);
			mockFs.readFileSync.mockImplementation(() => {
				throw new Error('File not found');
			});

			const settings = createInstanceSettings();
			expect(settings.isDocker).toBe(false);
		});

		it('should cache the result of isDocker check', () => {
			mockFs.existsSync.calledWith('/.dockerenv').mockReturnValueOnce(true);

			const settings = createInstanceSettings();
			expect(settings.isDocker).toBe(true);

			mockFs.existsSync.mockClear();
			expect(settings.isDocker).toBe(true);
			expect(mockFs.existsSync).not.toHaveBeenCalled();
		});
	});
});
