import type {
	SecurityCenterFixResult,
	SecurityCenterOverview,
	SecurityCenterRuleDetail,
} from '@n8n/api-types';

import type { IRestApiContext } from '../types';
import { attachmentFilename, makeRestApiRequest, requestResponse } from '../utils';

export async function getSecurityRules(context: IRestApiContext): Promise<SecurityCenterOverview> {
	return await makeRestApiRequest(context, 'GET', '/security-center/rules');
}

/** Scans for every rule again. A rule without a decision gets one. */
export async function refreshSecurityRules(
	context: IRestApiContext,
): Promise<SecurityCenterOverview> {
	return await makeRestApiRequest(context, 'POST', '/security-center/rules/refresh');
}

export type SecurityCenterExport = { blob: Blob; filename: string };

/** The overview as a CSV file, named by the server. */
export async function exportSecurityRules(context: IRestApiContext): Promise<SecurityCenterExport> {
	const response = await requestResponse<Blob>({
		method: 'GET',
		baseURL: context.baseUrl,
		endpoint: '/security-center/rules/export',
		headers: { 'push-ref': context.pushRef },
		responseType: 'blob',
	});
	return {
		blob: response.data,
		filename: attachmentFilename(response.headers['content-disposition']) ?? 'security-center.csv',
	};
}

/** The backend scans again for this rule, so the affected workflows are current. */
export async function getSecurityRule(
	context: IRestApiContext,
	ruleId: string,
): Promise<SecurityCenterRuleDetail> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/security-center/rules/${encodeURIComponent(ruleId)}`,
	);
}

export async function fixSecurityRule(
	context: IRestApiContext,
	ruleId: string,
): Promise<SecurityCenterFixResult> {
	return await makeRestApiRequest(
		context,
		'POST',
		`/security-center/rules/${encodeURIComponent(ruleId)}/fix`,
	);
}
