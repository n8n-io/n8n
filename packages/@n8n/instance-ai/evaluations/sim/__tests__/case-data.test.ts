vi.mock('../setup-writers', () => ({
	CASE_INSTRUCTIONS: 'case',
	SCENARIO_INSTRUCTIONS: 'scenario',
	CALLED_SERVICES_INSTRUCTIONS: 'called',
	pickServices: vi.fn(),
	writeCaseWorlds: vi.fn(),
	writeScenarioChanges: vi.fn(),
}));

vi.mock('../data-author', () => ({ authorCase: vi.fn(), authorScenario: vi.fn() }));

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { EvalLogger } from '../../harness/logger';
import type { ExecutionScenario } from '../../types';
import type { CaseSeed } from '../../harness/schema';
import {
	calledServicesData,
	scenarioDataFor,
	seededHistory,
	setupThatLoads,
	simSetupFor,
} from '../case-data';
import { authorCase, authorScenario } from '../data-author';
import { pickServices, writeCaseWorlds, writeScenarioChanges } from '../setup-writers';
import type { SimAdminClient, SimService } from '../sim-admin-client';

const service = (slug: string): SimService => ({
	slug,
	hosts: [`${slug}.test`],
	credentialInfo: [],
	modelProvider: false,
	faultFlags: [],
	example: {},
});

const scenario = (name: string, dataSetup = 'one order'): ExecutionScenario => ({
	name,
	description: '',
	dataSetup,
	successCriteria: '',
});

const logger = mock<EvalLogger>();
const caseInfo = { userRequest: 'Log orders to the sheet 1AbCdEf and tell #orders' };

describe('scenarioDataFor', () => {
	let dataDir: string;
	let admin: ReturnType<typeof mock<SimAdminClient>>;
	const sheets = service('google-sheets');
	const slack = service('slack');
	const jira: SimService = { ...service('jira'), example: undefined };
	const context = () => ({ admin, services: [sheets, slack, jira], dataDir });

	beforeEach(async () => {
		dataDir = await mkdtemp(path.join(tmpdir(), 'sim-case-data-'));
		admin = mock<SimAdminClient>();
		admin.deleteTenant.mockResolvedValue();
		admin.refsByService.mockResolvedValue({});
		const refs: Record<string, Record<string, string>> = {
			'google-sheets': { 'table:orders': '1AbCdEf' },
			slack: { 'channel:orders': 'C9' },
		};
		admin.seedWorld.mockImplementation(async (_tenant, slug) => refs[slug]);
		vi.mocked(pickServices).mockReset().mockResolvedValue(['google-sheets', 'slack']);
		vi.mocked(writeCaseWorlds)
			.mockReset()
			.mockResolvedValue({
				worlds: { 'google-sheets': { rows: 1 }, slack: { channels: 1 } },
				ids: [
					{ text: '1AbCdEf', ref: 'table:orders' },
					{ text: 'C04ORDERS', ref: 'channel:orders' },
				],
			});
		vi.mocked(writeScenarioChanges)
			.mockReset()
			.mockResolvedValue({
				worlds: { slack: { channels: 0 } },
				arrivals: [],
				faults: [],
				notes: 'n',
			});
	});

	afterEach(async () => await rm(dataDir, { recursive: true, force: true }));

	it("writes the case's accounts once, and each scenario's changes once", async () => {
		const first = await scenarioDataFor(context(), caseInfo, scenario('a'), logger);
		await scenarioDataFor(context(), caseInfo, scenario('b'), logger);
		await scenarioDataFor(context(), caseInfo, scenario('a'), logger);

		expect(writeCaseWorlds).toHaveBeenCalledTimes(1);
		expect(writeScenarioChanges).toHaveBeenCalledTimes(2);
		// The scenario's world replaces the case's for that service only.
		expect(first.worlds).toEqual({ 'google-sheets': { rows: 1 }, slack: { channels: 0 } });
		// Only the id its service did not keep needs a mapping.
		expect(first.ids).toEqual([{ text: 'C04ORDERS', ref: 'channel:orders' }]);
		const [file] = await readdir(dataDir);
		const stored: unknown = JSON.parse(await readFile(path.join(dataDir, file), 'utf8'));
		expect(Object.keys((stored as { scenarios: object }).scenarios)).toEqual(['a', 'b']);
	});

	it('writes a scenario again when its text changed', async () => {
		await scenarioDataFor(context(), caseInfo, scenario('a'), logger);
		await scenarioDataFor(context(), caseInfo, scenario('a', 'two orders'), logger);

		expect(writeCaseWorlds).toHaveBeenCalledTimes(1);
		expect(writeScenarioChanges).toHaveBeenCalledTimes(2);
	});

	it('shows the writer the seeding errors of its failed try', async () => {
		admin.seedWorld.mockRejectedValueOnce(new Error('unknown field'));

		await scenarioDataFor(context(), caseInfo, scenario('a'), logger);

		expect(vi.mocked(writeCaseWorlds).mock.calls[1][0].previous?.errors).toContain('unknown field');
	});

	it('gives the scenario writer another try when its answer cannot be read', async () => {
		vi.mocked(writeScenarioChanges).mockRejectedValueOnce(
			new Error('params that are not a JSON object'),
		);

		await scenarioDataFor(context(), caseInfo, scenario('a'), logger);

		expect(vi.mocked(writeScenarioChanges).mock.calls[1][0].previous?.errors).toContain(
			'not a JSON object',
		);
	});

	it('reads the setup that the case carries, and writes nothing', async () => {
		// First, write a setup the normal way, to get one with the right digests.
		const written = await simSetupFor(
			context(),
			{ ...caseInfo, scenarios: [scenario('a')] },
			logger,
		);
		vi.mocked(pickServices).mockClear();
		vi.mocked(writeCaseWorlds).mockClear();
		vi.mocked(writeScenarioChanges).mockClear();
		await rm(dataDir, { recursive: true, force: true });

		const data = await scenarioDataFor(
			context(),
			{ ...caseInfo, scenarios: [scenario('a')], setup: written },
			scenario('a'),
			logger,
		);

		expect(data.services).toEqual(['google-sheets', 'slack']);
		expect(pickServices).not.toHaveBeenCalled();
		expect(writeCaseWorlds).not.toHaveBeenCalled();
		expect(writeScenarioChanges).not.toHaveBeenCalled();
	});

	it('keeps the part of a stored setup that the gym still accepts', async () => {
		const written = await simSetupFor(
			context(),
			{ ...caseInfo, scenarios: [scenario('a'), scenario('b')] },
			logger,
		);

		expect(await setupThatLoads(context(), written, logger)).toEqual(written);

		// A newer gym refuses the world that scenario "b" gives Slack.
		const accepts = admin.seedWorld.getMockImplementation();
		let slackSeeds = 0;
		admin.seedWorld.mockImplementation(async (tenant, slug, world) => {
			// Per check: the accounts first, then one seed for each scenario, in stored order.
			if (slug === 'slack' && ++slackSeeds === 3) throw new Error('slack: unknown key');
			return (await accepts?.(tenant, slug, world)) ?? {};
		});
		const kept = await setupThatLoads(context(), written, logger);
		expect(Object.keys(kept?.scenarios ?? {})).toEqual(['a']);

		// The accounts of the case no longer load: nothing is kept.
		admin.seedWorld.mockRejectedValue(new Error('google-sheets: unknown key'));
		expect(await setupThatLoads(context(), written, logger)).toBeUndefined();
	});

	it('writes a scenario again when its text changed since the carried setup was written', async () => {
		const written = await simSetupFor(
			context(),
			{ ...caseInfo, scenarios: [scenario('a')] },
			logger,
		);
		vi.mocked(writeCaseWorlds).mockClear();
		vi.mocked(writeScenarioChanges).mockClear();
		await rm(dataDir, { recursive: true, force: true });
		const changed = scenario('a', 'two orders');

		await scenarioDataFor(
			context(),
			{ ...caseInfo, scenarios: [changed], setup: written },
			changed,
			logger,
		);

		expect(writeCaseWorlds).not.toHaveBeenCalled();
		expect(writeScenarioChanges).toHaveBeenCalledTimes(1);
	});

	it('writes the whole setup again when the carried one was written from another request', async () => {
		const written = await simSetupFor(
			context(),
			{ ...caseInfo, scenarios: [scenario('a')] },
			logger,
		);
		vi.mocked(writeCaseWorlds).mockClear();
		await rm(dataDir, { recursive: true, force: true });

		await scenarioDataFor(
			context(),
			{ userRequest: 'Another request', scenarios: [scenario('a')], setup: written },
			scenario('a'),
			logger,
		);

		expect(writeCaseWorlds).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('older than the case text'));
	});

	it('gives the whole setup of a case, without a scenario that the case no longer has', async () => {
		await simSetupFor(
			context(),
			{ ...caseInfo, scenarios: [scenario('a'), scenario('b')] },
			logger,
		);

		const setup = await simSetupFor(context(), { ...caseInfo, scenarios: [scenario('b')] }, logger);

		expect(Object.keys(setup.scenarios)).toEqual(['b']);
	});

	it('lets the writer check its data on the gym when the context can send requests, and passes the gaps on', async () => {
		vi.mocked(authorCase).mockResolvedValue({
			worlds: { 'google-sheets': { entities: [] }, slack: { entities: [] } },
			ids: [],
			gaps: [],
			refs: {},
		});
		vi.mocked(authorScenario).mockResolvedValue({
			worlds: {},
			arrivals: [],
			faults: [],
			notes: 'as the case',
			gaps: ['slack: the scenario needs a message of last week; the service set the time to now'],
		});

		const data = await scenarioDataFor(
			{ ...context(), request: vi.fn() },
			caseInfo,
			scenario('a'),
			logger,
		);

		expect(writeCaseWorlds).not.toHaveBeenCalled();
		expect(writeScenarioChanges).not.toHaveBeenCalled();
		expect(data.services).toEqual(['google-sheets', 'slack']);
		expect(data.notes).toContain('as the case');
		expect(data.notes).toContain(
			'could not hold this part of the scenario: slack: the scenario needs',
		);
	});

	it('leaves a service without an example to the LLM mock when its data does not seed on any try', async () => {
		vi.mocked(pickServices).mockResolvedValue(['google-sheets', 'jira']);
		admin.seedWorld.mockImplementation(async (_tenant, slug) => {
			if (slug === 'jira') throw new Error('bad world');
			return {};
		});

		const data = await scenarioDataFor(context(), caseInfo, scenario('a'), logger);

		expect(data.services).toEqual(['google-sheets']);
		expect(data.unseeded).toEqual(['jira']);
		expect(writeCaseWorlds).toHaveBeenCalledTimes(3);
		expect(vi.mocked(writeCaseWorlds).mock.calls[1][0].previous?.errors).toContain('bad world');
	});
});

describe('calledServicesData', () => {
	it('passes the gaps on in the notes', async () => {
		const search = service('search');
		vi.mocked(authorScenario).mockResolvedValue({
			worlds: { search: { entities: [] } },
			arrivals: [],
			faults: [],
			notes: 'two results',
			gaps: ['search: the service sorts by date only'],
		});

		const data = await calledServicesData(
			{ admin: mock<SimAdminClient>(), services: [search], dataDir: '', request: vi.fn() },
			caseInfo,
			scenario('a'),
			[search],
			[],
			logger,
		);

		expect(data.notes).toContain('two results');
		expect(data.notes).toContain(
			'could not hold this part of the scenario: search: the service sorts by date only',
		);
	});

	it('leaves the services empty when the writer fails', async () => {
		const search = service('search');
		vi.mocked(authorScenario).mockRejectedValue(new Error('model error'));

		const data = await calledServicesData(
			{ admin: mock<SimAdminClient>(), services: [search], dataDir: '', request: vi.fn() },
			caseInfo,
			scenario('fails'),
			[search],
			[],
			logger,
		);

		expect(data).toEqual({ worlds: {}, arrivals: [], faults: [], notes: '' });
	});
});

describe('seededHistory', () => {
	it('gives the earlier conversation and the workflows the user already has', () => {
		const seed = {
			mode: 'inline',
			messages: [
				{ role: 'user', content: [{ type: 'text', text: 'Log payments to sheet 1PaYmEnTs' }] },
				{ role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
			],
			workflows: [
				{
					id: 'wf-1',
					name: 'Billing events',
					nodes: [
						{ name: 'Alert', type: 'n8n-nodes-base.slack', parameters: { channel: '#billing' } },
					],
					connections: {},
				},
			],
		} as unknown as CaseSeed;

		const history = seededHistory(seed);

		expect(history).toContain('User: Log payments to sheet 1PaYmEnTs');
		expect(history).toContain('Assistant: Done.');
		expect(history).toContain('Workflow "Billing events"');
		expect(history).toContain('"channel":"#billing"');
	});

	it('gives nothing for a case without an inline seed', () => {
		expect(seededHistory(undefined)).toBeUndefined();
		expect(seededHistory({ mode: 'replay', threadId: 't-1' } as CaseSeed)).toBeUndefined();
	});
});

describe('scenarioDataFor with a seeded history', () => {
	it('writes the accounts from the history too, and keeps them apart from the same request without one', async () => {
		const dataDir = await mkdtemp(path.join(tmpdir(), 'sim-case-data-'));
		const admin = mock<SimAdminClient>();
		admin.deleteTenant.mockResolvedValue();
		admin.refsByService.mockResolvedValue({});
		admin.seedWorld.mockResolvedValue({});
		vi.mocked(pickServices).mockReset().mockResolvedValue(['slack']);
		vi.mocked(writeCaseWorlds)
			.mockReset()
			.mockResolvedValue({ worlds: { slack: {} }, ids: [] });
		vi.mocked(writeScenarioChanges)
			.mockReset()
			.mockResolvedValue({ worlds: {}, arrivals: [], faults: [], notes: '' });
		const context = { admin, services: [service('slack')], dataDir };
		const withHistory = { ...caseInfo, history: 'User: use sheet 1PaYmEnTs' };

		await scenarioDataFor(context, withHistory, scenario('a'), logger);
		await scenarioDataFor(context, caseInfo, scenario('a'), logger);

		expect(vi.mocked(writeCaseWorlds).mock.calls[0][0].history).toBe('User: use sheet 1PaYmEnTs');
		expect(writeCaseWorlds).toHaveBeenCalledTimes(2);
		expect(await readdir(dataDir)).toHaveLength(2);
		await rm(dataDir, { recursive: true, force: true });
	});
});
