import type { User } from '@n8n/db';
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
	'writes the availability of a selected Skill only when asked (%s)',
	async (includeAvailability) => {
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
			includeAvailability,
		});
		expect(result.withSnapshots).toBe(includeAvailability);
		const written = JSON.parse(writer.files[0].content) as Record<string, unknown>;
		if (includeAvailability) {
			expect(written).toMatchObject({
				id: 'guide',
				currentVersionId: versionId,
				snapshots: [{ versionId, skill: saved.skill, frontmatter: null }],
				availableToAssistant: true,
				availableToMCP: false,
			});
		} else {
			expect(written).toEqual({
				id: 'guide',
				scope: 'project',
				skill: saved.skill,
				frontmatter: null,
			});
		}
	},
);

it('keeps the plain shape when asked for availability without Skills', async () => {
	const result = await new SkillExporter(mock<SkillService>(), mock<SkillAccessService>()).export({
		user: mock<User>(),
		writer: new CapturingWriter(),
		agents: [],
		includeAvailability: true,
	});
	expect(result.withSnapshots).toBe(false);
});
