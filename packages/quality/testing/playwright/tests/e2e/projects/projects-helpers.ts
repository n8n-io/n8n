import type { n8nPage } from '../../../pages/n8nPage';

export const MANUAL_TRIGGER_NODE_NAME = 'Manual Trigger';
export const NOTION_NODE_NAME = 'Notion';
export const NOTION_API_KEY = 'abc123Playwright';

export async function prepareProjectsTest(n8n: n8nPage): Promise<void> {
	await n8n.goHome();
	// Enable features required for project workflows and moving resources
	await n8n.api.enableProjectFeatures();
	await n8n.api.setMaxTeamProjectsQuota(-1);
}
