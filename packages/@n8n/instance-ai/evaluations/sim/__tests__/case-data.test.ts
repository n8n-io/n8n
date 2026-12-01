vi.mock('../setup-writers', () => ({
	CASE_INSTRUCTIONS: 'case',
	SCENARIO_INSTRUCTIONS: 'scenario',
	pickServices: vi.fn(),
	writeCaseWorlds: vi.fn(),
	writeScenarioChanges: vi.fn(),
}));

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { EvalLogger } from '../../harness/logger';
import type { ExecutionScenario } from '../../types';
import { scenarioDataFor } from '../case-data';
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

	it('leaves a service without an example to the LLM mock when its data does not seed', async () => {
		vi.mocked(pickServices).mockResolvedValue(['google-sheets', 'jira']);
		admin.seedWorld.mockImplementation(async (_tenant, slug) => {
			if (slug === 'jira') throw new Error('bad world');
			return {};
		});

		const data = await scenarioDataFor(context(), caseInfo, scenario('a'), logger);

		expect(data.services).toEqual(['google-sheets']);
		expect(writeCaseWorlds).toHaveBeenCalledTimes(1);
	});
});
