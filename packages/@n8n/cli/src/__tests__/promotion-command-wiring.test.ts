import { Config } from '@oclif/core';
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';

import { N8nClient } from '../client';
import PromotionEnvironmentConnect from '../commands/promotion-environment/connect';
import PromotionEnvironmentCreate from '../commands/promotion-environment/create';
import PromotionEnvironmentDisconnect from '../commands/promotion-environment/disconnect';
import PromotionEnvironmentGet from '../commands/promotion-environment/get';
import PromotionEnvironmentListProjects from '../commands/promotion-environment/list-projects';
import PromotionEnvironmentUpdate from '../commands/promotion-environment/update';
import PromotionProviderDelete from '../commands/promotion-provider/delete';
import PromotionProviderGet from '../commands/promotion-provider/get';
import PromotionProviderList from '../commands/promotion-provider/list';
import PromotionProviderUpdate from '../commands/promotion-provider/update';
import PromotionReviewGet from '../commands/promotion-review/get';
import PromotionReviewList from '../commands/promotion-review/list';
import PromotionSettingsGet from '../commands/promotion-settings/get';
import PromotionSettingsUpdate from '../commands/promotion-settings/update';

interface Internals {
	readInput: () => string;
	getClient: () => N8nClient;
	output: (data: unknown) => void;
	log: (message: string) => void;
	exit: (code: number) => never;
	logToStderr: (message: string) => void;
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('promotion command requests', () => {
	let config: Config;

	beforeAll(async () => {
		config = await Config.load(process.cwd());
	});

	it.each([
		{
			commandClass: PromotionProviderList,
			argv: ['--limit=20'],
			request: 'GET /promotions/providers?limit=20',
		},
		{
			commandClass: PromotionProviderGet,
			argv: ['prov-1'],
			request: 'GET /promotions/providers/prov-1',
		},
		{
			commandClass: PromotionProviderUpdate,
			argv: ['prov-2', '--stdin'],
			request: 'PUT /promotions/providers/prov-2',
			body: { name: 'Example' },
		},
		{
			commandClass: PromotionProviderDelete,
			argv: ['prov-3'],
			request: 'DELETE /promotions/providers/prov-3',
		},
		{
			commandClass: PromotionReviewList,
			// Without the state, the API answers with the open reviews.
			argv: ['--state=closed', '--limit=30'],
			request: 'GET /promotions/reviews?state=closed&limit=30',
		},
		{
			commandClass: PromotionReviewGet,
			argv: ['rev-1'],
			request: 'GET /promotions/reviews/rev-1',
		},
		{
			commandClass: PromotionEnvironmentGet,
			argv: ['env-1'],
			request: 'GET /promotions/environments/env-1',
		},
		{
			commandClass: PromotionEnvironmentConnect,
			argv: ['env-2'],
			request: 'POST /promotions/environments/env-2/connect',
		},
		{
			commandClass: PromotionEnvironmentDisconnect,
			argv: ['env-3'],
			request: 'POST /promotions/environments/env-3/disconnect',
		},
		{
			commandClass: PromotionEnvironmentListProjects,
			argv: ['env-4'],
			request: 'GET /promotions/environments/env-4/projects',
		},
		{
			commandClass: PromotionSettingsGet,
			argv: [],
			request: 'GET /promotions/settings',
		},
	])('$commandClass.name sends $request', async ({ commandClass, argv, request, body }) => {
		const command = new commandClass([...argv, '--json'], config);
		const internals = command as unknown as Internals;
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ data: [] }), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			}),
		);
		vi.stubGlobal('fetch', fetchMock);
		vi.spyOn(internals, 'readInput').mockReturnValue('{"name":"Example"}');
		vi.spyOn(internals, 'getClient').mockReturnValue(
			new N8nClient({ baseUrl: 'https://n8n.example.com', apiKey: 'test-key' }),
		);
		vi.spyOn(internals, 'log').mockImplementation(() => {});
		vi.spyOn(internals, 'exit').mockImplementation(() => undefined as never);

		await command.run();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(`${init.method} ${url.replace('https://n8n.example.com/api/v1', '')}`).toBe(request);
		expect(init.body).toBe(body && JSON.stringify(body));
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
		argv: ['--stdin'],
		clientArgs: [{ name: 'Example' }],
	},
	{
		operation: 'update',
		commandClass: PromotionEnvironmentUpdate,
		method: 'updatePromotionEnvironment',
		argv: ['env-1', '--stdin'],
		clientArgs: ['env-1', { name: 'Example' }],
	},
])('promotion-environment $operation command', ({ commandClass, method, argv, clientArgs }) => {
	async function runWrite(saved: unknown) {
		const command = new commandClass(argv, await Config.load(process.cwd()));
		const internals = command as unknown as Internals;
		const write = vi.fn().mockResolvedValue(saved);
		vi.spyOn(internals, 'readInput').mockReturnValue('{"name":"Example"}');
		vi.spyOn(internals, 'getClient').mockReturnValue({ [method]: write } as unknown as N8nClient);
		const output = vi.spyOn(internals, 'output').mockImplementation(() => {});
		const logToStderr = vi.spyOn(internals, 'logToStderr').mockImplementation(() => {});
		await command.run();
		return { output, write, stderr: logToStderr.mock.calls.map(([line]) => line) };
	}

	it('saves the JSON input and warns on stderr when a git environment has the review setting on', async () => {
		const saved = savedEnvironment('git', true);

		const { output, write, stderr } = await runWrite(saved);

		expect(write).toHaveBeenCalledWith(...clientArgs);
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
	it('sets the approval policy from the command line', async () => {
		const command = new PromotionSettingsUpdate(
			['--require-approval=alwaysRequired'],
			await Config.load(process.cwd()),
		);
		const internals = command as unknown as Internals;
		const updatePromotionSettings = vi.fn().mockResolvedValue({});
		vi.spyOn(internals, 'getClient').mockReturnValue({
			updatePromotionSettings,
		} as unknown as N8nClient);
		vi.spyOn(internals, 'output').mockImplementation(() => {});
		await command.run();
		expect(updatePromotionSettings).toHaveBeenCalledWith({ requireApproval: 'alwaysRequired' });
	});

	it.each([
		{ argv: [], error: /Pass --require-approval/ },
		{ argv: ['--who-can-promote=projectAdmins'], error: /Nonexistent flag/i },
		{ argv: ['--who-can-apply=projectAdmins'], error: /Nonexistent flag/i },
	])('rejects an invalid settings update with $argv', async ({ argv, error }) => {
		const command = new PromotionSettingsUpdate(argv, await Config.load(process.cwd()));
		const internals = command as unknown as Internals;
		const updatePromotionSettings = vi.fn();
		vi.spyOn(internals, 'getClient').mockReturnValue({
			updatePromotionSettings,
		} as unknown as N8nClient);

		await expect(command.run()).rejects.toThrow(error);
		expect(updatePromotionSettings).not.toHaveBeenCalled();
	});
});
