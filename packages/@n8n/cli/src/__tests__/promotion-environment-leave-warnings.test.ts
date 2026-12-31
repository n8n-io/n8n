import type { Config } from '@oclif/core';
import { describe, it, expect, vi, afterEach } from 'vitest';

import type { N8nClient } from '../client';
import PromotionEnvironmentDelete from '../commands/promotion-environment/delete';
import PromotionEnvironmentRemoveProject from '../commands/promotion-environment/remove-project';

interface CommandInternals {
	parse: () => Promise<{ args: Record<string, string>; flags: Record<string, unknown> }>;
	getClient: () => N8nClient;
	log: (message: string) => void;
	logToStderr: (message: string) => void;
	exit: (code: number) => void;
}

const WARNING = 'The files of the project are still in the repository.';

const COMMANDS = [
	{
		title: 'remove-project',
		commandClass: PromotionEnvironmentRemoveProject,
		args: { id: 'env-1', projectId: 'proj-1' },
		clientArgs: ['env-1', 'proj-1'],
		method: 'removeProjectFromPromotionEnvironment',
		json: { id: 'env-1', projectId: 'proj-1', removed: true },
		success: 'Project proj-1 unlinked from promotion environment env-1.',
	},
	{
		title: 'delete',
		commandClass: PromotionEnvironmentDelete,
		args: { id: 'env-1' },
		clientArgs: ['env-1'],
		method: 'deletePromotionEnvironment',
		json: { id: 'env-1', deleted: true },
		success: 'Promotion environment env-1 deleted.',
	},
] as const;

function stubCommand(
	{ commandClass, args, method }: (typeof COMMANDS)[number],
	flags: Record<string, unknown>,
	result: unknown = { warnings: [{ message: WARNING }] },
) {
	const command = new commandClass([], {} as Config);
	const internals = command as unknown as CommandInternals;
	vi.spyOn(internals, 'parse').mockResolvedValue({ args, flags });
	const send = vi.fn().mockResolvedValue(result);
	vi.spyOn(internals, 'getClient').mockReturnValue({ [method]: send } as unknown as N8nClient);
	vi.spyOn(internals, 'exit').mockImplementation(() => {});
	const stdout = vi.spyOn(internals, 'log').mockImplementation(() => {});
	const stderr = vi.spyOn(internals, 'logToStderr').mockImplementation(() => {});
	return { command, send, stdout, stderr };
}

describe.each(COMMANDS)('promotion-environment $title', (command) => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('sends the request, prints the warning on stderr and keeps the success line on stdout', async () => {
		const { command: run, send, stdout, stderr } = stubCommand(command, { format: 'table' });

		await run.run();

		expect(send).toHaveBeenCalledWith(...command.clientArgs);
		expect(stderr).toHaveBeenCalledWith(`Warning: ${WARNING}`);
		const output = stdout.mock.calls.join('\n');
		expect(output).toContain(command.success);
		expect(output).not.toContain(WARNING);
	});

	it('keeps the warning in the JSON output only', async () => {
		const { command: run, stdout, stderr } = stubCommand(command, { json: true });

		await run.run();

		expect(stderr).not.toHaveBeenCalled();
		expect(JSON.parse(String(stdout.mock.calls[0][0]))).toEqual({
			...command.json,
			warnings: [{ message: WARNING }],
		});
	});

	it('prints nothing with --quiet', async () => {
		const { command: run, stdout, stderr } = stubCommand(command, { quiet: true });

		await run.run();

		expect(stderr).not.toHaveBeenCalled();
		expect(stdout).not.toHaveBeenCalled();
	});

	it('prints no warning when an older server answers without a body', async () => {
		const { command: run, stdout, stderr } = stubCommand(command, { json: true }, null);

		await run.run();

		expect(stderr).not.toHaveBeenCalled();
		expect(JSON.parse(String(stdout.mock.calls[0][0]))).toEqual(command.json);
	});
});
