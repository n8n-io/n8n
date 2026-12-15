import type { RequestHandler } from 'express';
import { z } from 'zod/v3';

import {
	ExecutionNotFoundError,
	MAX_METADATA_KEY_LENGTH,
	MAX_METADATA_VALUE_LENGTH,
	METADATA_SCOPES,
	type ExecutionMetadataStore,
} from '../../execution';
import type {
	CountMetadataValuesResponse,
	DeleteMetadataValueResponse,
	ReplaceHostMetadataResponse,
	SearchMetadataResponse,
} from '../api.types';
import { fail } from '../error-response';

export const metadataKeySchema = z.string().min(1).max(MAX_METADATA_KEY_LENGTH);
export const metadataValueSchema = z.string().min(1).max(MAX_METADATA_VALUE_LENGTH);

/** A list filter condition: the execution has a metadata row with this scope, key and value. */
export const metadataConditionSchema = z
	.object({ scope: z.enum(METADATA_SCOPES), key: metadataKeySchema, value: metadataValueSchema })
	.strict();

const ExecutionIdParams = z.object({ id: z.string().uuid() });

const ReplaceHostMetadataBody = z
	.object({
		values: z
			.record(metadataKeySchema, z.array(metadataValueSchema).max(100))
			.refine((values) => Object.keys(values).length <= 20, {
				message: 'at most 20 keys in one write',
			}),
	})
	.strict();

const SearchMetadataBody = z
	.object({
		executionIds: z.array(z.string().uuid()).min(1).max(1_000),
		scope: z.enum(METADATA_SCOPES),
	})
	.strict();

const DeleteMetadataValueBody = z
	.object({ scope: z.literal('host'), key: metadataKeySchema, value: metadataValueSchema })
	.strict();

const CountMetadataValuesBody = z
	.object({ scope: z.literal('host'), key: metadataKeySchema })
	.strict();

/** `PUT /:id/metadata/host`. Only the host writes here, never the workflow. */
export function createReplaceHostMetadataHandler(
	metadataStore: ExecutionMetadataStore,
): RequestHandler {
	return async (req, res) => {
		const params = ExecutionIdParams.safeParse(req.params);
		if (!params.success) {
			fail(res, 400, { error: 'invalid_request', details: params.error.flatten() });
			return;
		}
		const parsed = ReplaceHostMetadataBody.safeParse(req.body);
		if (!parsed.success) {
			fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
			return;
		}

		const executionId = params.data.id;
		try {
			const metadata = await metadataStore.replaceHostMetadata(executionId, parsed.data.values);
			const body: ReplaceHostMetadataResponse = { executionId, metadata };
			res.status(200).json(body);
		} catch (error) {
			if (error instanceof ExecutionNotFoundError) {
				fail(res, 404, { error: 'not_found' });
				return;
			}
			throw error;
		}
	};
}

/** `POST /metadata/search`. The caller has already decided which executions it may read. */
export function createSearchMetadataHandler(metadataStore: ExecutionMetadataStore): RequestHandler {
	return async (req, res) => {
		const parsed = SearchMetadataBody.safeParse(req.body);
		if (!parsed.success) {
			fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
			return;
		}
		const items = await metadataStore.findMetadata(parsed.data.executionIds, parsed.data.scope);
		const body: SearchMetadataResponse = { items };
		res.status(200).json(body);
	};
}

/** `POST /metadata/delete-value`. For a value that the host no longer has, such as a deleted tag. */
export function createDeleteMetadataValueHandler(
	metadataStore: ExecutionMetadataStore,
): RequestHandler {
	return async (req, res) => {
		const parsed = DeleteMetadataValueBody.safeParse(req.body);
		if (!parsed.success) {
			fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
			return;
		}
		const executions = await metadataStore.deleteHostValue(parsed.data.key, parsed.data.value);
		const body: DeleteMetadataValueResponse = { executions };
		res.status(200).json(body);
	};
}

/** `POST /metadata/count-values`. */
export function createCountMetadataValuesHandler(
	metadataStore: ExecutionMetadataStore,
): RequestHandler {
	return async (req, res) => {
		const parsed = CountMetadataValuesBody.safeParse(req.body);
		if (!parsed.success) {
			fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
			return;
		}
		const counts = await metadataStore.countHostValues(parsed.data.key);
		const body: CountMetadataValuesResponse = { counts };
		res.status(200).json(body);
	};
}
