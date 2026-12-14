import type { Unzipped } from 'fflate';
import { parse as parseYaml, YAMLParseError } from 'yaml';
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

type SkillFile = { file: File; path: string };

export type ImportedSkill = { location: string; skill: AgentSkill };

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

		const skillFiles = fileEntries.filter(({ path }) => isSkillPath(path));
		if (skillFiles.length > 1) {
			throw new AgentSkillImportError('agents.builder.skills.import.multipleSkills', {
				count: skillFiles.length,
			});
		}
		const [skillFile] = skillFiles;
		if (!skillFile) {
			throw new AgentSkillImportError('agents.builder.skills.import.missingSkillFile');
		}
		return await importSkill(fileEntries, skillFile, 'folder');
	}

	/** Reads each skill in a ZIP. A skill is a SKILL.md with its references and scripts. */
	async function importSkillZip(zip: File): Promise<ImportedSkill[]> {
		const groups = await readZip(zip);
		if (!groups.length) {
			throw new AgentSkillImportError('agents.builder.skills.import.zipMissingSkillFile');
		}
		const skills: ImportedSkill[] = [];
		for (const { skillFile, references } of groups) {
			try {
				skills.push({
					location: skillFile.path.substring(0, skillFile.path.lastIndexOf('/')) || '/',
					skill: await importSkill(references, skillFile, 'zip'),
				});
			} catch (error) {
				if (!(error instanceof AgentSkillImportError)) throw error;
				throw new AgentSkillImportError(error.i18nKey, error.interpolate, skillFile.path);
			}
		}
		return skills;
	}

	async function importSkill(
		fileEntries: SkillFile[],
		skillFile: SkillFile,
		source: 'folder' | 'zip',
	): Promise<AgentSkill> {
		const skillDir = skillFile.path.slice(0, -SKILL_FILE_NAME.length).replace(/\/$/, '');
		const skillContent = await readFileText(skillFile.file);
		const parsed = parseSkillMarkdown(skillContent);
		const references: AgentSkillReference[] = [];
		const seenPaths = new Set<string>();
		let totalReferenceLength = 0;

		for (const entry of fileEntries) {
			if (entry === skillFile) continue;
			const relativePath = pathRelativeToSkillDir(entry.path, skillDir);
			if (!relativePath) continue;
			if (source === 'folder') {
				if (relativePath.startsWith('scripts/')) {
					throw new AgentSkillImportError('agents.builder.skills.import.scriptsUnsupported');
				}
				if (!isReferencePath(relativePath)) continue;
			}
			if (seenPaths.has(relativePath)) {
				throw new AgentSkillImportError('agents.builder.skills.import.duplicateReference');
			}
			if (references.length >= AGENT_SKILL_REFERENCE_MAX_COUNT) {
				throw new AgentSkillImportError('agents.builder.skills.import.tooManyReferences');
			}
			// Pre-read guard so an oversized file never enters memory. Anything
			// bigger than this cannot pass the character check below.
			if (entry.file.size > MAX_REFERENCE_FILE_BYTES) {
				throw new AgentSkillImportError('agents.builder.skills.import.referenceTooLarge');
			}
			seenPaths.add(relativePath);

			const content = relativePath.startsWith('scripts/')
				? await readScriptText(entry.file, relativePath)
				: await readFileText(entry.file);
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

function isReferencePath(path: string, skillPath?: string) {
	if (path.startsWith('scripts/')) return true;
	if (!path.startsWith('references/')) return false;
	if (!isMarkdownPath(path)) {
		throw new AgentSkillImportError(
			'agents.builder.skills.import.referenceMarkdownOnly',
			undefined,
			skillPath,
		);
	}
	return true;
}

type ZipSkill = { name: string; references: string[] };

/** Check outer folders first: a reference named SKILL.md is not a new skill. */
function owningDirectory(path: string, skills: Map<string, ZipSkill>) {
	let dir = '';
	for (const part of path.split('/').slice(0, -1)) {
		if ((part === 'references' || part === 'scripts') && skills.has(dir)) return dir;
		dir += part + '/';
	}
	return undefined;
}

async function readZip(zip: File) {
	if (zip.size > MAX_ZIP_BYTES) {
		throw new AgentSkillImportError('agents.builder.skills.import.zipTooLarge');
	}
	const { unzipSync } = await import('fflate');
	const data = new Uint8Array(await readFileBytes(zip));
	const skills = new Map<string, ZipSkill>();
	let extractedBytes = 0;
	let unpacked: Unzipped;
	try {
		// Read the directory without inflating files. References can precede their skill.
		unzipSync(data, {
			filter: ({ name }) => {
				const path = normalizePath(name);
				if (!path.startsWith('__MACOSX/') && isSkillPath(path)) {
					skills.set(path.slice(0, -SKILL_FILE_NAME.length), { name, references: [] });
				}
				return false;
			},
		});
		for (const dir of skills.keys()) {
			if (owningDirectory(dir, skills) !== undefined) skills.delete(dir);
		}
		unpacked = unzipSync(data, {
			filter: ({ name, size, originalSize, compression }) => {
				const path = normalizePath(name);
				if (path.endsWith('/') || path.startsWith('__MACOSX/')) return false;
				const owner = owningDirectory(path, skills);
				if (owner === undefined && !isSkillPath(path)) return false;
				const skillPath = owner === undefined ? path : owner + SKILL_FILE_NAME;
				if (owner !== undefined && isReferencePath(path.slice(owner.length), skillPath)) {
					skills.get(owner)?.references.push(name);
				}
				// fflate copies stored entries by size, even if the declared original size differs.
				const entryBytes = compression === 0 ? Math.max(size, originalSize) : originalSize;
				if (entryBytes > MAX_REFERENCE_FILE_BYTES) {
					throw new AgentSkillImportError(
						'agents.builder.skills.import.referenceTooLarge',
						undefined,
						skillPath,
					);
				}
				// Stored sizes must match. With ZipCrypto, fflate copies the extra header and encrypted bytes.
				if (compression === 0 && size !== originalSize) {
					throw new AgentSkillImportError('agents.builder.skills.import.invalidZip');
				}
				extractedBytes += entryBytes;
				if (extractedBytes > MAX_ZIP_EXTRACTED_BYTES) {
					throw new AgentSkillImportError('agents.builder.skills.import.zipTooLarge');
				}
				return true;
			},
		});
	} catch (error) {
		if (error instanceof AgentSkillImportError) throw error;
		throw new AgentSkillImportError('agents.builder.skills.import.invalidZip');
	}
	function toFile(name: string): SkillFile {
		const path = normalizePath(name);
		return { path, file: new File([unpacked[name]], path) };
	}
	return Array.from(skills.values(), ({ name, references }) => ({
		skillFile: toFile(name),
		references: references.map(toFile),
	}));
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

function isSkillPath(path: string) {
	return path === SKILL_FILE_NAME || path.endsWith(`/${SKILL_FILE_NAME}`);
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
	} catch (error) {
		if (!(error instanceof YAMLParseError)) throw error;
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

async function readScriptText(file: File, path: string): Promise<string> {
	const bytes = await readFileBytes(file);
	let content: string;
	try {
		content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		throw new AgentSkillImportError('agents.builder.skills.import.invalidScript', { path });
	}
	if (content.includes('\0')) {
		throw new AgentSkillImportError('agents.builder.skills.import.invalidScript', { path });
	}
	return content;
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
