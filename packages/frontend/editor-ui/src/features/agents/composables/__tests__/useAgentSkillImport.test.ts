import { strToU8, zipSync } from 'fflate';
import { AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH } from '@n8n/api-types';

import {
	AgentSkillImportError,
	useAgentSkillImport,
} from '@/features/agents/composables/useAgentSkillImport';

/** One byte more than the largest reference file that the ZIP reader unpacks. */
const oversizedReferenceLength = AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH * 4 + 1;

function skillMarkdown(name: string) {
	return `---\nname: ${name}\ndescription: ${name} description\n---\nUse ${name}.`;
}

function zipFile(entries: Record<string, string>) {
	const files = Object.fromEntries(
		Object.entries(entries).map(([path, content]) => [path, strToU8(content)]),
	);
	return new File([zipSync(files)], 'plugin.zip', { type: 'application/zip' });
}

async function importError(zip: File): Promise<AgentSkillImportError> {
	const error: unknown = await useAgentSkillImport()
		.importSkillZip(zip)
		.catch((cause: unknown) => cause);
	if (!(error instanceof AgentSkillImportError)) throw new Error('Expected an import error');
	return error;
}

describe('useAgentSkillImport', () => {
	describe('importSkillZip', () => {
		it('reads each skill in the ZIP with its own references', async () => {
			const skills = await useAgentSkillImport().importSkillZip(
				zipFile({
					'plugin/README.md': 'Not a skill.',
					'plugin/assets/logo.png': 'binary',
					'plugin/skills/brand-voice/SKILL.md': skillMarkdown('brand-voice'),
					'plugin/skills/brand-voice/references/tone.md': 'Be warm.',
					'plugin/skills/research/SKILL.md': skillMarkdown('research'),
					'__MACOSX/plugin/skills/research/._SKILL.md': 'metadata',
				}),
			);

			expect(skills.map(({ location }) => location)).toEqual([
				'plugin/skills/brand-voice',
				'plugin/skills/research',
			]);
			expect(skills.map(({ skill }) => skill)).toEqual([
				{
					name: 'brand-voice',
					description: 'brand-voice description',
					instructions: 'Use brand-voice.',
					references: [{ path: 'references/tone.md', content: 'Be warm.' }],
				},
				{
					name: 'research',
					description: 'research description',
					instructions: 'Use research.',
					references: undefined,
				},
			]);
		});

		it('keeps SKILL.md under references as a document even when it comes first', async () => {
			const skills = await useAgentSkillImport().importSkillZip(
				zipFile({
					'a/references/SKILL.md': 'Example',
					'a/SKILL.md': skillMarkdown('a'),
				}),
			);
			expect(skills.map(({ skill }) => skill)).toMatchObject([
				{ name: 'a', references: [{ path: 'references/SKILL.md', content: 'Example' }] },
			]);
		});

		it.each([
			['invalid UTF-8', new Uint8Array([0x80])],
			['a null character', strToU8('a\0b')],
		] as const)('names the script that contains %s', async (_, bytes) => {
			const zip = zipSync({
				'brand/SKILL.md': strToU8(skillMarkdown('brand')),
				'brand/scripts/check.py': bytes,
			});
			const error = await importError(new File([zip], 'brand.zip'));
			expect(error.i18nKey).toBe('agents.builder.skills.import.invalidScript');
			expect(error.skillPath).toBe('brand/SKILL.md');
			expect(error.interpolate).toEqual({ path: 'scripts/check.py' });
		});

		it('names the SKILL.md of the skill that cannot be imported', async () => {
			const error = await importError(
				zipFile({
					'skills/ok/SKILL.md': skillMarkdown('ok'),
					'skills/broken/SKILL.md': skillMarkdown('broken'),
					'skills/broken/references/data.txt': 'data',
				}),
			);

			expect(error.i18nKey).toBe('agents.builder.skills.import.referenceMarkdownOnly');
			expect(error.skillPath).toBe('skills/broken/SKILL.md');
		});

		it('names the SKILL.md whose frontmatter is not valid YAML', async () => {
			const error = await importError(
				zipFile({
					'skills/broken/SKILL.md': '---\nname: [broken\ndescription: x\n---\nUse it.',
				}),
			);

			expect(error.i18nKey).toBe('agents.builder.skills.import.invalidFrontmatter');
			expect(error.skillPath).toBe('skills/broken/SKILL.md');
		});

		it('reads a stored SKILL.md without a password', async () => {
			const bytes = zipSync({ 'SKILL.md': strToU8(skillMarkdown('research')) }, { level: 0 });

			const skills = await useAgentSkillImport().importSkillZip(new File([bytes], 'plugin.zip'));
			expect(skills).toMatchObject([{ location: '/', skill: { name: 'research' } }]);
		});

		it('reports a password-protected stored SKILL.md as an invalid ZIP', async () => {
			// ZipCrypto includes a 12-byte header in the stored size only.
			const bytes = zipSync({ 'SKILL.md': new Uint8Array(12 + 40) }, { level: 0 });
			const view = new DataView(bytes.buffer);
			const directory = view.getUint32(bytes.length - 6, true);
			view.setUint16(6, 1, true);
			view.setUint16(directory + 8, 1, true);
			view.setUint32(22, 40, true);
			view.setUint32(directory + 24, 40, true);

			const error = await importError(new File([bytes], 'plugin.zip'));
			expect(error.i18nKey).toBe('agents.builder.skills.import.invalidZip');
			expect(error.skillPath).toBeUndefined();
		});

		it('rejects a stored SKILL.md that understates its size before parsing it', async () => {
			const bytes = zipSync({ 'SKILL.md': new Uint8Array(oversizedReferenceLength) }, { level: 0 });
			// The final 22 bytes contain the directory offset. Understate the uncompressed size.
			const view = new DataView(bytes.buffer);
			const directory = view.getUint32(bytes.length - 6, true);
			view.setUint32(directory + 24, 1, true);

			const error = await importError(new File([bytes], 'plugin.zip'));
			expect(error.i18nKey).toBe('agents.builder.skills.import.referenceTooLarge');
			expect(error.skillPath).toBe('SKILL.md');
		});

		it('ignores a large reference file outside the skill folders', async () => {
			const skills = await useAgentSkillImport().importSkillZip(
				zipFile({
					'docs/references/big.md': 'x'.repeat(oversizedReferenceLength),
					'skills/ok/SKILL.md': skillMarkdown('ok'),
				}),
			);

			expect(skills.map(({ skill }) => skill.name)).toEqual(['ok']);
		});

		it('names the SKILL.md of the skill with a reference file that is too large', async () => {
			const error = await importError(
				zipFile({
					'skills/ok/SKILL.md': skillMarkdown('ok'),
					'skills/big/SKILL.md': skillMarkdown('big'),
					'skills/big/references/big.md': 'x'.repeat(oversizedReferenceLength),
				}),
			);

			expect(error.i18nKey).toBe('agents.builder.skills.import.referenceTooLarge');
			expect(error.skillPath).toBe('skills/big/SKILL.md');
		});

		it.each([
			[
				'has no SKILL.md',
				zipFile({ 'docs/readme.md': 'Nothing here.' }),
				'agents.builder.skills.import.zipMissingSkillFile',
			],
			[
				'is not a ZIP',
				new File(['not a zip'], 'plugin.zip'),
				'agents.builder.skills.import.invalidZip',
			],
		])('refuses an archive that %s', async (_, zip, i18nKey) => {
			const error = await importError(zip);

			expect(error.i18nKey).toBe(i18nKey);
			expect(error.skillPath).toBeUndefined();
		});
	});
});
