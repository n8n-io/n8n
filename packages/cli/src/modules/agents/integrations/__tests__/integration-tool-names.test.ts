import { getIntegrationToolNames, isIntegrationToolName } from '../integration-tool-names';

describe('getIntegrationToolNames', () => {
	it('adds the connection number only from the second connection', () => {
		expect(getIntegrationToolNames('slack', 1)).toEqual({
			contextToolName: 'slack_context',
			actionToolName: 'slack_action',
		});
		expect(getIntegrationToolNames('slack', 12)).toEqual({
			contextToolName: 'slack_12_context',
			actionToolName: 'slack_12_action',
		});
	});
});

describe('isIntegrationToolName', () => {
	it.each([
		'slack_context',
		'slack_action',
		'telegram_2_context',
		'teams_12_action',
		'whatsapp_action',
	])('matches the channel tool name %s', (name) => {
		expect(isIntegrationToolName(name)).toBe(true);
	});

	it.each([
		'webhook_action',
		'n8n_chat_context',
		'slack_1_action',
		'slack_02_action',
		'slack_notify',
		'unknown_context',
	])('does not match %s', (name) => {
		expect(isIntegrationToolName(name)).toBe(false);
	});
});
