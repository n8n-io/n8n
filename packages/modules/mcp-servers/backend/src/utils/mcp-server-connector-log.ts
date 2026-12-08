const DISCONNECTED_PREFIX = 'n8n could not connect to the MCP server of the ';

/**
 * The call log text of a connector call that could not connect, for builders. The Build tab
 * finds these calls by the start of the text, so both live here.
 */
export function connectorDisconnectedLog(connector: string, reason: string): string {
	return `${DISCONNECTED_PREFIX}${connector} connector: ${reason}`;
}

export function isConnectorDisconnectedLog(message: string | null): boolean {
	return message?.startsWith(DISCONNECTED_PREFIX) === true;
}
