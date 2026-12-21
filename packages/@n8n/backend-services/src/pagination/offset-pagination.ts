import { MAX_ITEMS_PER_PAGE } from '@n8n/api-types';
import { BadRequestError } from '@n8n/errors';
import { jsonParse } from 'n8n-workflow';

type PaginationBase = { limit: number };

export type PaginationOffsetDecoded = PaginationBase & { offset: number };

export type PaginationCursorDecoded = PaginationBase & { lastId: string };

export type OffsetPagination = PaginationBase & {
	offset: number;
	numberOfTotalRecords: number;
	cursorState?: Record<string, string>;
};

export type CursorPagination = PaginationBase & { lastId: string; numberOfNextRecords: number };

export const decodeCursor = (cursor: string): PaginationOffsetDecoded | PaginationCursorDecoded => {
	return jsonParse(Buffer.from(cursor, 'base64').toString());
};

/**
 * Resolves the offset and limit to query with for a list endpoint either from defaults
 * or from a provided cursor.
 *
 * The cursor is client-supplied and opaque, so its decoded values are untrusted:
 * a forged cursor must not reach the query with a negative offset or a limit
 * beyond `MAX_ITEMS_PER_PAGE`. Both are rejected as an invalid cursor.
 */
export function resolveOffsetPagination({
	cursor,
	limit: queryLimit,
	offset: queryOffset,
}: {
	cursor?: string;
	limit: number;
	offset?: number;
}): { offset: number; limit: number } {
	let limit = queryLimit;
	let offset = queryOffset ?? 0;

	if (cursor) {
		try {
			const decoded = decodeCursor(cursor);
			if (!('offset' in decoded)) {
				throw new BadRequestError('An invalid cursor was provided');
			}
			if (!Number.isInteger(decoded.offset) || decoded.offset < 0) {
				throw new BadRequestError('An invalid cursor was provided');
			}
			const decodedLimit = decoded.limit || queryLimit;
			if (
				!Number.isInteger(decodedLimit) ||
				decodedLimit < 1 ||
				decodedLimit > MAX_ITEMS_PER_PAGE
			) {
				throw new BadRequestError('An invalid cursor was provided');
			}
			offset = decoded.offset;
			limit = decodedLimit;
		} catch {
			throw new BadRequestError('An invalid cursor was provided');
		}
	}

	return { offset, limit };
}

const encodeOffSetPagination = (pagination: OffsetPagination): string | null => {
	if (pagination.numberOfTotalRecords > pagination.offset + pagination.limit) {
		return Buffer.from(
			JSON.stringify({
				limit: pagination.limit,
				offset: pagination.offset + pagination.limit,
				...pagination.cursorState,
			}),
		).toString('base64');
	}
	return null;
};

const encodeCursorPagination = (pagination: CursorPagination): string | null => {
	if (pagination.numberOfNextRecords) {
		return Buffer.from(
			JSON.stringify({
				lastId: pagination.lastId,
				limit: pagination.limit,
			}),
		).toString('base64');
	}
	return null;
};

export const encodeNextCursor = (
	pagination: OffsetPagination | CursorPagination,
): string | null => {
	if ('offset' in pagination) {
		return encodeOffSetPagination(pagination);
	}
	return encodeCursorPagination(pagination);
};

export function paginateArray<T>(
	items: T[],
	{ offset, limit }: { offset: number; limit: number },
): { data: T[]; nextCursor: string | null } {
	return {
		data: items.slice(offset, offset + limit),
		nextCursor: encodeNextCursor({
			offset,
			limit,
			numberOfTotalRecords: items.length,
		}),
	};
}
