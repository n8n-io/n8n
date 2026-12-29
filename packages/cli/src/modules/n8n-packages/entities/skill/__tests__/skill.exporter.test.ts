import type { User } from '@n8n/db';
import { onTestFinished } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { SkillAccessService, SkillService } from '@n8n/backend-module-skills';

import { CapturingWriter } from '../../../io/__tests__/utils/capturing-writer';
import { SkillExporter } from '../skill.exporter';

const versionId = '01900000-0000-4000-8000-000000000001';
const currentVersionId = '01900000-0000-4000-8000-000000000002';
const saved = {
	id: 'guide',
	target: { projectId: 'project' },
	versionId,
	snapshotId: versionId,
	contentHash: 'hash',
	skill: { name: 'Guide', description: 'Guide', instructions: 'Saved instructions.' },
	frontmatter: null,
	availableToAssistant: false,
	availableToMCP: false,
};

it.each(['missing', 'another Skill', 'another project', 'unreadable'] as const)(
	'refuses a pinned version that is %s without exporting the latest version',
	async (state) => {
		const skills = mock<SkillService>();
		const access = mock<SkillAccessService>();
		access.accessCheck.mockResolvedValue(() => state !== 'unreadable');
		skills.findForExport.mockResolvedValue({
			latest: new Map([['guide', { ...saved, versionId: currentVersionId }]]),
			pinned: new Map(
				state === 'missing'
					? []
					: [
							[
								versionId,
								{
									...saved,
									id: state === 'another Skill' ? 'other' : 'guide',
									target: { projectId: state === 'another project' ? 'other-project' : 'project' },
								},
							],
						],
			),
		});
		const writer = new CapturingWriter();
		await expect(
			new SkillExporter(skills, access).export({
				user: mock<User>(),
				writer,
				agents: [{ projectId: 'project', skills: [{ id: 'guide', versionId }] }],
			}),
		).rejects.toThrow(state === 'another project' ? 'another project' : 'could not be read');
		expect(writer.files).toEqual([]);
	},
);

it('explains how to fix a Skill name with outer spaces before export', async () => {
	const skills = mock<SkillService>();
	const access = mock<SkillAccessService>();
	access.accessCheck.mockResolvedValue(() => true);
	const invalid = { ...saved, skill: { ...saved.skill, name: ' Guide ' } };
	skills.findForExport.mockResolvedValue({
		latest: new Map([['guide', invalid]]),
		pinned: new Map(),
	});
	const writer = new CapturingWriter();
	await expect(
		new SkillExporter(skills, access).export({
			user: mock<User>(),
			writer,
			agents: [],
			skillIds: ['guide'],
		}),
	).rejects.toThrow('Skill "guide" has a name with leading or trailing whitespace.');
	expect(writer.files).toEqual([]);
});

it('keeps the pinned snapshot when the current Skill is also selected', async () => {
	const skills = mock<SkillService>();
	const access = mock<SkillAccessService>();
	access.accessCheck.mockResolvedValue(() => true);
	const current = {
		...saved,
		versionId: currentVersionId,
		snapshotId: currentVersionId,
		skill: { ...saved.skill, instructions: 'Current instructions.' },
	};
	skills.findForExport.mockResolvedValue({
		latest: new Map([['guide', current]]),
		pinned: new Map([[versionId, saved]]),
	});
	const writer = new CapturingWriter();
	await new SkillExporter(skills, access).export({
		user: mock<User>(),
		writer,
		agents: [{ projectId: 'project', skills: [{ id: 'guide', versionId }] }],
		skillIds: ['guide'],
	});
	expect(writer.files[0].path).toBe('skills/guide-guide/skill.json');
	expect(JSON.parse(writer.files[1].content)).toMatchObject({ currentVersionId });
	expect(JSON.parse(writer.files[0].content)).toMatchObject({
		snapshots: expect.arrayContaining([
			{ versionId, skill: saved.skill, frontmatter: null },
			{ versionId: currentVersionId, skill: current.skill, frontmatter: null },
		]),
	});
});

async function exportPinnedDependency(
	writer: CapturingWriter,
	pinNames: string[],
	projectTargetsById?: Map<string, string>,
) {
	const skills = mock<SkillService>();
	const access = mock<SkillAccessService>();
	access.accessCheck.mockResolvedValue(() => true);
	const pins = pinNames.map((name, index) => {
		const id = `01900000-0000-4000-8000-00000000001${index}`;
		return {
			...saved,
			id: 'global',
			versionId: id,
			snapshotId: id,
			target: { projectId: null },
			skill: { ...saved.skill, name },
		};
	});
	skills.findForExport.mockResolvedValue({
		latest: new Map([['guide', saved]]),
		pinned: new Map(pins.map((pin) => [pin.versionId, pin])),
	});
	return await new SkillExporter(skills, access).export({
		user: mock<User>(),
		writer,
		skillIds: ['guide'],
		agents: pins.map(({ id, versionId }) => ({
			projectId: 'project',
			skills: [{ id, versionId }],
		})),
		projectTargetsById,
	});
}

it('rejects a loose export when the last pinned name conflicts with another Skill', async () => {
	const writer = new CapturingWriter();
	await expect(exportPinnedDependency(writer, ['Other', 'Guide'])).rejects.toThrow('same name');
	expect(writer.files).toEqual([]);
});

it('allows a loose export when only the first pinned name conflicts with another Skill', async () => {
	const { entries } = await exportPinnedDependency(new CapturingWriter(), ['Guide', 'Other']);
	expect(entries.map(({ name }) => name)).toEqual(['Guide', 'Other']);
});

it('rejects a loose Skill with the same name as a pinned Agent dependency before writing', async () => {
	const writer = new CapturingWriter();
	await expect(exportPinnedDependency(writer, ['GUIDE'])).rejects.toThrow('same name');
	expect(writer.files).toEqual([]);
});

it('keeps same-name project and Global Skills in separate directories in a project package', async () => {
	const { entries } = await exportPinnedDependency(
		new CapturingWriter(),
		['GUIDE'],
		new Map([['project', 'projects/ops']]),
	);
	expect(entries.map(({ target }) => target)).toEqual([
		'projects/ops/skills/guide-guide',
		'skills/guide-global',
	]);
});

it('refuses an explicitly selected Skill outside the exported projects', async () => {
	const skills = mock<SkillService>();
	const access = mock<SkillAccessService>();
	access.accessCheck.mockResolvedValue(() => true);
	skills.findForExport.mockResolvedValue({
		latest: new Map([['guide', saved]]),
		pinned: new Map(),
	});
	const writer = new CapturingWriter();
	await expect(
		new SkillExporter(skills, access).export({
			user: mock<User>(),
			writer,
			agents: [],
			skillIds: ['guide'],
			projectTargetsById: new Map([['other-project', 'projects/other']]),
		}),
	).rejects.toThrow('outside this export');
	expect(writer.files).toEqual([]);
});

it.each([true, false])(
	'writes the availability of a selected Skill only during preview (%s)',
	async (preview) => {
		vi.stubEnv('N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS', String(preview));
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const skills = mock<SkillService>();
		const access = mock<SkillAccessService>();
		access.accessCheck.mockResolvedValue(() => true);
		skills.findForExport.mockResolvedValue({
			latest: new Map([['guide', { ...saved, availableToAssistant: true, availableToMCP: false }]]),
			pinned: new Map(),
		});
		const writer = new CapturingWriter();
		const result = await new SkillExporter(skills, access).export({
			user: mock<User>(),
			writer,
			agents: [],
			skillIds: ['guide'],
		});
		const written = JSON.parse(writer.files[0].content) as Record<string, unknown>;
		expect(written).toEqual({ snapshots: [{ versionId, skill: saved.skill, frontmatter: null }] });
		expect(writer.files[1].path).toBe(`${result.entries[0].target}/skill-metadata.json`);
		expect(JSON.parse(writer.files[1].content)).toEqual({
			id: 'guide',
			currentVersionId: versionId,
			...(preview ? { availableToAssistant: true, availableToMCP: false } : {}),
		});
	},
);

it('exports no entries without Skills', async () => {
	const result = await new SkillExporter(mock<SkillService>(), mock<SkillAccessService>()).export({
		user: mock<User>(),
		writer: new CapturingWriter(),
		agents: [],
	});
	expect(result.entries).toEqual([]);
});
