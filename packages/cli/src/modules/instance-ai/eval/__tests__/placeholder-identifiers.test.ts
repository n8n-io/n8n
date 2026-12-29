import { findPlaceholderIds } from '../placeholder-identifiers';

const inBody = (field: string, value: unknown) =>
	findPlaceholderIds({ url: 'https://api.example.com/v1/items', body: { [field]: value } });

describe('findPlaceholderIds', () => {
	it.each([
		['chat_id', 'SUPPORT_CHAT_ID_TODO'],
		['chat_id', 'TODO'],
		['chat_id', ''],
		['channel', '   '],
		['channel', 'your-channel'],
		['channel', '#your-channel-name'],
		['channel', 'YOUR_CHANNEL_ID'],
		['channel', 'C0XXXXXXXXX'],
		['channelId', '<id>'],
		['channelId', '<your channel id>'],
		['database_id', '{database_id}'],
		['database_id', '[DATABASE_ID]'],
		['database_id', 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'],
		['pageId', 'xxx'],
		['pageId', 'page-id-here'],
		['pageId', 'REPLACE_ME'],
		['pageId', 'INSERT_PAGE_ID'],
		['pageId', 'placeholder'],
		['teamId', '={{ $json.teamId }}'],
		['teamId', '{{ teamId }}'],
		['teamId', 'undefined'],
		['teamId', '[object Object]'],
		['userIds', ['U0123', '<user-id>']],
	])('finds the placeholder in %s: %j', (field, value) => {
		expect(inBody(field, value)).toEqual([expect.stringContaining(`${field} = `)]);
	});

	it.each([
		['chat_id', '-1001234500001'],
		['chat_id', -1001234500001],
		['chat_id', '@harbor_news'],
		['message_id', 999999],
		['channel', 'C042ABCDEF'],
		['channel', '#todo'],
		['channel', 'todo'],
		['channel', '#xxx'],
		['channel', '#start-here'],
		['channel', '#ask-your-manager'],
		['channel', '<#C042ABCDEF|general>'],
		['user_id', '<@U042ABCDEF>'],
		['issueId', 'TODO-12'],
		['projectId', 'my-project'],
		['calendar_id', 'primary'],
		['page_id', '3f8a6c2e-9d14-4b7e-a0c5-6e2f1b8d4a93'],
		['fileId', '1AbC_xxxTODOx-yourId0123456789abcd'],
		['parent_id', ''],
		['threadId', null],
		['token_id', '[REDACTED]'],
		['token_id', '<redacted>'],
		['token_id', '<redacted:ab12cd>'],
		['external_id', 'TODO'],
		['client_msg_id', 'xxx'],
		['text', 'TODO: ask <name> about YOUR_CHANNEL_ID'],
		['status', 'TODO'],
		['insertDataOption', 'INSERT_ROWS'],
		['template', 'Hi {{ name }}'],
	])('accepts a value that can be real in %s: %j', (field, value) => {
		expect(inBody(field, value)).toEqual([]);
	});

	it('reads the path, the query, and nested, form and JSON bodies', () => {
		const url = 'https://api.example.com/v1';
		expect(findPlaceholderIds({ url: `${url}/boards/%7Bid%7D/lists` })).toEqual(['path = "{id}"']);
		expect(findPlaceholderIds({ url: `${url}/pages/YOUR_PAGE_ID` })).toHaveLength(1);
		expect(findPlaceholderIds({ url: `${url}/x?channel=your-channel` })).toHaveLength(1);
		expect(findPlaceholderIds({ url, qs: { board_id: '<id>' } })).toHaveLength(1);
		expect(findPlaceholderIds({ url, body: 'chat_id=TODO&text=hi' })).toHaveLength(1);
		expect(findPlaceholderIds({ url, body: '{"parent":{"page_id":"<id>"}}' })).toHaveLength(1);
		expect(
			findPlaceholderIds({
				url,
				body: { query: 'mutation {}', variables: { input: { teamId: 'TODO' } } },
			}),
		).toEqual(['teamId = "TODO"']);
	});

	it('accepts paths of real services', () => {
		for (const url of [
			'https://acme.atlassian.net/rest/api/3/project/TODO',
			'https://api.example.com//v1/items/42',
			'https://sheets.googleapis.com/v4/spreadsheets/1AbC/values/CVs!A:F:append?insertDataOption=INSERT_ROWS',
			'https://api.github.com/repos/acme/todo/issues/12',
			'https://api.telegram.org/bot123:made-up/sendMessage',
		]) {
			expect(findPlaceholderIds({ url })).toEqual([]);
		}
	});
});
