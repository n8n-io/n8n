/** The `executionBlockedBy` of each workflow in a `GET /workflows` response body, by workflow id. */
export function executionBlockedByOfEach(body: {
	data: Array<{ id: string; executionBlockedBy?: string[] }>;
}) {
	return Object.fromEntries(body.data.map((row) => [row.id, row.executionBlockedBy]));
}
