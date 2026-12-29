import { LicenseState, Logger, ModuleRegistry, ModulesConfig } from '@n8n/backend-common';
import { ExecutionDataJsonStore } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { AzureBlobConfig, AzureByteStore, ObjectStoreConfig } from '@n8n/blob-storage';
import { AzureBlobService } from '@n8n/blob-storage/azure-blob';
import { GlobalConfig } from '@n8n/config';
import { SystemTaskMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import {
	BinaryDataBlobManager,
	BinaryDataConfig,
	BinaryDataService,
	ExecutionContextHookRegistry,
	InstanceSettings,
	StorageConfig,
} from 'n8n-core';

import { DatabaseManager } from '@/binary-data/database.manager';
import { License } from '@/license';
import { DummySystemTask } from '@/scheduling/system-tasks/__tests__/dummy.task';
import { SystemTaskRunner } from '@/scheduling/system-tasks/system-task-runner';
import { ShutdownService } from '@/shutdown/shutdown.service';
import { TelemetryBufferFlushTask } from '@/telemetry/telemetry-buffer-flush.task';
import { UserAvatarStore } from '@/user-avatar/user-avatar-store';

import { BaseCommand } from '../base-command';

class TestCommand extends BaseCommand {
	async run() {}

	protected async initObjectStoreIfConfigured() {
		return undefined;
	}
}

mockInstance(GlobalConfig, {
	deployment: { type: 'default' },
	diagnostics: { enabled: true },
	executions: { mode: 'regular' },
	generic: { gracefulShutdownTimeout: 30 },
});
mockInstance(InstanceSettings);
mockInstance(ShutdownService);
mockInstance(ModulesConfig);
mockInstance(ModuleRegistry);
mockInstance(ExecutionContextHookRegistry);
const binaryDataService = mockInstance(BinaryDataService);
const executionDataJsonStore = mockInstance(ExecutionDataJsonStore);
const userAvatarStore = mockInstance(UserAvatarStore);
const azureBlobService = mockInstance(AzureBlobService);
mockInstance(DatabaseManager);
const licenseState = mockInstance(LicenseState);
const storageConfig = mockInstance(StorageConfig, { mode: 'database' });
const azureBlobConfig = mockInstance(AzureBlobConfig, { containerName: '' });
const logger = mockInstance(Logger);
// Keep one shared license mock so every test uses the same instance.
const license = mockInstance(License);
const binaryDataConfig = mockInstance(BinaryDataConfig);
const objectStoreConfig = mockInstance(ObjectStoreConfig);

afterEach(() => {
	vi.resetAllMocks();
});

describe('BaseCommand', () => {
	let exitSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.clearAllMocks();
		exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
	});

	afterEach(() => {
		exitSpy.mockRestore();
	});

	describe('initBinaryDataService', () => {
		it('should exit at boot when s3 write mode has no bucket name configured', async () => {
			binaryDataConfig.mode = 's3';
			license.isLicensed.mockReturnValue(true);
			objectStoreConfig.bucket = { name: '' } as ObjectStoreConfig['bucket'];

			await new TestCommand().initBinaryDataService();

			expect(logger.error).toHaveBeenCalledWith(
				expect.stringContaining('N8N_EXTERNAL_STORAGE_S3_BUCKET_NAME'),
			);
			expect(exitSpy).toHaveBeenCalledWith(1);
		});

		it('should not exit when s3 write mode has a bucket name configured', async () => {
			binaryDataConfig.mode = 's3';
			license.isLicensed.mockReturnValue(true);
			objectStoreConfig.bucket = { name: 'my-bucket' } as ObjectStoreConfig['bucket'];

			await new TestCommand().initBinaryDataService();

			expect(exitSpy).not.toHaveBeenCalled();
		});
	});
});

describe('logError', () => {
	const error = new Error('Something went wrong');
	error.stack = 'the stack';

	it('should log the error banner', () => {
		// @ts-expect-error Protected method
		new TestCommand().logError(error);

		expect(logger.error.mock.calls.flat()).toEqual([
			'\nGOT ERROR',
			'====================================',
			'Something went wrong',
			'the stack',
		]);
	});

	it('should log the summary before the error banner', () => {
		// @ts-expect-error Protected method
		new TestCommand().logError(error, 'Error updating database.');

		expect(logger.error.mock.calls.flat()).toEqual([
			'Error updating database.',
			'\nGOT ERROR',
			'====================================',
			'Something went wrong',
			'the stack',
		]);
	});
});

describe('initBinaryDataService', () => {
	it('should exit before the store starts when the write mode is not licensed', async () => {
		binaryDataConfig.mode = 's3';
		license.isLicensed.mockReturnValue(false);
		const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('process.exit');
		});

		try {
			await expect(new TestCommand().initBinaryDataService()).rejects.toThrow('process.exit');

			expect(exit).toHaveBeenCalledWith(1);
			expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('S3 binary data storage'));
			expect(binaryDataService.init).not.toHaveBeenCalled();
		} finally {
			exit.mockRestore();
		}
	});

	describe('Azure storage', () => {
		const deployment = Container.get(GlobalConfig).deployment;
		const originalDeploymentType = deployment.type;
		const executions = Container.get(GlobalConfig).executions;
		const originalExecutionsMode = executions.mode;

		let exit: ReturnType<typeof vi.spyOn>;

		beforeEach(() => {
			exit = vi.spyOn(process, 'exit').mockImplementation(() => {
				throw new Error('process.exit');
			});
			licenseState.isBinaryDataAzureLicensed.mockReturnValue(false);
			licenseState.isExecutionDataAzureLicensed.mockReturnValue(false);
			azureBlobConfig.containerName = 'n8n-data';
			azureBlobService.init.mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.restoreAllMocks();
			deployment.type = originalDeploymentType;
			executions.mode = originalExecutionsMode;
			binaryDataConfig.mode = 's3';
			storageConfig.mode = 'database';
			azureBlobConfig.containerName = '';
		});

		it.each([
			['binary data', 'regular', 'azure', 'database', 'filesystem', 'database'],
			['binary data', 'queue', 'azure', 'database', 'database', 'database'],
			['execution data', 'regular', 'filesystem', 'azure', 'filesystem', 'filesystem'],
			['execution data', 'queue', 'filesystem', 'azure', 'filesystem', 'database'],
			['binary and execution data', 'regular', 'azure', 'azure', 'filesystem', 'filesystem'],
			['binary and execution data', 'queue', 'azure', 'azure', 'database', 'database'],
		] as const)(
			'should start on n8n Cloud without a license and write new %s to the fallback mode (%s mode)',
			async (
				_label,
				executionsMode,
				initialBinaryMode,
				initialExecutionDataMode,
				expectedBinaryMode,
				expectedExecutionDataMode,
			) => {
				binaryDataConfig.mode = initialBinaryMode;
				storageConfig.mode = initialExecutionDataMode;
				deployment.type = 'cloud';
				executions.mode = executionsMode;

				await new TestCommand().initBinaryDataService();

				expect(exit).not.toHaveBeenCalled();
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('because this is an n8n Cloud deployment'),
				);
				expect(binaryDataConfig.mode).toBe(expectedBinaryMode);
				expect(storageConfig.mode).toBe(expectedExecutionDataMode);
				expect(azureBlobService.init).toHaveBeenCalledTimes(1);
				expect(binaryDataService.setManager).toHaveBeenCalledWith(
					'azure',
					expect.any(BinaryDataBlobManager),
				);
				expect(executionDataJsonStore.registerByteStore).toHaveBeenCalledWith(
					'az',
					expect.any(AzureByteStore),
				);
				expect(userAvatarStore.registerByteStore).toHaveBeenCalledWith(
					'az',
					expect.any(AzureByteStore),
				);
				expect(binaryDataService.init).toHaveBeenCalled();
			},
		);

		it('should still start on n8n Cloud in fallback mode when connecting to Azure fails', async () => {
			binaryDataConfig.mode = 'azure';
			storageConfig.mode = 'azure';
			deployment.type = 'cloud';
			executions.mode = 'regular';
			azureBlobService.init.mockRejectedValue(new Error('Azure unavailable'));

			await new TestCommand().initBinaryDataService();

			expect(exit).not.toHaveBeenCalled();
			expect(binaryDataService.setManager).not.toHaveBeenCalledWith('azure', expect.anything());
			expect(executionDataJsonStore.registerByteStore).not.toHaveBeenCalled();
			expect(userAvatarStore.registerByteStore).not.toHaveBeenCalled();
			expect(binaryDataService.init).toHaveBeenCalled();
		});

		it.each([
			['binary data', () => (binaryDataConfig.mode = 'azure')],
			['execution data', () => (storageConfig.mode = 'azure')],
		])(
			'should exit outside n8n Cloud when %s uses Azure without a license',
			async (_, useAzure) => {
				binaryDataConfig.mode = 'filesystem';
				useAzure();
				deployment.type = 'default';

				await expect(new TestCommand().initBinaryDataService()).rejects.toThrow('process.exit');

				expect(exit).toHaveBeenCalledWith(1);
				expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Azure Blob'));
				expect(binaryDataService.init).not.toHaveBeenCalled();
			},
		);

		it.each([
			[
				'binary data',
				() => {
					binaryDataConfig.mode = 'azure';
					licenseState.isBinaryDataAzureLicensed.mockReturnValue(true);
				},
			],
			[
				'execution data',
				() => {
					binaryDataConfig.mode = 'filesystem';
					storageConfig.mode = 'azure';
					licenseState.isExecutionDataAzureLicensed.mockReturnValue(true);
				},
			],
		])('should exit when %s uses licensed Azure without a container name', async (_, configure) => {
			configure();
			azureBlobConfig.containerName = '';

			await expect(new TestCommand().initBinaryDataService()).rejects.toThrow('process.exit');

			expect(exit).toHaveBeenCalledWith(1);
			expect(logger.error).toHaveBeenCalledWith(
				expect.stringContaining('N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME'),
			);
			expect(binaryDataService.init).not.toHaveBeenCalled();
		});
	});
});

describe('initSystemTasks', () => {
	const diagnostics = Container.get(GlobalConfig).diagnostics;
	const originalDiagnosticsEnabled = diagnostics.enabled;

	const setDiagnostics = (enabled: boolean) => {
		diagnostics.enabled = enabled;
	};

	afterEach(() => {
		diagnostics.enabled = originalDiagnosticsEnabled;
	});

	it('should register the shared tasks and the own tasks, then start the runner', async () => {
		setDiagnostics(true);
		const metadata = mockInstance(SystemTaskMetadata);
		const runner = mockInstance(SystemTaskRunner);

		// @ts-expect-error Protected method
		await new TestCommand().initSystemTasks([DummySystemTask]);

		expect(metadata.register.mock.calls.flat()).toEqual([
			TelemetryBufferFlushTask,
			DummySystemTask,
		]);
		expect(runner.init).toHaveBeenCalledTimes(1);
	});

	it('should leave out the telemetry buffer flush when diagnostics are off', async () => {
		setDiagnostics(false);
		const metadata = mockInstance(SystemTaskMetadata);
		const runner = mockInstance(SystemTaskRunner);

		// @ts-expect-error Protected method
		await new TestCommand().initSystemTasks([DummySystemTask]);

		expect(metadata.register.mock.calls.flat()).toEqual([DummySystemTask]);
		expect(runner.init).toHaveBeenCalledTimes(1);
	});
});

describe('keepsDerivedInstanceId', () => {
	class SeedingCommand extends TestCommand {
		override seedsInstanceIdentity = true;
	}

	it('should keep the derived ID for a command that does not seed, without reading the certificate', async () => {
		// @ts-expect-error Protected method
		expect(await new TestCommand().keepsDerivedInstanceId()).toBe(true);
		expect(license.loadCertStr).not.toHaveBeenCalled();
	});

	it('should keep the derived ID for a seeding command when a license certificate exists', async () => {
		license.loadCertStr.mockResolvedValue('cert');

		// @ts-expect-error Protected method
		expect(await new SeedingCommand().keepsDerivedInstanceId()).toBe(true);
	});

	it('should not keep the derived ID for a seeding command without a license certificate', async () => {
		license.loadCertStr.mockResolvedValue('');

		// @ts-expect-error Protected method
		expect(await new SeedingCommand().keepsDerivedInstanceId()).toBe(false);
	});

	it('should keep the derived ID when the certificate check fails, so a licensed install keeps its ID', async () => {
		license.loadCertStr.mockRejectedValue(new Error('permission denied'));

		// @ts-expect-error Protected method
		expect(await new SeedingCommand().keepsDerivedInstanceId()).toBe(true);
		expect(logger.warn).toHaveBeenCalled();
	});
});
