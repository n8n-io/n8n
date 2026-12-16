import { mcpCredentialName } from '@/features/shared/toolsConnection/mcpCredentialName';

describe('mcpCredentialName', () => {
	it.each([
		{ user: { firstName: 'Jan', lastName: 'Doe' }, expected: 'Notion MCP (Jan D)' },
		{ user: { firstName: 'Jan', lastName: null }, expected: 'Notion MCP (Jan)' },
		{ user: { firstName: null, lastName: 'Doe' }, expected: 'Notion MCP' },
		{ user: null, expected: 'Notion MCP' },
	])('returns "$expected" for the user $user', ({ user, expected }) => {
		expect(mcpCredentialName('Notion', user)).toBe(expected);
	});
});
