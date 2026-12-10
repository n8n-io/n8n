import { z } from 'zod';

import { Z } from '../../zod-class';

/** The text file extensions that a builder can write by hand. A PDF is an upload only. */
export const KNOWLEDGE_TEXT_FILE_EXTENSIONS = ['.md', '.txt', '.csv'] as const;

/**
 * A text file that the builder writes in the editor instead of an upload. The server checks the
 * size of `content` against the file size limit of knowledge, as for an upload.
 */
export class CreateKnowledgeCollectionTextFileDto extends Z.class(
	{
		fileName: z
			.string()
			.trim()
			.min(1)
			.max(255)
			.refine(
				(name) =>
					KNOWLEDGE_TEXT_FILE_EXTENSIONS.some(
						(ext) => name.toLowerCase().endsWith(ext) && name.length > ext.length,
					),
				'Use a name that ends with .md, .txt, or .csv.',
			),
		content: z.string().min(1),
	},
	{ strict: true },
) {}
