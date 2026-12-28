// Constants only: save and publish validation reads these names without loading the tools.
export const GET_ENVIRONMENT_TOOL_NAME = 'get_environment';
export const READ_BINARY_DATA_TOOL_NAME = 'read_binary_data';
export const IMPORT_FILES_TOOL_NAME = 'import_files';
export const MARK_SESSION_FAILED_TOOL_NAME = 'mark_session_failed';
export const SEND_FEEDBACK_TOOL_NAME = 'send_feedback';
export const FETCH_INPUT_DATA_TOOL_NAME = 'fetch_input_data';
export const FETCH_WORKFLOW_CONTEXT_TOOL_NAME = 'fetch_workflow_context';
export const WEB_SEARCH_TOOL_NAME = 'web_search';
export const WAKEUP_TIMERS_TOOL_NAME = 'wakeup_timers';

export const FIND_FILE_TOOL_NAME = 'find_file';
export const SEARCH_TEXT_TOOL_NAME = 'search_text';
export const READ_FILE_TOOL_NAME = 'read_file';

/** The knowledge tools in attach order. The runtime keeps them eager while they are attached. */
export const KNOWLEDGE_TOOL_NAMES = [
	FIND_FILE_TOOL_NAME,
	SEARCH_TEXT_TOOL_NAME,
	READ_FILE_TOOL_NAME,
] as const;
