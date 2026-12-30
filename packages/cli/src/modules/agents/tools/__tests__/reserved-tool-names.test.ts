import { isReservedToolName } from '../reserved-tool-names';

describe('isReservedToolName', () => {
	it.each([
		'find_tools',
		'call_tool',
		'find_file',
		'search_text',
		'read_file',
		'fetch_input_data',
		'fetch_workflow_context',
		'web_search',
		'chat_context',
		'chat_action',
		'browser_request_user_action',
		'wakeup_timers',
	])('reserves the built-in tool name %s', (name) => {
		expect(isReservedToolName(name)).toBe(true);
	});

	it.each(['my_tool', 'search_docs', 'webhook_action', 'n8n_chat_context'])(
		'does not reserve %s',
		(name) => {
			expect(isReservedToolName(name)).toBe(false);
		},
	);
});
