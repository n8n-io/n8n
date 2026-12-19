import { getKnowledgeContentFileName } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';

import { collection, enabled, id, knowledge, page, pagination } from './access';
import { type Call, type Operation, operation, OperationError } from '../../operation';

const maxBytes = 128 * 1024;
const file = collection.extend({ fileId: id });
const text = collection.extend({
	fileName: z
		.string()
		.max(255)
		.regex(/^[^/\\:]+\.(?:csv|md|markdown|txt)$/i)
		.refine((name) => getKnowledgeContentFileName(name) === name),
	content: z
		.string()
		.min(1)
		.max(maxBytes)
		.refine((value) => Buffer.byteLength(value) <= maxBytes && !value.includes('\0')),
});

const mimeTypes: Record<string, string> = {
	'.csv': 'text/csv',
	'.md': 'text/markdown',
	'.markdown': 'text/markdown',
	'.txt': 'text/plain',
};

async function upload(
	call: Call,
	{ fileName, content, fileId, ...ref }: z.output<typeof text> & { fileId?: string },
) {
	const { KnowledgeCollectionCatalogService, KnowledgeCollectionFileService } =
		await knowledge(call);
	const { user, signal } = call;
	await Container.get(KnowledgeCollectionCatalogService).getInProject(user, ref, 'agent:update');
	const service = Container.get(KnowledgeCollectionFileService);
	signal.throwIfAborted();
	// The collection service reads a disk upload. The caller supplies metadata, never the path.
	const destination = await mkdtemp(join(tmpdir(), 'n8n-knowledge-'));
	try {
		const buffer = Buffer.from(content);
		const filename = 'upload';
		const path = join(destination, filename);
		await writeFile(path, buffer, { flag: 'wx', mode: 0o600, signal });
		const uploadFile = {
			fieldname: 'files',
			originalname: fileName,
			mimetype: mimeTypes[extname(fileName).toLowerCase()],
			encoding: 'utf8',
			size: buffer.byteLength,
			stream: Readable.from(buffer),
			buffer,
			destination,
			filename,
			path,
		};
		signal.throwIfAborted();
		if (fileId) {
			return (await service.replaceFile({ user, ...ref, fileId, file: uploadFile })).file;
		}
		const [saved] = await service.uploadFiles({ user, ...ref, files: [uploadFile] });
		return saved.file;
	} finally {
		await rm(destination, { recursive: true, force: true });
	}
}

export function fileActions(): Operation[] {
	return [
		operation({
			name: 'list_knowledge_files',
			description: 'List the files in a collection, with IDs, names, sizes and total bytes.',
			risk: 'read',
			scope: { editor: 'knowledge:read' },
			enabled,
			input: collection.extend(pagination),
			run: async (call, { offset, limit, ...ref }) => {
				const { KnowledgeCollectionFileService } = await knowledge(call);
				const { data, totalSizeBytes } = await Container.get(
					KnowledgeCollectionFileService,
				).listFiles(call.user, ref);
				return { ...page(data, { offset, limit }), totalSizeBytes };
			},
		}),
		operation({
			name: 'export_knowledge_file',
			description:
				'Read stored text (including extracted PDF text) in 128 KiB pages. Pass nextOffset as offset to continue. If truncated is true, the editor preview omits the rest of the file.',
			risk: 'read',
			scope: { editor: 'knowledge:read' },
			enabled,
			input: file.extend({ offset: pagination.offset }),
			run: async (call, { offset, ...ref }) => {
				const { KnowledgeCollectionFileService } = await knowledge(call);
				const preview = await Container.get(KnowledgeCollectionFileService).readFileContent({
					user: call.user,
					...ref,
				});
				const bytes = Buffer.from(preview.content);
				if (offset > bytes.length || (bytes[offset] >= 0x80 && bytes[offset] < 0xc0)) {
					throw new OperationError('Use nextOffset from the previous page.');
				}
				// Leave an incomplete UTF-8 character for the next page.
				const content = new StringDecoder().write(bytes.subarray(offset, offset + maxBytes));
				const end = offset + Buffer.byteLength(content);
				return {
					content,
					nextOffset: end < bytes.length ? end : undefined,
					truncated: preview.truncated,
				};
			},
		}),
		operation({
			name: 'import_knowledge_file',
			description:
				'Add one inline UTF-8 text file (.txt, .md, .markdown or .csv) up to 128 KiB. Use a unique file name without a path.',
			risk: 'write',
			scope: { editor: 'knowledge:update' },
			enabled,
			input: text,
			run: upload,
		}),
		operation({
			name: 'replace_knowledge_file',
			description:
				'Replace a collection file with inline UTF-8 text up to 128 KiB. Keep the stored name. The file gets a new ID.',
			risk: 'destructive',
			scope: { editor: 'knowledge:update' },
			enabled,
			input: text.extend({ fileId: id }),
			run: upload,
		}),
		operation({
			name: 'delete_knowledge_file',
			description: 'Permanently delete one file from a collection.',
			risk: 'destructive',
			scope: { editor: 'knowledge:delete' },
			enabled,
			input: file,
			run: async (call, ref) => {
				const { KnowledgeCollectionFileService } = await knowledge(call);
				await Container.get(KnowledgeCollectionFileService).deleteFile({ user: call.user, ...ref });
				return { success: true };
			},
		}),
	];
}
