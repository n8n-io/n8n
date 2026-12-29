import type { Response } from 'express';

/** Sends the draft version id after a save. A write that saved nothing sends no header. */
export function setDraftVersionHeader(res: Response, draftVersionId: string | undefined): void {
	if (draftVersionId !== undefined) res.setHeader('ETag', `"${draftVersionId}"`);
}
