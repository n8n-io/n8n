import { Logger } from '@n8n/backend-common';
import { mockLogger } from '@n8n/backend-test-utils';
import { CodeExecutionBackend } from '@n8n/backend-services';
import { CodeSandboxConfig } from '@n8n/config';
import { LifecycleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { CodeSandboxBackend } from '../code-sandbox-backend';
import { CodeSandboxClient } from '../code-sandbox-client';
import { CodeSandboxModule } from '../code-sandbox.module';
import { InvalidCodeSandboxConfigError } from '../errors/invalid-code-sandbox-config.error';
import { GroupDrainBatch } from '../group-drain-batch';
import { ScopeClient } from '../scope-client';

describe('CodeSandboxModule', () => {
	beforeEach(() => {
		Container.reset();
		vi.restoreAllMocks();
	});

	it('sets the code sandbox backend as the code execution backend', async () => {
		const config = mock<CodeSandboxConfig>({
			url: 'https://code-sandbox.example.com',
			apiKey: 'secret',
			jsRuntimeVolumeUrl: '',
		});

		Container.set(ScopeClient, mock<ScopeClient>());
		Container.set(GroupDrainBatch, mock<GroupDrainBatch>());

		await new CodeSandboxModule(mockLogger(), config).start();

		expect(Container.get(CodeExecutionBackend)).toBeInstanceOf(CodeSandboxBackend);
	});

	it('fails to start with an invalid config', async () => {
		const config = mock<CodeSandboxConfig>({ url: '', apiKey: '', jsRuntimeVolumeUrl: '' });
		const module = new CodeSandboxModule(mockLogger(), config);
		const set = vi.spyOn(Container, 'set');

		await expect(module.start()).rejects.toThrow(InvalidCodeSandboxConfigError);
		expect(set).not.toHaveBeenCalled();
	});

	it('registers the lifecycle handler when it starts', async () => {
		const config = mock<CodeSandboxConfig>({
			url: 'https://code-sandbox.example.com',
			apiKey: 'secret',
			jsRuntimeVolumeUrl: '',
		});
		vi.resetModules();
		Container.set(ScopeClient, mock<ScopeClient>());
		Container.set(GroupDrainBatch, mock<GroupDrainBatch>());

		await new CodeSandboxModule(mockLogger(), config).start();

		expect(Container.get(LifecycleMetadata).getHandlers()).toEqual([
			expect.objectContaining({
				eventName: 'workflowExecuteAfter',
				methodName: 'closeExecutionGroup',
				handlerClass: expect.objectContaining({ name: 'CodeSandboxLifecycleHandler' }),
			}),
		]);
	});

	it('registers no lifecycle handler when the package is only imported', async () => {
		vi.resetModules();

		await import('../index.js');

		expect(Container.get(LifecycleMetadata).getHandlers()).toEqual([]);
	});

	describe('group drains only', () => {
		const validSettings = {
			url: 'https://code-sandbox.example.com',
			apiKey: 'secret',
			jsRuntimeVolumeUrl: '',
		};

		afterEach(() => {
			vi.useRealTimers();
		});

		it('starts no code execution backend and no lifecycle handler, and logs no warning', async () => {
			vi.resetModules();
			Container.set(ScopeClient, mock<ScopeClient>());
			Container.set(GroupDrainBatch, mock<GroupDrainBatch>());
			const set = vi.spyOn(Container, 'set');
			const logger = mockLogger();

			new CodeSandboxModule(logger, mock<CodeSandboxConfig>(validSettings)).startGroupDrains();
			await vi.dynamicImportSettled();

			expect(set).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
			expect(Container.get(LifecycleMetadata).getHandlers()).toEqual([]);
		});

		it.each([
			['no URL', { ...validSettings, url: '' }],
			['no API key', { ...validSettings, apiKey: '' }],
		])('refuses to start with %s', (_name, settings) => {
			const module = new CodeSandboxModule(mockLogger(), mock<CodeSandboxConfig>(settings));

			expect(() => module.startGroupDrains()).toThrow(InvalidCodeSandboxConfigError);
		});

		it('refuses to start when the part that sends group drains cannot be built', () => {
			Container.set(CodeSandboxConfig, mock<CodeSandboxConfig>({ ...validSettings, url: '' }));
			const module = new CodeSandboxModule(mockLogger(), mock<CodeSandboxConfig>(validSettings));

			expect(() => module.startGroupDrains()).toThrow('Sandbox service URL is not configured');
		});

		it('drains the group of a globally unique execution id', async () => {
			vi.useFakeTimers();
			const client = mock<CodeSandboxClient>();
			client.drainGroups.mockResolvedValue();
			Container.set(CodeSandboxClient, client);
			Container.set(InstanceSettings, mock<InstanceSettings>({ instanceId: 'instance-1' }));
			Container.set(Logger, mockLogger());
			const module = new CodeSandboxModule(mockLogger(), mock<CodeSandboxConfig>(validSettings));

			module
				.startGroupDrains()
				.closeGloballyUniqueExecutionGroup('019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12');
			await vi.advanceTimersByTimeAsync(1_000);

			expect(client.drainGroups).toHaveBeenCalledExactlyOnceWith(
				['e:019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12'],
				expect.any(AbortSignal),
			);
		});
	});

	describe('last group drains', () => {
		const config = mock<CodeSandboxConfig>({
			url: 'https://code-sandbox.example.com',
			apiKey: 'secret',
			jsRuntimeVolumeUrl: '',
		});
		let groupDrainBatch: ReturnType<typeof mock<GroupDrainBatch>>;

		beforeEach(() => {
			groupDrainBatch = mock<GroupDrainBatch>();
			Container.set(GroupDrainBatch, groupDrainBatch);
			Container.set(ScopeClient, mock<ScopeClient>());
		});

		it('sends the last group drains after the start of the group drains', async () => {
			const module = new CodeSandboxModule(mockLogger(), config);
			module.startGroupDrains();

			await module.sendLastGroupDrains();

			expect(groupDrainBatch.sendLastGroups).toHaveBeenCalledOnce();
		});

		it('sends the last group drains after the full start', async () => {
			const module = new CodeSandboxModule(mockLogger(), config);
			await module.start();

			await module.sendLastGroupDrains();

			expect(groupDrainBatch.sendLastGroups).toHaveBeenCalledOnce();
		});

		it('builds no batch and sends nothing when the module did not start', async () => {
			const get = vi.spyOn(Container, 'get');

			await new CodeSandboxModule(mockLogger(), config).sendLastGroupDrains();

			expect(get).not.toHaveBeenCalled();
			expect(groupDrainBatch.sendLastGroups).not.toHaveBeenCalled();
		});
	});
});
