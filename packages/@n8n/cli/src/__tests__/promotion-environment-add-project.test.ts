import type { Config } from '@oclif/core';
import { describe, it, expect, vi, afterEach } from 'vitest';

import type { N8nClient } from '../client';
import PromotionEnvironmentAddProject from '../commands/promotion-environment/add-project';

interface AddProjectFlags {
	json?: boolean;
	quiet?: boolean;
	format?: string;
}

interface AddProjectInternals {
	parse: () => Promise<{ args: { id: string; projectId: string }; flags: AddProjectFlags }>;
	getClient: () => N8nClient;
	log: (message: string) => void;
	logToStderr: (message: string) => void;
}

const WARNING = 'The repository of the default environment still holds the project.';

function stubCommand(flags: AddProjectFlags) {
	const command = new PromotionEnvironmentAddProject([], {} as Config);
	const internals = command as unknown as AddProjectInternals;
	vi.spyOn(internals, 'parse').mockResolvedValue({
		args: { id: 'env-1', projectId: 'proj-1' },
		flags,
	});
	vi.spyOn(internals, 'getClient').mockReturnValue({
		addProjectToPromotionEnvironment: vi.fn().mockResolvedValue({
			environmentId: 'env-1',
			projectId: 'proj-1',
			warnings: [{ message: WARNING }],
		}),
	} as unknown as N8nClient);
	const stdout = vi.spyOn(internals, 'log').mockImplementation(() => {});
	const stderr = vi.spyOn(internals, 'logToStderr').mockImplementation(() => {});
	return { command, stdout, stderr };
}

describe('promotion-environment add-project command', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('prints the warning on stderr and leaves it out of the table', async () => {
		const { command, stdout, stderr } = stubCommand({ format: 'table' });

		await command.run();

		expect(stderr).toHaveBeenCalledWith(`Warning: ${WARNING}`);
		expect(stdout.mock.calls.join('\n')).not.toContain(WARNING);
	});

	it('keeps the warning in the JSON output only', async () => {
		const { command, stdout, stderr } = stubCommand({ json: true });

		await command.run();

		expect(stderr).not.toHaveBeenCalled();
		expect(JSON.parse(String(stdout.mock.calls[0][0]))).toEqual({
			environmentId: 'env-1',
			projectId: 'proj-1',
			warnings: [{ message: WARNING }],
		});
	});

	it('prints nothing with --quiet', async () => {
		const { command, stdout, stderr } = stubCommand({ quiet: true, format: 'table' });

		await command.run();

		expect(stderr).not.toHaveBeenCalled();
		expect(stdout).not.toHaveBeenCalled();
	});
});
