import { Config } from '@oclif/core';
import { describe, it, expect, vi, afterEach } from 'vitest';

import type { N8nClient } from '../client';
import PromotionEnvironmentAddProject from '../commands/promotion-environment/add-project';
import PromotionEnvironmentConnect from '../commands/promotion-environment/connect';
import PromotionEnvironmentCreate from '../commands/promotion-environment/create';
import PromotionEnvironmentDelete from '../commands/promotion-environment/delete';
import PromotionEnvironmentDisconnect from '../commands/promotion-environment/disconnect';
import PromotionEnvironmentGet from '../commands/promotion-environment/get';
import PromotionEnvironmentListChanges from '../commands/promotion-environment/list-changes';
import PromotionEnvironmentListProjects from '../commands/promotion-environment/list-projects';
import PromotionEnvironmentPromoteCheck from '../commands/promotion-environment/promote-check';
import PromotionEnvironmentRemoveProject from '../commands/promotion-environment/remove-project';
import PromotionEnvironmentUpdate from '../commands/promotion-environment/update';
import PromotionProviderDelete from '../commands/promotion-provider/delete';
import PromotionProviderGet from '../commands/promotion-provider/get';
import PromotionProviderList from '../commands/promotion-provider/list';
import PromotionProviderListBranches from '../commands/promotion-provider/list-branches';
import PromotionProviderListRepositories from '../commands/promotion-provider/list-repositories';
import PromotionProviderUpdate from '../commands/promotion-provider/update';
import PromotionReviewGet from '../commands/promotion-review/get';
import PromotionReviewList from '../commands/promotion-review/list';
import PromotionSettingsGet from '../commands/promotion-settings/get';
import PromotionSettingsUpdate from '../commands/promotion-settings/update';
import { commands } from '../index';

type CommandClass = new (argv: string[], config: Config) => { run: () => Promise<void> };

function instantiate(commandClass: CommandClass) {
	return new commandClass([], {} as Config);
}

/** The command methods we stub to isolate behaviour from oclif/networking. */
interface Internals {
	parse: () => Promise<{ args: Record<string, string>; flags: Record<string, unknown> }>;
	readInput: () => string;
	getClient: () => N8nClient;
	output: (data: unknown) => void;
	succeed: (message: string, ...rest: unknown[]) => void;
	logToStderr: (message: string) => void;
}

const INPUT = '{"name":"Example"}';
const BODY = { name: 'Example' };

/** Runs a command against a client that has only the given methods. */
async function runCommand(
	commandClass: CommandClass,
	{
		args = {},
		flags = {},
		client,
	}: {
		args?: Record<string, string>;
		flags?: Record<string, unknown>;
		client: Record<string, unknown>;
	},
) {
	const command = instantiate(commandClass);
	const internals = command as unknown as Internals;

	vi.spyOn(internals, 'parse').mockResolvedValue({ args, flags });
	vi.spyOn(internals, 'readInput').mockReturnValue(INPUT);
	vi.spyOn(internals, 'getClient').mockReturnValue(client as unknown as N8nClient);
	vi.spyOn(internals, 'succeed').mockImplementation(() => {});
	const output = vi.spyOn(internals, 'output').mockImplementation(() => {});
	const logToStderr = vi.spyOn(internals, 'logToStderr').mockImplementation(() => {});

	await command.run();

	return { output, stderr: logToStderr.mock.calls.map(([line]) => line) };
}

interface WiringCase {
	title: string;
	commandClass: CommandClass;
	args?: Record<string, string>;
	flags?: Record<string, unknown>;
	/** The one client method the command may call. */
	method: string;
	callArgs: unknown[];
}

const CASES: WiringCase[] = [
	{
		title: 'promotion-provider get',
		commandClass: PromotionProviderGet,
		args: { id: 'prov-1' },
		method: 'getPromotionProvider',
		callArgs: ['prov-1'],
	},
	{
		title: 'promotion-provider list',
		commandClass: PromotionProviderList,
		flags: { limit: 5 },
		method: 'listPromotionProviders',
		callArgs: [5],
	},
	{
		title: 'promotion-provider list-repositories',
		commandClass: PromotionProviderListRepositories,
		args: { id: 'prov-1' },
		flags: { search: 'flows', limit: 5 },
		method: 'listPromotionProviderRepositories',
		callArgs: ['prov-1', 'flows', 5],
	},
	{
		title: 'promotion-provider list-branches',
		commandClass: PromotionProviderListBranches,
		args: { id: 'prov-1', repository: 'acme/flows' },
		flags: { search: 'release', limit: 5 },
		method: 'listPromotionProviderBranches',
		callArgs: ['prov-1', 'acme/flows', 'release', 5],
	},
	{
		title: 'promotion-provider update',
		commandClass: PromotionProviderUpdate,
		args: { id: 'prov-1' },
		method: 'updatePromotionProvider',
		callArgs: ['prov-1', BODY],
	},
	{
		title: 'promotion-provider delete',
		commandClass: PromotionProviderDelete,
		args: { id: 'prov-1' },
		method: 'deletePromotionProvider',
		callArgs: ['prov-1'],
	},
	{
		title: 'promotion-review list',
		commandClass: PromotionReviewList,
		flags: { state: 'closed', limit: 5 },
		method: 'listPromotionReviews',
		callArgs: ['closed', 5],
	},
	{
		title: 'promotion-review get',
		commandClass: PromotionReviewGet,
		args: { id: 'rev-1' },
		method: 'getPromotionReview',
		callArgs: ['rev-1'],
	},
	{
		title: 'promotion-environment get',
		commandClass: PromotionEnvironmentGet,
		args: { id: 'env-1' },
		method: 'getPromotionEnvironment',
		callArgs: ['env-1'],
	},
	{
		title: 'promotion-environment create',
		commandClass: PromotionEnvironmentCreate,
		method: 'createPromotionEnvironment',
		callArgs: [BODY],
	},
	{
		title: 'promotion-environment update',
		commandClass: PromotionEnvironmentUpdate,
		args: { id: 'env-1' },
		method: 'updatePromotionEnvironment',
		callArgs: ['env-1', BODY],
	},
	{
		title: 'promotion-environment delete',
		commandClass: PromotionEnvironmentDelete,
		args: { id: 'env-1' },
		method: 'deletePromotionEnvironment',
		callArgs: ['env-1'],
	},
	{
		title: 'promotion-environment connect',
		commandClass: PromotionEnvironmentConnect,
		args: { id: 'env-1' },
		method: 'connectPromotionCheckout',
		callArgs: ['env-1'],
	},
	{
		title: 'promotion-environment disconnect',
		commandClass: PromotionEnvironmentDisconnect,
		args: { id: 'env-1' },
		method: 'disconnectPromotionCheckout',
		callArgs: ['env-1'],
	},
	{
		title: 'promotion-environment list-projects',
		commandClass: PromotionEnvironmentListProjects,
		args: { id: 'env-1' },
		method: 'listPromotionEnvironmentProjects',
		callArgs: ['env-1'],
	},
	{
		title: 'promotion-environment list-changes',
		commandClass: PromotionEnvironmentListChanges,
		args: { projectId: 'proj-1', direction: 'promote' },
		method: 'listProjectPromotionChanges',
		callArgs: ['proj-1', 'promote'],
	},
	{
		title: 'promotion-environment promote-check',
		commandClass: PromotionEnvironmentPromoteCheck,
		args: { id: 'env-1' },
		method: 'getPromoteCheck',
		callArgs: ['env-1'],
	},
	{
		title: 'promotion-environment add-project',
		commandClass: PromotionEnvironmentAddProject,
		args: { id: 'env-1', projectId: 'proj-1' },
		method: 'addProjectToPromotionEnvironment',
		callArgs: ['env-1', 'proj-1'],
	},
	{
		title: 'promotion-environment remove-project',
		commandClass: PromotionEnvironmentRemoveProject,
		args: { id: 'env-1', projectId: 'proj-1' },
		method: 'removeProjectFromPromotionEnvironment',
		callArgs: ['env-1', 'proj-1'],
	},
	{
		title: 'promotion-settings get',
		commandClass: PromotionSettingsGet,
		method: 'getPromotionSettings',
		callArgs: [],
	},
];

/**
 * These commands hand their arguments to one client method and print the answer.
 * The methods share their shapes, so a command wired to a neighbour's method
 * still compiles. Giving the stub only the expected method turns that into a
 * failure: any other call finds nothing to call.
 */
describe('promotion commands call the client method that belongs to them', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each(CASES)('$title', async ({ commandClass, args, flags, method, callArgs }) => {
		const call = vi.fn().mockResolvedValue({ id: 'result' });

		await runCommand(commandClass, { args, flags, client: { [method]: call } });

		expect(call).toHaveBeenCalledWith(...callArgs);
	});
});

const REVIEW_WARNING =
	'Warning: createBranchOnPromotion has no effect with a git provider. Promotion reviews need a gitlab provider. This environment pushes to the base branch.';

function savedEnvironment(providerType: 'git' | 'gitlab', createBranchOnPromotion: boolean) {
	return {
		id: 'env-1',
		direction: 'promote',
		provider: { id: 'prov-1', type: providerType },
		settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion },
	};
}

describe.each([
	{
		operation: 'create',
		commandClass: PromotionEnvironmentCreate,
		method: 'createPromotionEnvironment',
	},
	{
		operation: 'update',
		commandClass: PromotionEnvironmentUpdate,
		method: 'updatePromotionEnvironment',
	},
])('promotion-environment $operation review warning', ({ commandClass, method }) => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const runWrite = async (saved: unknown) =>
		await runCommand(commandClass, {
			args: { id: 'env-1' },
			client: { [method]: vi.fn().mockResolvedValue(saved) },
		});

	it('warns on stderr when a git environment has the review setting on', async () => {
		const saved = savedEnvironment('git', true);

		const { output, stderr } = await runWrite(saved);

		// The saved environment still goes to stdout, so a script can read it.
		expect(output).toHaveBeenCalledWith(saved, expect.anything());
		expect(stderr).toEqual([REVIEW_WARNING]);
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
		const { stderr } = await runWrite(saved);

		expect(stderr).toEqual([]);
	});
});

describe('promotion-settings', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('registers both commands', () => {
		expect(commands['promotion-settings:get']).toBe(PromotionSettingsGet);
		expect(commands['promotion-settings:update']).toBe(PromotionSettingsUpdate);
	});

	it.each([
		{
			name: 'require-approval',
			flags: { 'require-approval': 'alwaysRequired' },
			body: { requireApproval: 'alwaysRequired' },
		},
	])(
		'update sends only the settings of the flags that were given: $name',
		async ({ flags, body }) => {
			const command = instantiate(PromotionSettingsUpdate);
			const internals = command as unknown as Internals;
			const updatePromotionSettings = vi.fn().mockResolvedValue({});
			const client = { updatePromotionSettings };
			vi.spyOn(internals, 'parse').mockResolvedValue({ args: {}, flags });
			vi.spyOn(internals, 'getClient').mockReturnValue(client as unknown as N8nClient);
			vi.spyOn(internals, 'output').mockImplementation(() => {});

			await command.run();

			// The API keeps the other settings, so a newer change by another admin stays.
			expect(updatePromotionSettings).toHaveBeenCalledWith(body);
		},
	);

	it.each(['who-can-promote', 'who-can-apply'])(
		'update rejects the removed --%s flag',
		async (flag) => {
			const config = await Config.load(process.cwd());
			const command = new PromotionSettingsUpdate([`--${flag}=projectAdmins`], config);
			const updatePromotionSettings = vi.fn();
			vi.spyOn(command as unknown as Internals, 'getClient').mockReturnValue({
				updatePromotionSettings,
			} as unknown as N8nClient);

			await expect(command.run()).rejects.toThrow(/Nonexistent flag/i);
			expect(updatePromotionSettings).not.toHaveBeenCalled();
		},
	);

	it('update refuses to run without a flag', async () => {
		const command = instantiate(PromotionSettingsUpdate);
		const internals = command as unknown as Internals;
		const updatePromotionSettings = vi.fn();
		vi.spyOn(internals, 'parse').mockResolvedValue({ args: {}, flags: {} });
		vi.spyOn(internals, 'getClient').mockReturnValue({
			updatePromotionSettings,
		} as unknown as N8nClient);

		await expect(command.run()).rejects.toThrow('Pass --require-approval');
		expect(updatePromotionSettings).not.toHaveBeenCalled();
	});
});
