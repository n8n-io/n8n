import type { Unzipped } from 'fflate';
import { parse as parseYaml } from 'yaml';
import {
	AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH,
	AGENT_SKILL_REFERENCE_MAX_COUNT,
	AGENT_SKILL_REFERENCES_TOTAL_MAX_LENGTH,
} from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';

import type { AgentSkill, AgentSkillReference } from '../types';

const SKILL_FILE_NAME = 'SKILL.md';
const FRONTMATTER_DELIMITER = '---';
/** Largest UTF-8 encoding of a reference at the character limit: 4 bytes per character. */
const MAX_REFERENCE_FILE_BYTES = AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH * 4;
const MAX_ZIP_BYTES = 100 * 1024 * 1024;
/** Limit for the SKILL.md and reference files that a ZIP unpacks into memory. */
const MAX_ZIP_EXTRACTED_BYTES = 64 * 1024 * 1024;

export class AgentSkillImportError extends Error {
	constructor(
		readonly i18nKey: BaseTextKey,
		readonly interpolate?: Record<string, string | number>,
		/** Set for a ZIP upload: the SKILL.md of the skill that failed. */
		readonly skillPath?: string,
	) {
		super(i18nKey);
	}
}

type SkillFrontmatter = {
	name?: unknown;
	description?: unknown;
};

type SkillFile = {
	file: File;
	path: string;
	/** Set for a ZIP entry that is too large to unpack. */
	tooLarge?: boolean;
};

export function useAgentSkillImport() {
	async function importSkillFiles(files: File[]): Promise<AgentSkill> {
		return await importFiles(
			files.map((file) => ({
				file,
				path: normalizePath(file.webkitRelativePath || file.name),
			})),
		);
	}

	async function importSkillEntries(entries: FileSystemEntry[]): Promise<AgentSkill> {
		const files = (await Promise.all(entries.map(readEntry))).flat();
		return await importFiles(files);
	}

	async function importFiles(fileEntries: SkillFile[]): Promise<AgentSkill> {
		if (fileEntries.length === 0) {
			throw new AgentSkillImportError('agents.builder.skills.import.noFiles');
		}

		const skillFiles = findSkillFiles(fileEntries);
		if (skillFiles.length > 1) {
			throw new AgentSkillImportError('agents.builder.skills.import.multipleSkills', {
				count: skillFiles.length,
			});
		}
		const [skillFile] = skillFiles;
		if (!skillFile) {
			throw new AgentSkillImportError('agents.builder.skills.import.missingSkillFile');
		}
		return await importSkill(fileEntries, skillFile);
	}

	/** Reads each skill in a ZIP. A skill is a SKILL.md with its `references/` folder. */
	async function importSkillZip(zip: File): Promise<AgentSkill[]> {
		const fileEntries = await readZip(zip);
		const skillFiles = findSkillFiles(fileEntries);
		if (skillFiles.length === 0) {
			throw new AgentSkillImportError('agents.builder.skills.import.zipMissingSkillFile');
		}
		const skills: AgentSkill[] = [];
		for (const skillFile of skillFiles) {
			try {
				skills.push(await importSkill(fileEntries, skillFile));
			} catch (error) {
				if (!(error instanceof AgentSkillImportError)) throw error;
				throw new AgentSkillImportError(error.i18nKey, error.interpolate, skillFile.path);
			}
		}
		return skills;
	}

	async function importSkill(fileEntries: SkillFile[], skillFile: SkillFile): Promise<AgentSkill> {
		if (skillFile.tooLarge) {
			throw new AgentSkillImportError('agents.builder.skills.import.referenceTooLarge');
		}
		const skillDir = skillDirOf(skillFile.path);
		const skillContent = await readFileText(skillFile.file);
		const parsed = parseSkillMarkdown(skillContent);
		const references: AgentSkillReference[] = [];
		const seenPaths = new Set<string>();
		let totalReferenceLength = 0;

		for (const entry of fileEntries) {
			if (entry === skillFile) continue;
			const relativePath = pathRelativeToSkillDir(entry.path, skillDir);
			if (!relativePath) continue;
			if (relativePath === SKILL_FILE_NAME) continue;
			if (relativePath.startsWith('scripts/')) {
				throw new AgentSkillImportError('agents.builder.skills.import.scriptsUnsupported');
			}
			if (!relativePath.startsWith('references/')) continue;
			if (!isMarkdownPath(relativePath)) {
				throw new AgentSkillImportError('agents.builder.skills.import.referenceMarkdownOnly');
			}
			if (seenPaths.has(relativePath)) {
				throw new AgentSkillImportError('agents.builder.skills.import.duplicateReference');
			}
			if (references.length >= AGENT_SKILL_REFERENCE_MAX_COUNT) {
				throw new AgentSkillImportError('agents.builder.skills.import.tooManyReferences');
			}
			// Pre-read guard so an oversized file never enters memory. Anything
			// bigger than this cannot pass the character check below.
			if (entry.tooLarge || entry.file.size > MAX_REFERENCE_FILE_BYTES) {
				throw new AgentSkillImportError('agents.builder.skills.import.referenceTooLarge');
			}
			seenPaths.add(relativePath);

			const content = await readFileText(entry.file);
			if (content.length > AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH) {
				throw new AgentSkillImportError('agents.builder.skills.import.referenceTooLarge');
			}
			totalReferenceLength += content.length;
			if (totalReferenceLength > AGENT_SKILL_REFERENCES_TOTAL_MAX_LENGTH) {
				throw new AgentSkillImportError('agents.builder.skills.import.referencesTooLarge');
			}
			references.push({
				path: relativePath,
				content,
			});
		}

		return {
			...parsed,
			references: references.length > 0 ? references : undefined,
		};
	}

	return { importSkillFiles, importSkillEntries, importSkillZip };
}

function isIgnoredZipPath(path: string): boolean {
	return !path || path.endsWith('/') || path.startsWith('__MACOSX/');
}

function isZipPathToExtract(path: string, skillDirs: string[]): boolean {
	if (isSkillFilePath(path)) return true;
	if (!isMarkdownPath(path)) return false;
	return skillDirs.some((dir) => pathRelativeToSkillDir(path, dir)?.startsWith('references/'));
}

function unzipOrThrow(unzip: () => Unzipped): Unzipped {
	try {
		return unzip();
	} catch {
		throw new AgentSkillImportError('agents.builder.skills.import.invalidZip');
	}
}

/**
 * Unpacks only each SKILL.md and the markdown files in its `references/` folder. Other files
 * keep their path with no content, so the import still refuses scripts and non-markdown
 * references by path. A file that is too large is not unpacked. The skill that holds it fails.
 */
async function readZip(zip: File): Promise<SkillFile[]> {
	if (zip.size > MAX_ZIP_BYTES) {
		throw new AgentSkillImportError('agents.builder.skills.import.zipTooLarge');
	}
	const { unzipSync } = await import('fflate');
	const data = new Uint8Array(await readFileBytes(zip));

	// First pass: list the entries without unpacking them, to find the skill folders.
	const entries: Array<{ name: string; path: string; size: number }> = [];
	unzipOrThrow(() =>
		unzipSync(data, {
			filter: ({ name, originalSize }) => {
				const path = normalizePath(name);
				if (!isIgnoredZipPath(path)) entries.push({ name, path, size: originalSize });
				return false;
			},
		}),
	);
	const skillDirs = entries
		.filter(({ path }) => isSkillFilePath(path))
		.map(({ path }) => skillDirOf(path));

	const toExtract = new Set<string>();
	const tooLarge = new Set<string>();
	let extractedBytes = 0;
	for (const { name, path, size } of entries) {
		if (!isZipPathToExtract(path, skillDirs)) continue;
		if (size > MAX_REFERENCE_FILE_BYTES) {
			tooLarge.add(name);
			continue;
		}
		extractedBytes += size;
		if (extractedBytes > MAX_ZIP_EXTRACTED_BYTES) {
			throw new AgentSkillImportError('agents.builder.skills.import.zipTooLarge');
		}
		toExtract.add(name);
	}

	const unpacked = unzipOrThrow(() =>
		unzipSync(data, { filter: ({ name }) => toExtract.has(name) }),
	);
	return entries.map(({ name, path }) => {
		const bytes = unpacked[name];
		return {
			file: bytes ? new File([bytes], path) : new File([], path),
			path,
			tooLarge: tooLarge.has(name),
		};
	});
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
	return entry.isFile;
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
	return entry.isDirectory;
}

async function readEntry(entry: FileSystemEntry): Promise<SkillFile[]> {
	if (isFileEntry(entry)) {
		const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
		return [{ file, path: normalizePath(entry.fullPath) }];
	}
	if (!isDirectoryEntry(entry)) return [];

	const reader = entry.createReader();
	const files: SkillFile[] = [];
	let entries: FileSystemEntry[];
	do {
		// Directory readers can return more than one batch.
		entries = await new Promise<FileSystemEntry[]>((resolve, reject) =>
			reader.readEntries(resolve, reject),
		);
		for (const child of entries) {
			files.push(...(await readEntry(child)));
		}
	} while (entries.length > 0);
	return files;
}

function isSkillFilePath(path: string): boolean {
	return path === SKILL_FILE_NAME || path.endsWith(`/${SKILL_FILE_NAME}`);
}

function skillDirOf(skillFilePath: string): string {
	return skillFilePath.slice(0, -SKILL_FILE_NAME.length).replace(/\/$/, '');
}

function findSkillFiles(entries: SkillFile[]) {
	return entries.filter((entry) => isSkillFilePath(entry.path));
}

function pathRelativeToSkillDir(path: string, skillDir: string): string | null {
	if (!skillDir) return path;
	if (!path.startsWith(`${skillDir}/`)) return null;
	return path.slice(skillDir.length + 1);
}

export function parseSkillMarkdown(content: string): AgentSkill {
	const lines = content.split(/\r?\n/);
	if (lines[0]?.trim() !== FRONTMATTER_DELIMITER) {
		throw new AgentSkillImportError('agents.builder.skills.import.missingFrontmatter');
	}
	const endIndex = lines.findIndex(
		(line, index) => index > 0 && line.trim() === FRONTMATTER_DELIMITER,
	);
	if (endIndex === -1) {
		throw new AgentSkillImportError('agents.builder.skills.import.invalidFrontmatter');
	}

	let data: SkillFrontmatter | null;
	try {
		data = parseYaml(lines.slice(1, endIndex).join('\n')) as SkillFrontmatter | null;
	} catch {
		throw new AgentSkillImportError('agents.builder.skills.import.invalidFrontmatter');
	}
	if (!isRecord(data)) {
		throw new AgentSkillImportError('agents.builder.skills.import.invalidFrontmatter');
	}

	const name = readRequiredString(data.name, 'name');
	const description = readRequiredString(data.description, 'description');
	const instructions = lines
		.slice(endIndex + 1)
		.join('\n')
		.trim();
	if (!instructions) {
		throw new AgentSkillImportError('agents.builder.skills.validation.instructionsRequired');
	}

	return {
		name,
		description,
		instructions,
	};
}

function readRequiredString(value: unknown, field: 'name' | 'description'): string {
	if (typeof value !== 'string' || !value.trim()) {
		throw new AgentSkillImportError(
			field === 'name'
				? 'agents.builder.skills.import.missingName'
				: 'agents.builder.skills.import.missingDescription',
		);
	}
	return value.trim();
}

function normalizePath(path: string): string {
	return path.replaceAll('\\', '/').replace(/^\/+/, '');
}

function isMarkdownPath(path: string): boolean {
	return path.endsWith('.md') || path.endsWith('.markdown');
}

async function readFileText(file: File): Promise<string> {
	if (typeof file.text === 'function') return await file.text();
	return await new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? ''));
		reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
		reader.readAsText(file);
	});
}

async function readFileBytes(file: File): Promise<ArrayBuffer> {
	if (typeof file.arrayBuffer === 'function') return await file.arrayBuffer();
	return await new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (reader.result instanceof ArrayBuffer) resolve(reader.result);
			else reject(new Error('Could not read file'));
		};
		reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
		reader.readAsArrayBuffer(file);
	});
}
