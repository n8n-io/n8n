import { KNOWLEDGE_FILE_CONTENT_MAX_BYTES, type KnowledgeFileContentDto } from '@n8n/api-types';
import { StringDecoder } from 'node:string_decoder';

const LINE_FEED = 0x0a;

/**
 * Cuts a long text at a line break, so that a CSV preview ends with a whole row. A line break
 * in the first half of the limit would hide most of the preview, so the cut is at the limit then.
 */
export function toKnowledgeFileContentDto(stored: Buffer): KnowledgeFileContentDto {
	if (stored.byteLength <= KNOWLEDGE_FILE_CONTENT_MAX_BYTES) {
		return { content: stored.toString('utf-8'), truncated: false };
	}

	const head = stored.subarray(0, KNOWLEDGE_FILE_CONTENT_MAX_BYTES);
	// A line that ends right at the limit is whole.
	const lineEnd =
		stored[KNOWLEDGE_FILE_CONTENT_MAX_BYTES] === LINE_FEED
			? KNOWLEDGE_FILE_CONTENT_MAX_BYTES
			: head.lastIndexOf(LINE_FEED);
	const content =
		lineEnd >= KNOWLEDGE_FILE_CONTENT_MAX_BYTES / 2
			? head.subarray(0, lineEnd).toString('utf-8')
			: // The UTF-8 decoder holds back a character that the limit splits.
				new StringDecoder().write(head);

	return { content, truncated: true };
}
