import type { Config } from '@oclif/core';
import { describe, it, expect, vi, afterEach } from 'vitest';

import type { N8nClient } from '../client';
import PromotionEnvironmentCreate from '../commands/promotion-environment/create';
import PromotionEnvironmentUpdate from '../commands/promotion-environment/update';

const WARNING =
	'Warning: createBranchOnPromotion has no effect with a git provider. Promotion reviews need a gitlab provider. This environment pushes to the base branch.';

/** The command methods we stub to isolate behaviour from oclif/networking. */
interface WriteInternals {
	parse: () => Promise<{ args: { id?: string }; flags: Record<string, unknown> }>;
	getClient: () => N8nClient;
	readInput: () => string;
	output: (data: unknown) => void;
	logToStderr: (message: string) => void;
}

function savedEnvironment(providerType: 'git' | 'gitlab', createBranchOnPromotion: boolean) {
	return {
		id: 'env-1',
		direction: 'promote',
		provider: { id: 'prov-1', type: providerType },
		settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion },
	};
}

async function runWrite(operation: 'create' | 'update', saved: unknown) {
	const command =
		operation === 'create'
			? new PromotionEnvironmentCreate([], {} as Config)
			: new PromotionEnvironmentUpdate([], {} as Config);
	const internals = command as unknown as WriteInternals;

	// Bypass oclif arg parsing, connection setup, and rendering.
	vi.spyOn(internals, 'parse').mockResolvedValue({ args: { id: 'env-1' }, flags: {} });
	vi.spyOn(internals, 'readInput').mockReturnValue('{}');
	vi.spyOn(internals, 'getClient').mockReturnValue({
		createPromotionEnvironment: vi.fn().mockResolvedValue(saved),
		updatePromotionEnvironment: vi.fn().mockResolvedValue(saved),
	} as unknown as N8nClient);
	const output = vi.spyOn(internals, 'output').mockImplementation(() => {});
	const logToStderr = vi.spyOn(internals, 'logToStderr').mockImplementation(() => {});

	await command.run();

	return { output, stderr: logToStderr.mock.calls.map(([line]) => line) };
}

describe.each(['create', 'update'] as const)('promotion-environment %s command', (operation) => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('warns on stderr when a git environment has the review setting on', async () => {
		const saved = savedEnvironment('git', true);

		const { output, stderr } = await runWrite(operation, saved);

		// The saved environment still goes to stdout, so a script can read it.
		expect(output).toHaveBeenCalledWith(saved, expect.anything());
		expect(stderr).toEqual([WARNING]);
	});

	it.each([
		{
			setup: 'a git environment with the review setting off',
			saved: savedEnvironment('git', false),
		},
		{
			setup: 'a gitlab environment with the review setting on',
			saved: savedEnvironment('gitlab', true),
		},
		{
			setup: 'an Apply environment',
			saved: {
				id: 'env-1',
				direction: 'apply',
				provider: { id: 'prov-1', type: 'git' },
				settings: { schemaVersion: 1, branchName: 'main' },
			},
		},
	])('prints no warning for $setup', async ({ saved }) => {
		const { stderr } = await runWrite(operation, saved);

		expect(stderr).toEqual([]);
	});
});
