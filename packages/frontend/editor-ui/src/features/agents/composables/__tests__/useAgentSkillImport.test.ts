import { strToU8, zipSync } from 'fflate';

import {
	AgentSkillImportError,
	useAgentSkillImport,
} from '@/features/agents/composables/useAgentSkillImport';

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

			expect(skills).toEqual([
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
			expect(skills).toMatchObject([
				{ name: 'a', references: [{ path: 'references/SKILL.md', content: 'Example' }] },
			]);
		});

		it('ignores oversized references outside skill folders', async () => {
			const skills = await useAgentSkillImport().importSkillZip(
				zipFile({
					'docs/references/large.md': 'x'.repeat(4 * 1024 * 1024 + 1),
					'a/SKILL.md': skillMarkdown('a'),
				}),
			);
			expect(skills).toMatchObject([{ name: 'a' }]);
		});
		it('identifies the skill with malformed YAML', async () => {
			await expect(
				useAgentSkillImport().importSkillZip(
					zipFile({ 'a/SKILL.md': skillMarkdown('a'), 'b/SKILL.md': skillMarkdown('[') }),
				),
			).rejects.toMatchObject({
				i18nKey: 'agents.builder.skills.import.invalidFrontmatter',
				skillPath: 'b/SKILL.md',
			});
		});
		it('names the SKILL.md of the skill that cannot be imported', async () => {
			const error = await importError(
				zipFile({
					'skills/ok/SKILL.md': skillMarkdown('ok'),
					'skills/broken/SKILL.md': skillMarkdown('broken'),
					'skills/broken/scripts/run.sh': 'echo hi',
				}),
			);

			expect(error.i18nKey).toBe('agents.builder.skills.import.scriptsUnsupported');
			expect(error.skillPath).toBe('skills/broken/SKILL.md');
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
