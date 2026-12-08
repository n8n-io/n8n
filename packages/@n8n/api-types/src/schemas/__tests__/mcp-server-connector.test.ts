import {
	mcpServerConnectorNameSchema,
	mcpServerConnectorPermissionsSchema,
	mcpServerConnectorToolName,
	mcpServerToolNameSchema,
} from '../mcp-server.schema';

describe('mcpServerConnectorToolName', () => {
	it.each([
		['linear', 'list_issues', 'linear_list_issues'],
		['notion', 'notion-search', 'notion_search'],
		['notion', 'notion', 'notion'],
		['slack', 'slack_send_message', 'slack_send_message'],
		['linear', 'createIssue', 'linear_create_issue'],
		['github', 'get-PR', 'github_get_pr'],
		['notion', 'notionx_search', 'notion_notionx_search'],
	])('names %j tool %j as %j', (connector, tool, name) => {
		expect(mcpServerConnectorToolName(connector, tool)).toBe(name);
	});

	it('makes names that the tool name schema accepts, also for a long tool name', () => {
		for (const tool of ['list_issues', 'Search: pages & databases', 'x'.repeat(120)]) {
			const name = mcpServerConnectorToolName('notion', tool);

			expect(mcpServerToolNameSchema.safeParse(name).success).toBe(true);
		}
	});
});

describe('mcpServerConnectorNameSchema', () => {
	it.each(['notion', 'google_drive', 'n8n_docs'])('accepts %j', (name) => {
		expect(mcpServerConnectorNameSchema.safeParse(name).success).toBe(true);
	});

	it.each(['Notion', 'google-drive', '', 'list_skills', 'x'.repeat(33)])('refuses %j', (name) => {
		expect(mcpServerConnectorNameSchema.safeParse(name).success).toBe(false);
	});
});

describe('mcpServerConnectorPermissionsSchema', () => {
	it('accepts tools that are allowed or blocked', () => {
		const parsed = mcpServerConnectorPermissionsSchema.safeParse({
			categories: { read: 'always_allow', write: 'blocked' },
			tools: { delete_page: 'blocked', create_page: 'always_allow' },
		});

		expect(parsed.success).toBe(true);
	});

	it.each([
		{ categories: { read: 'always_allow', write: 'require_approval' } },
		{
			categories: { read: 'always_allow', write: 'blocked' },
			tools: { create_page: 'require_approval' },
		},
	])('refuses "Ask first", because an AI client cannot approve a call in n8n: %j', (value) => {
		expect(mcpServerConnectorPermissionsSchema.safeParse(value).success).toBe(false);
	});
});
