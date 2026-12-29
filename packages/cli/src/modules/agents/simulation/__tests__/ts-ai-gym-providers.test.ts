import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { TsAiGym } from '../gym/ts-ai-gym';

const SLACK_NODE = 'n8n-nodes-base.slack';
const LINEAR_NODE = 'n8n-nodes-base.linear';

describe('the providers of a test chat on the TypeScript AI Gym', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	let gym: TsAiGym;

	beforeEach(() => {
		vi.clearAllMocks();
		gym = new TsAiGym(logger);
	});

	afterEach(async () => {
		await gym.shutdown();
	});

	it('ignores a provider ID that the Gym does not know, and warns once', async () => {
		await expect(gym.vendorForNodeType(SLACK_NODE, ['slack', 'slak'])).resolves.toBe('slack');
		await expect(gym.vendorForNodeType(LINEAR_NODE, ['slack', 'slak'])).resolves.toBeUndefined();
		await expect(gym.vendorForHost('slack.com', SLACK_NODE, ['slack', 'slak'])).resolves.toBe(
			'slack',
		);

		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('unknown provider'),
			expect.objectContaining({
				unknownProviders: ['slak'],
				knownProviders: expect.arrayContaining(['slack', 'linear']),
			}),
		);
	});

	it('uses every built-in provider when the flag names no provider that the Gym knows', async () => {
		await expect(gym.vendorForNodeType(SLACK_NODE, ['slak'])).resolves.toBe('slack');
		await expect(gym.vendorForNodeType(LINEAR_NODE, ['slak'])).resolves.toBe('linear');

		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('every built-in provider'),
			expect.objectContaining({ unknownProviders: ['slak'] }),
		);
	});

	it('logs nothing for provider IDs that the Gym knows', async () => {
		await expect(gym.vendorForNodeType(SLACK_NODE, ['slack'])).resolves.toBe('slack');

		expect(logger.warn).not.toHaveBeenCalled();
	});

	describe('a Google host that several services share', () => {
		const GMAIL_NODE = 'n8n-nodes-base.gmail';
		const GMAIL_TOOL = 'n8n-nodes-base.gmailTool';
		const SHEETS_NODE = 'n8n-nodes-base.googleSheetsTool';
		const CALENDAR_NODE = 'n8n-nodes-base.googleCalendarTool';
		// No built-in provider serves Google Drive.
		const DRIVE_NODE = 'n8n-nodes-base.googleDriveTool';

		it.each(['www.googleapis.com', 'gmail.googleapis.com', 'oauth2.googleapis.com'])(
			'routes a Gmail tool on %s to Gmail when every built-in provider is in scope',
			async (host) => {
				await expect(gym.vendorForNodeType(GMAIL_TOOL)).resolves.toBe('gmail');
				await expect(gym.vendorForHost(host, GMAIL_TOOL)).resolves.toBe('gmail');
				await expect(gym.vendorForHost(host, GMAIL_NODE)).resolves.toBe('gmail');
			},
		);

		it('routes a Google Sheets tool to a Sheets service', async () => {
			await expect(gym.vendorForHost('www.googleapis.com', SHEETS_NODE)).resolves.toBe(
				'google-sheets',
			);
			await expect(gym.vendorForHost('sheets.googleapis.com', SHEETS_NODE)).resolves.toBe(
				'google-sheets',
			);
		});

		it.each(['www.googleapis.com', 'oauth2.googleapis.com', 'accounts.google.com'])(
			'routes a Google Calendar tool on %s to Google Calendar when every built-in provider is in scope',
			async (host) => {
				await expect(gym.vendorForNodeType(CALENDAR_NODE)).resolves.toBe('google-calendar');
				await expect(gym.vendorForHost(host, CALENDAR_NODE)).resolves.toBe('google-calendar');
				await expect(gym.vendorForHost(host, SHEETS_NODE)).resolves.toBe('google-sheets');
				await expect(gym.vendorForHost(host, GMAIL_TOOL)).resolves.toBe('gmail');
			},
		);

		it('uses the shared default for a node that no provider serves, or for no node', async () => {
			await expect(gym.vendorForHost('www.googleapis.com', DRIVE_NODE)).resolves.toBe('google');
			await expect(gym.vendorForHost('www.googleapis.com')).resolves.toBe('google');
		});

		it('uses the shared default when the own service of the node is not in scope', async () => {
			await expect(
				gym.vendorForHost('www.googleapis.com', GMAIL_TOOL, ['google-sheets']),
			).resolves.toBe('google');
			await expect(gym.vendorForHost('www.googleapis.com', GMAIL_TOOL, ['gmail'])).resolves.toBe(
				'gmail',
			);
			await expect(
				gym.vendorForHost('www.googleapis.com', CALENDAR_NODE, ['google-sheets']),
			).resolves.toBe('google');
		});
	});
});
