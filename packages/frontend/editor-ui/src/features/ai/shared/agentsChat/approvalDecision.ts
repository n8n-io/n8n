import { cloudBrowserSavedLoginResumeSchema } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

/**
 * Whether the user's answer on an approval card approved the call, or nothing when the answer is
 * not an approval answer. The saved-login card answers with a decision: both ways to open the
 * site approve it, and "deny" declines it.
 */
export function approvalDecisionOf(resumeData: unknown): boolean | undefined {
	if (isRecord(resumeData) && typeof resumeData.approved === 'boolean') return resumeData.approved;
	const savedLogin = cloudBrowserSavedLoginResumeSchema.safeParse(resumeData);
	if (savedLogin.success) return savedLogin.data.decision !== 'deny';
	return undefined;
}
