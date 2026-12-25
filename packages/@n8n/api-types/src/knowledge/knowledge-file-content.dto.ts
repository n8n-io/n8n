/** The most text that the editor gets for one knowledge file, so a large file opens fast. */
export const KNOWLEDGE_FILE_CONTENT_MAX_BYTES = 1024 * 1024;

/** The stored text of a knowledge file: the file as uploaded, or the text extracted from a PDF. */
export interface KnowledgeFileContentDto {
	content: string;
	/** True when the file has more text than `KNOWLEDGE_FILE_CONTENT_MAX_BYTES`. */
	truncated: boolean;
}
