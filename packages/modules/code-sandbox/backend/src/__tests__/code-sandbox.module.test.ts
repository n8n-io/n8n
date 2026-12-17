import { mockLogger } from '@n8n/backend-test-utils';
import { CodeExecutionBackend } from '@n8n/backend-services';
import type { CodeSandboxConfig } from '@n8n/config';
import { LifecycleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { CodeSandboxBackend } from '../code-sandbox-backend';
import { CodeSandboxModule } from '../code-sandbox.module';
import { InvalidCodeSandboxConfigError } from '../errors/invalid-code-sandbox-config.error';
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
});
