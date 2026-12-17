import { mock } from 'vitest-mock-extended';

import { EvalAssistantTurnOverrides } from '../eval-assistant-turn-overrides';
import type { EvalSimGym } from '../sim-gym';
import type { SimTenant } from '../sim-request-guard';
import { EvalThreadCredentialAllowlistService } from '../thread-credential-allowlist.service';

describe('EvalAssistantTurnOverrides', () => {
	function setup() {
		// The real store, so that the overrides see what the eval controllers write.
		const allowlists = new EvalThreadCredentialAllowlistService();
		const simGym = mock<EvalSimGym>();
		return { allowlists, simGym, overrides: new EvalAssistantTurnOverrides(allowlists, simGym) };
	}

	it('overrides nothing for a thread without settings', () => {
		const { overrides } = setup();

		expect(overrides.getCredentialIdAllowlist('thread-1')).toBeUndefined();
		expect(overrides.shouldBypassCredentialTest('thread-1', 'cred-1')).toBe(false);
		expect(overrides.getCredentialTestTarget('thread-1', 'slackApi')).toBeUndefined();
		expect(overrides.getPromptVersion('thread-1')).toBeUndefined();
	});

	it('reads the credential settings from the eval allowlist service', () => {
		const { allowlists, overrides } = setup();
		allowlists.set('thread-1', ['cred-1', 'cred-2'], ['cred-2']);
		const target = { credentialType: 'slackApi', baseUrl: 'http://stand-in', urlField: 'url' };
		allowlists.setTestTarget('thread-1', target);

		expect(overrides.getCredentialIdAllowlist('thread-1')).toEqual(['cred-1', 'cred-2']);
		expect(overrides.shouldBypassCredentialTest('thread-1', 'cred-2')).toBe(true);
		expect(overrides.shouldBypassCredentialTest('thread-1', 'cred-1')).toBe(false);
		expect(overrides.getCredentialTestTarget('thread-1', 'slackApi')).toEqual(target);
		expect(overrides.getCredentialIdAllowlist('thread-2')).toBeUndefined();
	});

	it('runs the node requests of a thread inside its simulated services only', async () => {
		const { allowlists, overrides, simGym } = setup();
		const run = vi.fn(async (_options: unknown, work: () => Promise<string>) => await work());
		simGym.tenant.mockResolvedValue({ run } as unknown as SimTenant);
		allowlists.setSim('thread-1', { tenant: 'ev-1', services: ['slack'] });

		expect(await overrides.runNodeRequests('thread-1', async () => 'looked up')).toBe('looked up');
		expect(await overrides.runNodeRequests('thread-2', async () => 'as usual')).toBe('as usual');

		expect(simGym.tenant).toHaveBeenCalledExactlyOnceWith('ev-1');
		// A request to any other host goes out as usual: the Assistant's own model calls do.
		expect(run).toHaveBeenCalledExactlyOnceWith(
			{ services: ['slack'], unmatched: 'passthrough' },
			expect.any(Function),
		);

		overrides.clearThread('thread-1');
		await overrides.runNodeRequests('thread-1', async () => 'cleared');
		expect(run).toHaveBeenCalledTimes(1);
	});

	it('keeps the turn overrides for each thread', () => {
		const { overrides } = setup();
		overrides.setThreadOverrides('thread-1', {
			promptVersion: 'v2',
			observerThresholdTokens: 1000,
		});

		expect(overrides.getPromptVersion('thread-1')).toBe('v2');
		expect(overrides.getObserverThresholdTokens('thread-1')).toBe(1000);
		expect(overrides.getPromptVersion('thread-2')).toBeUndefined();
		expect(overrides.getObserverThresholdTokens('thread-2')).toBeUndefined();
	});

	it('replaces all turn overrides, so an omitted field has no override', () => {
		const { overrides } = setup();
		overrides.setThreadOverrides('thread-1', {
			promptVersion: 'v2',
			observerThresholdTokens: 1000,
		});

		overrides.setThreadOverrides('thread-1', {});

		expect(overrides.getPromptVersion('thread-1')).toBeUndefined();
		expect(overrides.getObserverThresholdTokens('thread-1')).toBeUndefined();
	});

	it('clears the turn overrides and the credential settings of the thread', () => {
		const { allowlists, overrides } = setup();
		allowlists.set('thread-1', ['cred-1'], ['cred-1']);
		allowlists.set('thread-2', ['cred-9']);
		overrides.setThreadOverrides('thread-1', { promptVersion: 'v2' });

		overrides.clearThread('thread-1');

		expect(overrides.getPromptVersion('thread-1')).toBeUndefined();
		expect(overrides.getCredentialIdAllowlist('thread-1')).toBeUndefined();
		expect(overrides.shouldBypassCredentialTest('thread-1', 'cred-1')).toBe(false);
		expect(overrides.getCredentialIdAllowlist('thread-2')).toEqual(['cred-9']);
	});
});
