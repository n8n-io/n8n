import type { Logger } from '@n8n/backend-common';
import type { AgentsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';

import { TsAiGym } from '../gym/ts-ai-gym';

function gymWith(simulationGymProviders = '') {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	return { gym: new TsAiGym(logger, { simulationGymProviders } as AgentsConfig), logger };
}

describe('TsAiGym', () => {
	it('routes the node types and hosts that the providers declare', async () => {
		const { gym } = gymWith();

		await expect(gym.vendorForNodeType('n8n-nodes-base.slackTool')).resolves.toBe('slack');
		await expect(gym.vendorForNodeType('n8n-nodes-base.linear')).resolves.toBe('linear');
		await expect(gym.vendorForNodeType('n8n-nodes-base.googleSheetsTool')).resolves.toBe(
			'google-sheets',
		);
		await expect(gym.vendorForNodeType('n8n-nodes-base.jiraTool')).resolves.toBeUndefined();
		await expect(gym.vendorForHost('SLACK.com:443')).resolves.toBe('slack');
		// A host that two Google services share goes to the one whose tokens are valid on each API.
		await expect(
			gym.vendorForHost('sheets.googleapis.com', 'n8n-nodes-base.googleSheets'),
		).resolves.toBe('google');
		await expect(gym.vendorForHost('api.pipedrive.com')).resolves.toBeUndefined();
		await gym.shutdown();
	});

	it('takes the signing secret field of a credential type from its provider', async () => {
		const { gym } = gymWith();

		await expect(gym.signingSecretField('slackOAuth2Api')).resolves.toEqual({
			vendor: 'slack',
			field: 'signatureSecret',
		});
		await expect(gym.signingSecretField('linearApi')).resolves.toBeUndefined();
		await gym.shutdown();
	});

	it('serves only the providers of the setting, and names the ones it turned off', async () => {
		const { gym } = gymWith(' slack , linear ');

		await expect(gym.vendorForNodeType('n8n-nodes-base.googleSheetsTool')).resolves.toBeUndefined();
		await expect(gym.vendorForHost('sheets.googleapis.com')).resolves.toBeUndefined();
		await expect(gym.turnedOff({ nodeType: 'n8n-nodes-base.googleSheetsTool' })).resolves.toBe(
			'Google Sheets',
		);
		await expect(gym.turnedOff({ host: 'sheets.googleapis.com' })).resolves.toBe('Google Sheets');
		await expect(gym.turnedOff({ host: 'api.pipedrive.com' })).resolves.toBeUndefined();
		await expect(gym.vendorForNodeType('n8n-nodes-base.slack')).resolves.toBe('slack');
		await gym.shutdown();
	});

	it('does not load, and logs why, when the setting names an unknown provider', async () => {
		const { gym, logger } = gymWith('slack,jira');

		await expect(gym.ready()).rejects.toThrow(
			'The TypeScript AI Gym did not load on this instance.',
		);
		expect(logger.error).toHaveBeenCalledWith(
			'The TypeScript AI Gym did not load. Agent test chats cannot simulate tools.',
			{ error: expect.stringContaining('The AI Gym has no provider jira.') },
		);
	});
});
