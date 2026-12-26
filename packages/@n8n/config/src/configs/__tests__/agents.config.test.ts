import { Container } from '@n8n/di';

import { AgentsConfig } from '../agents.config';

describe('AgentsConfig plan tools', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		Container.reset();
	});

	it.each([
		['', false],
		['false', false],
		['true', true],
	])('parses N8N_AGENTS_PLAN_TOOLS_ENABLED=%s as %s', (value, expected) => {
		vi.stubEnv('N8N_AGENTS_PLAN_TOOLS_ENABLED', value);
		Container.reset();
		expect(Container.get(AgentsConfig).planToolsEnabled).toBe(expected);
	});
});
describe('AgentsConfig sandbox egress policy', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		Container.reset();
	});

	it.each([
		[undefined, 'opt-in'],
		['disabled', 'disabled'],
		['opt-in', 'opt-in'],
		['opt-out', 'opt-out'],
	] as const)('parses N8N_AGENTS_AI_SANDBOX_EGRESS_POLICY=%s as %s', (value, expected) => {
		vi.stubEnv('N8N_AGENTS_AI_SANDBOX_EGRESS_POLICY', value);
		Container.reset();

		expect(Container.get(AgentsConfig).sandboxEgressPolicy).toBe(expected);
	});

	it('falls back to opt-in on invalid policy values', () => {
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.stubEnv('N8N_AGENTS_AI_SANDBOX_EGRESS_POLICY', 'public');
		Container.reset();

		expect(Container.get(AgentsConfig).sandboxEgressPolicy).toBe('opt-in');
		expect(warnSpy).toHaveBeenCalled();
	});
});

describe('AgentsConfig turn timeout', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		Container.reset();
	});

	it('accepts the longest timeout that a Node.js timer can wait for', () => {
		vi.stubEnv('N8N_AGENTS_TURN_TIMEOUT', '2147483');
		Container.reset();
		expect(Container.get(AgentsConfig).turnTimeoutSeconds).toBe(2_147_483);
	});

	it('falls back to no limit for a longer timeout, which a timer would fire at once', () => {
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.stubEnv('N8N_AGENTS_TURN_TIMEOUT', '2147484');
		Container.reset();

		expect(Container.get(AgentsConfig).turnTimeoutSeconds).toBe(0);
		expect(warnSpy).toHaveBeenCalled();
	});
});

describe('AgentsConfig approvals', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		Container.reset();
	});
	it.each([
		['', []],
		['approval', ['approval']],
		['human-review', ['approval']],
	])('parses N8N_AGENTS_MODULES=%s for approvals', (modules, expected) => {
		vi.stubEnv('N8N_AGENTS_MODULES', modules);
		Container.reset();
		const config = Container.get(AgentsConfig);
		expect(config.modules).toEqual(expected);
		expect(config.humanReviewEnabled).toBe(expected.length > 0);
	});
});

describe('AgentsConfig Telegram mode', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		Container.reset();
	});

	it.each([
		[undefined, 'auto'],
		['auto', 'auto'],
		['polling', 'polling'],
		['webhook', 'webhook'],
	] as const)('parses N8N_AGENTS_TELEGRAM_MODE=%s as %s', (value, expected) => {
		vi.stubEnv('N8N_AGENTS_TELEGRAM_MODE', value);
		Container.reset();

		expect(Container.get(AgentsConfig).telegramMode).toBe(expected);
	});

	it('falls back to auto on invalid values', () => {
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.stubEnv('N8N_AGENTS_TELEGRAM_MODE', 'longpoll');
		Container.reset();

		expect(Container.get(AgentsConfig).telegramMode).toBe('auto');
		expect(warnSpy).toHaveBeenCalled();
	});
});
