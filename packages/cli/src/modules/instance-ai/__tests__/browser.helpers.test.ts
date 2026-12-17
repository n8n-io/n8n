import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { User, UserRepository } from '@n8n/db';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { CredentialsOverwrites } from '@/credentials-overwrites';

import type { ToolDefinition } from '@n8n/mcp-browser';
import { z } from 'zod/v3';

import {
	createBrowserCredential,
	createBrowserWorkDir,
	createInMemorySecretsBuffer,
	executeBrowserTool,
	toBrowserMcpTool,
} from '../browser/browser.helpers';

vi.mock('node:fs/promises', () => ({ mkdir: vi.fn().mockResolvedValue(undefined) }));

describe('createInMemorySecretsBuffer', () => {
	it('keeps the fields captured for each credential apart', () => {
		const buffer = createInMemorySecretsBuffer();

		buffer.capture('acme', 'apiKey', 'key-1');
		buffer.capture('acme', 'apiSecret', 'secret-1');
		buffer.capture('other', 'apiKey', 'key-2');

		expect(buffer.getFields('acme')).toEqual(
			new Map([
				['apiKey', 'key-1'],
				['apiSecret', 'secret-1'],
			]),
		);
		expect(buffer.getFields('other')).toEqual(new Map([['apiKey', 'key-2']]));
	});

	it('forgets a credential once it is cleared', () => {
		const buffer = createInMemorySecretsBuffer();
		buffer.capture('acme', 'apiKey', 'key-1');

		buffer.clear('acme');

		expect(buffer.getFields('acme')).toBeUndefined();
	});
});

describe('createBrowserCredential', () => {
	const payload = { name: 'Acme API', type: 'httpHeaderAuth', data: { value: 'secret' } };
	const userRepository = mock<UserRepository>();
	const credentialsService = mock<CredentialsService>();
	const eventService = mock<EventService>();
	const credentialsOverwrites = mock<CredentialsOverwrites>();
	const logger = mock<Logger>();
	const deps = { userRepository, credentialsService, credentialsOverwrites, eventService, logger };

	beforeEach(() => {
		vi.clearAllMocks();
		credentialsService.findCredentialOwningProject.mockResolvedValue(undefined);
	});

	it('creates the credential as the user', async () => {
		const user = mock<User>({ id: 'user-1' });
		userRepository.findOne.mockResolvedValue(user);
		credentialsService.createUnmanagedCredential.mockResolvedValue({ id: 'cred-1' } as never);

		const result = await createBrowserCredential(deps, 'user-1', payload);

		expect(result).toEqual({ credentialId: 'cred-1' });
		expect(userRepository.findOne).toHaveBeenCalledWith({
			where: { id: 'user-1' },
			relations: ['role'],
		});
		expect(credentialsService.createUnmanagedCredential).toHaveBeenCalledWith(payload, user);
	});

	it('records the credential in the audit log under the user', async () => {
		const user = mock<User>({ id: 'user-1' });
		userRepository.findOne.mockResolvedValue(user);
		credentialsService.createUnmanagedCredential.mockResolvedValue({
			id: 'cred-1',
			name: 'Acme API',
			type: 'httpHeaderAuth',
		} as never);
		credentialsService.findCredentialOwningProject.mockResolvedValue({
			id: 'project-1',
			type: 'personal',
		} as never);
		credentialsOverwrites.supportsManagedAuth.mockReturnValue(true);
		credentialsOverwrites.usesManagedAuth.mockReturnValue(false);
		credentialsOverwrites.getManagedAppVersion.mockReturnValue(2);

		await createBrowserCredential(deps, 'user-1', payload);

		expect(credentialsService.findCredentialOwningProject).toHaveBeenCalledWith('cred-1');
		expect(eventService.emit).toHaveBeenCalledWith('credentials-created', {
			user,
			credentialType: 'httpHeaderAuth',
			credentialId: 'cred-1',
			credentialName: 'Acme API',
			credentialDescriptionLength: 0,
			publicApi: false,
			projectId: 'project-1',
			projectType: 'personal',
			isDynamic: false,
			usesExternalSecrets: false,
			jweEnabled: false,
			supportsManagedAuth: true,
			usesManagedAuth: false,
			managedAppVersion: 2,
		});
		expect(credentialsOverwrites.usesManagedAuth).toHaveBeenCalledWith(
			'httpHeaderAuth',
			payload.data,
		);
	});

	it('reports the saved credential when its project cannot be read', async () => {
		const user = mock<User>({ id: 'user-1' });
		userRepository.findOne.mockResolvedValue(user);
		credentialsService.createUnmanagedCredential.mockResolvedValue({
			id: 'cred-1',
			name: 'Acme API',
			type: 'httpHeaderAuth',
		} as never);
		credentialsService.findCredentialOwningProject.mockRejectedValue(new Error('db down'));

		const result = await createBrowserCredential(deps, 'user-1', payload);

		expect(result).toEqual({ credentialId: 'cred-1' });
		expect(eventService.emit).toHaveBeenCalledWith(
			'credentials-created',
			expect.objectContaining({ credentialId: 'cred-1', projectId: undefined }),
		);
		expect(logger.warn).toHaveBeenCalledWith('Failed to read the project of a browser credential', {
			credentialId: 'cred-1',
			error: 'db down',
		});
	});

	it('creates nothing when the user does not exist', async () => {
		userRepository.findOne.mockResolvedValue(null);

		await expect(createBrowserCredential(deps, 'user-1', payload)).rejects.toThrow(
			'User for browser session not found',
		);
		expect(credentialsService.createUnmanagedCredential).not.toHaveBeenCalled();
		expect(eventService.emit).not.toHaveBeenCalled();
	});
});

describe('executeBrowserTool', () => {
	const toolContext = { dir: '/tmp' };

	function fakeTool(execute: ToolDefinition['execute']) {
		return {
			name: 'browser_click',
			inputSchema: z.object({ ref: z.string() }),
			execute: vi.fn(execute),
		} as unknown as ToolDefinition & { execute: ReturnType<typeof vi.fn> };
	}

	it.each([
		['an error', true, { isError: true }],
		['a success', undefined, {}],
	])(
		'returns %s whose content is not in the MCP shape as JSON text',
		async (_case, isError, expected) => {
			const content = [{ type: 'unsupported', data: 1 }];
			const tool = fakeTool(async () => ({ content, isError }) as never);

			const result = await executeBrowserTool(tool, { ref: 'e1' }, toolContext);

			expect(result).toEqual({
				content: [{ type: 'text', text: JSON.stringify(content) }],
				...expected,
			});
		},
	);

	it('runs the tool with the parsed arguments', async () => {
		const tool = fakeTool(async () => ({ content: [{ type: 'text', text: 'clicked' }] }));

		const result = await executeBrowserTool(tool, { ref: 'e1' }, toolContext);

		expect(result).toEqual({ content: [{ type: 'text', text: 'clicked' }] });
		expect(tool.execute).toHaveBeenCalledWith({ ref: 'e1' }, toolContext);
	});

	it('returns the access result without running the tool', async () => {
		const tool = fakeTool(async () => ({ content: [] }));
		const denied = { content: [{ type: 'text' as const, text: 'denied' }], isError: true };
		const checkAccess = vi.fn().mockResolvedValue(denied);

		const result = await executeBrowserTool(tool, { ref: 'e1' }, toolContext, checkAccess);

		expect(result).toBe(denied);
		expect(checkAccess).toHaveBeenCalledWith({ ref: 'e1' });
		expect(tool.execute).not.toHaveBeenCalled();
	});

	it('returns an error for arguments that do not parse, without checking access', async () => {
		const tool = fakeTool(async () => ({ content: [] }));
		const checkAccess = vi.fn();

		const result = await executeBrowserTool(tool, { ref: 1 }, toolContext, checkAccess);

		expect(result.isError).toBe(true);
		expect(checkAccess).not.toHaveBeenCalled();
	});

	it('keeps the text of a thrown value that is not an Error', async () => {
		const tool = fakeTool(async () => {
			// eslint-disable-next-line @typescript-eslint/only-throw-error
			throw 'browser went away';
		});

		const result = await executeBrowserTool(tool, { ref: 'e1' }, toolContext);

		expect(result).toEqual({
			content: [{ type: 'text', text: 'browser went away' }],
			isError: true,
		});
	});
});

describe('createBrowserWorkDir', () => {
	it('creates a folder for the user under the given folder name', async () => {
		const workDir = await createBrowserWorkDir('n8n-instance-ai-cloud-browser', 'user-1');

		const expected = join(tmpdir(), 'n8n-instance-ai-cloud-browser', 'user-1');
		expect(workDir).toBe(expected);
		expect(mkdir).toHaveBeenCalledWith(expected, { recursive: true });
	});

	it.each([
		['the folder name', '../outside', 'user-1'],
		['the user id', 'n8n-instance-ai-browser', '../n8n-instance-ai-cloud-browser'],
	])('refuses %s when it leaves its parent folder', async (_, folderName, userId) => {
		vi.mocked(mkdir).mockClear();

		await expect(createBrowserWorkDir(folderName, userId)).rejects.toThrow('Path traversal');
		expect(mkdir).not.toHaveBeenCalled();
	});
});

describe('toBrowserMcpTool', () => {
	it('converts a tool with an object input schema', () => {
		const tool = {
			name: 'browser_click',
			description: 'Click',
			inputSchema: z.object({ ref: z.string() }),
		} as unknown as ToolDefinition;

		expect(toBrowserMcpTool(tool)).toEqual(
			expect.objectContaining({ name: 'browser_click', annotations: { category: 'browser' } }),
		);
	});

	it('gives nothing for an input schema that has no MCP form', () => {
		const tool = {
			name: 'browser_odd',
			description: 'Odd',
			inputSchema: z.string(),
		} as unknown as ToolDefinition;

		expect(toBrowserMcpTool(tool)).toBeUndefined();
	});
});
