/** The first connection of a type has no number. Later ones are `slack_2_context`, `slack_3_action`, and so on. */
export function getIntegrationToolNames(
	type: string,
	connectionNumber: number,
): { contextToolName: string; actionToolName: string } {
	const baseName = connectionNumber === 1 ? type : `${type}_${connectionNumber}`;
	return { contextToolName: `${baseName}_context`, actionToolName: `${baseName}_action` };
}
