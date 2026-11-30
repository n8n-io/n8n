import { escapeLike, LIKE_ESCAPE_CLAUSE } from '@n8n/db';

import {
	ASK_USER_TOOL_NAMES,
	INVALID_TOOL_CALL_PART_TYPE,
	TOOL_CALL_PART_TYPE,
} from '../conversation-history-content';

const toAskUserMarker = (toolName: string) => `%"toolName":"${toolName}"%`;

/** Query parameters that match ask-user rows under the current and every former tool name. */
export const ASK_USER_CONTENT_MARKERS: Record<string, string> = Object.fromEntries(
	ASK_USER_TOOL_NAMES.map((toolName, index) => [
		`askUserMarker${index}`,
		toAskUserMarker(toolName),
	]),
);

/**
 * The serialized message of a row. Legacy rows store it as text. Agents rows
 * store it in a JSON column, which Postgres cannot match with `LIKE`, so the
 * Agents variant casts it to text first.
 */
export function contentText(alias: string, storage: 'text' | 'json' = 'text'): string {
	return storage === 'json' ? `CAST(${alias}.content AS TEXT)` : `${alias}.content`;
}

const askUserCondition = (content: string) =>
	`(${Object.keys(ASK_USER_CONTENT_MARKERS)
		.map((key) => `${content} LIKE :${key}`)
		.join(' OR ')})`;

export function buildSearchLikePattern(query: string): string {
	return `%${escapeLike(query.toLowerCase())}%`;
}

export function buildVisibleRowCondition(alias: string, content = contentText(alias)): string {
	return (
		`(${alias}.role = 'user'` +
		` OR (${content} NOT LIKE :toolCallMarker AND ${content} NOT LIKE :invalidToolCallMarker)` +
		` OR ${askUserCondition(content)})`
	);
}

export const VISIBLE_ROW_MARKERS = {
	...ASK_USER_CONTENT_MARKERS,
	toolCallMarker: `%"type":"${TOOL_CALL_PART_TYPE}"%`,
	invalidToolCallMarker: `%"type":"${INVALID_TOOL_CALL_PART_TYPE}"%`,
};

export function buildMessageMatchCondition(alias: string, content = contentText(alias)): string {
	return (
		`((${alias}.role = 'user' AND LOWER(${content}) LIKE :pattern ${LIKE_ESCAPE_CLAUSE})` +
		` OR (${alias}.role = 'assistant' AND ${askUserCondition(content)}` +
		` AND LOWER(${content}) LIKE :pattern ${LIKE_ESCAPE_CLAUSE}))`
	);
}

/**
 * Agents rows that the transcript shows. Machine turns, such as stop reports
 * and hidden system messages, carry `origin.hidden` and are not conversation.
 * An input with an origin and no `modelContextAt` is still queued, was
 * discarded or was rejected: the runtime history leaves it out, so recall
 * does too.
 */
export function buildShownAgentRowCondition(alias: string): string {
	return (
		`((${alias}.origin IS NULL OR CAST(${alias}.origin AS TEXT) NOT LIKE :hiddenOriginMarker)` +
		` AND (${alias}.modelContextAt IS NOT NULL OR ${alias}.origin IS NULL))`
	);
}

export const HIDDEN_ORIGIN_MARKERS = { hiddenOriginMarker: '%"hidden":true%' };
