import {
	promotionNotCompletedMetaSchema,
	type ApplyPackageResultDto,
	type PromotePackageResultDto,
} from '@n8n/api-types';
import type { PublicApiContext } from '@n8n/rest-api-client';
import { makePublicApiRequest, ResponseError } from '@n8n/rest-api-client';

/**
 * A Promote or an Apply that stopped before it changed anything is an error with the result
 * in `meta`. The dialogs need that result to show what to do next, so it is returned here.
 */
export async function postPromotionOperation<
	T extends PromotePackageResultDto | ApplyPackageResultDto,
>(
	context: PublicApiContext,
	path: string,
	payload?: Parameters<typeof makePublicApiRequest>[3],
): Promise<T> {
	try {
		return await makePublicApiRequest<T>(context, 'POST', path, payload);
	} catch (error) {
		if (!(error instanceof ResponseError)) throw error;
		const notCompleted = promotionNotCompletedMetaSchema.safeParse(error.meta);
		if (!notCompleted.success) throw error;
		return notCompleted.data.result as T;
	}
}
