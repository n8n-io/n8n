import { getIntegrationToolNames } from '../integration-tool-names';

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
