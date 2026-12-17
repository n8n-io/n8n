import { mock } from 'vitest-mock-extended';

import type { McpServerRecord } from '../../database/repositories/mcp-server.repository';
import type {
	McpServerDraft,
	McpServerDraftsService,
} from '../../services/mcp-server-drafts.service';

/** The version id that the fake writes each change to. */
export const FAKE_DRAFT_VERSION_ID = '0198a7a4-0000-7000-8000-00000000d2af';

/**
 * A drafts service that runs each change on the new draft `FAKE_DRAFT_VERSION_ID`, with no
 * database. Service unit tests use it to check what a save writes, not how versions work.
 */
export function fakeMcpServerDrafts() {
	const drafts = mock<McpServerDraftsService>();
	drafts.save.mockImplementation(
		async (
			_projectId: string,
			serverId: string,
			_save: unknown,
			apply?: (draft: McpServerDraft) => Promise<unknown>,
		) => ({
			server: mock<McpServerRecord>({ id: serverId, draftVersionId: FAKE_DRAFT_VERSION_ID }),
			previous: mock<McpServerRecord>({ id: serverId }),
			result: apply ? await apply(fakeDraft(serverId)) : undefined,
		}),
	);
	return drafts;
}

/** The draft that the fake passes to each change, as a repository call receives it. */
export function fakeDraft(serverId: string) {
	return {
		serverId,
		versionId: FAKE_DRAFT_VERSION_ID,
		slug: 'sales-tools',
		// A plain object, so that assertions on the whole draft compare equal.
		previous: { id: serverId } as McpServerRecord,
		ctx: {},
	};
}
