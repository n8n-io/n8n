import type { IconName } from '@n8n/design-system';

const fileExtensionIconMap: Record<string, IconName> = {
	json: 'json',
	csv: 'table',
	tsv: 'table',
	xls: 'table',
	xlsx: 'table',
	ods: 'table',
	zip: 'file-archive',
	gz: 'file-archive',
	tgz: 'file-archive',
	tar: 'file-archive',
	rar: 'file-archive',
	'7z': 'file-archive',
	js: 'file-code',
	ts: 'file-code',
	py: 'file-code',
	html: 'file-code',
	css: 'file-code',
	xml: 'file-code',
	yaml: 'file-code',
	yml: 'file-code',
	sh: 'file-code',
	sql: 'file-code',
	txt: 'file-text',
	md: 'markdown',
	mdx: 'markdown',
	pdf: 'file-text',
	doc: 'file-text',
	docx: 'file-text',
	rtf: 'file-text',
};

/** A sandbox file name is a path in outputs/. The browser saves the base name. **/
export function sessionFileBaseName(fileName: string): string {
	return fileName.slice(fileName.lastIndexOf('/') + 1);
}

/** The icon of a file type: from the MIME type group first, then from the extension. **/
export function sessionFileIcon(file: { fileName: string; mimeType: string }): IconName {
	const mimeGroup = file.mimeType.split('/')[0];
	if (mimeGroup === 'image') return 'image';
	if (mimeGroup === 'video') return 'video';
	if (mimeGroup === 'audio') return 'volume-2';
	const baseName = sessionFileBaseName(file.fileName);
	const dot = baseName.lastIndexOf('.');
	const extension = dot > 0 ? baseName.slice(dot + 1).toLowerCase() : '';
	return fileExtensionIconMap[extension] ?? 'file';
}
