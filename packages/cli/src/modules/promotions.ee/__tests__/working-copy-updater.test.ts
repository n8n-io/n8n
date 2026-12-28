import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mockLogger } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';
import { BadRequestError } from '@n8n/errors';

vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	return {
		...actual,
		rename: vi.fn(async (from: string, to: string) => await actual.rename(from, to)),
		rm: vi.fn(async (target, opts) => await actual.rm(target, opts)),
		mkdtemp: vi.fn(async (prefix: string) => await actual.mkdtemp(prefix)),
	};
});

import type { PackageImportConfig } from '@/modules/n8n-packages/n8n-packages.config';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';
import { serializedVersionedSkillSchema } from '@/modules/n8n-packages';

import type { BranchLayout } from '../branch-placement';
import { PromotionsWorkflowsMovedCrossProjectError } from '../promotions-selective-push.error';
import { WorkingCopyUpdater } from '../working-copy-updater';
import type { SelectivePushOptions } from '../working-copy-updater';

const baseMetadata = {
	packageFormatVersion: '1' as const,
	sourceN8nVersion: '1.0.0',
	sourceId: 'inst-1',
};

const makeManifest = (overrides: Partial<PackageManifest> = {}): PackageManifest => ({
	...baseMetadata,
	...overrides,
});

const alpha = { id: 'p1', name: 'Alpha', target: 'projects/alpha' };
const wf = (id: string) => ({
	id,
	name: id.toUpperCase(),
	target: `projects/alpha/workflows/${id}`,
	isArchived: false,
});
const folder = (id: string, name: string, slug: string) => ({
	id,
	name,
	target: `projects/alpha/folders/${slug}`,
});
const inFolder = (id: string, slug: string) => ({
	id,
	name: id.toUpperCase(),
	target: `projects/alpha/folders/${slug}/workflows/${id}`,
	isArchived: false,
});
const cred = (id: string) => ({ id, name: id, target: `projects/alpha/credentials/${id}` });

// The files an export writes. The manifest states what the branch holds; these
// are the directories the push moves and removes.
const projectFile = JSON.stringify({ id: alpha.id, name: alpha.name });
const folderFile = (id: string, name: string) => JSON.stringify({ id, name });
const workflowFile = (id: string, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		id,
		name: id.toUpperCase(),
		nodes: [],
		connections: {},
		versionId: `version-${id}`,
		parentFolderId: null,
		isPublished: false,
		isArchived: false,
		...extra,
	});
// The exporter writes this file next to every `workflow.json`.
const metadataFile = JSON.stringify({ versionId: 'v1', publishedVersionId: null });
const credentialFile = (id: string) => JSON.stringify({ id, name: id });
const dataTableFile = (id: string) => JSON.stringify({ id, name: id });
const tagFile = (id: string) => JSON.stringify({ id, name: id });
const variableFile = (id: string, name: string) => JSON.stringify({ id, name });

const selection = (overrides: Partial<SelectivePushOptions> = {}): SelectivePushOptions => ({
	projectId: 'p1',
	workflowIds: [],
	deletedWorkflowIds: [],
	folderIds: [],
	...overrides,
});

interface Side {
	manifest: PackageManifest;
	files: Record<string, string>;
}

describe('WorkingCopyUpdater', () => {
	let root: string;
	let exportFolder: string;
	let stagingFolder: string;
	const updaterWithEntryLimit = (maxEntryBytes: number) =>
		new WorkingCopyUpdater(mockLogger(), mock<PackageImportConfig>({ maxEntryBytes }));
	const updater = updaterWithEntryLimit(5 * 1024 * 1024);

	const writeTree = async (base: string, files: Record<string, string>) => {
		for (const [filePath, content] of Object.entries(files)) {
			const fullPath = path.join(base, filePath);
			await mkdir(path.dirname(fullPath), { recursive: true });
			await writeFile(fullPath, content);
		}
	};
	const manifestFile = (manifest: PackageManifest) => JSON.stringify(manifest);
	const readExported = async (relative: string) =>
		await readFile(path.join(exportFolder, relative), 'utf-8');
	const expectAbsent = async (relative: string) =>
		await expect(stat(path.join(exportFolder, relative))).rejects.toThrow();

	const overlaySelection = async (staging: PackageManifest, sel: SelectivePushOptions) => {
		const scanned = await updater.assertSelectionFitsBranch(exportFolder, sel);
		return await updater.applySelection(exportFolder, stagingFolder, staging, sel, scanned);
	};

	/** Write the branch and the staging export, then apply the selection. */
	const apply = async (
		branch: Side,
		staging: Side,
		overrides: Partial<SelectivePushOptions> = {},
	) => {
		await writeTree(exportFolder, {
			'manifest.json': manifestFile(branch.manifest),
			...branch.files,
		});
		await writeTree(stagingFolder, {
			'manifest.json': manifestFile(staging.manifest),
			...staging.files,
		});
		return await overlaySelection(staging.manifest, selection(overrides));
	};

	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), 'n8n-working-copy-'));
		exportFolder = path.join(root, 'repository', 'n8n');
		stagingFolder = path.join(root, 'staging');
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	describe('validateSelection', () => {
		it('accepts an empty selection, which promotes only the project', () => {
			expect(() => updater.validateSelection(selection())).not.toThrow();
		});

		it('rejects duplicate credential ids', () => {
			expect(() => updater.validateSelection(selection({ credentialIds: ['c1', 'c1'] }))).toThrow(
				'credentialIds contains duplicates',
			);
		});

		it('rejects duplicate workflowIds', () => {
			expect(() => updater.validateSelection(selection({ workflowIds: ['w1', 'w1'] }))).toThrow(
				'workflowIds contains duplicates',
			);
		});

		it('rejects duplicate deletedWorkflowIds', () => {
			expect(() =>
				updater.validateSelection(selection({ deletedWorkflowIds: ['w1', 'w1'] })),
			).toThrow('deletedWorkflowIds contains duplicates');
		});

		it('rejects a workflow that is both selected and deleted', () => {
			expect(() =>
				updater.validateSelection(selection({ workflowIds: ['w1'], deletedWorkflowIds: ['w1'] })),
			).toThrow('A workflow cannot be both selected and deleted in the same push');
		});
	});

	describe('assertStagingMatchesSelection', () => {
		it('rejects selected workflows the export did not write', () => {
			expect(() =>
				updater.assertStagingMatchesSelection(
					makeManifest({ workflows: [wf('w1')] }),
					selection({ workflowIds: ['w1', 'w2'] }),
				),
			).toThrow('The export does not match the selection (missing w2)');
		});

		it('rejects selected credentials the export did not write', () => {
			expect(() =>
				updater.assertStagingMatchesSelection(
					makeManifest({ workflows: [] }),
					selection({ credentialIds: ['c1'] }),
				),
			).toThrow('The export does not match the selection (missing c1)');
		});

		it('rejects extra workflows the export wrote', () => {
			expect(() =>
				updater.assertStagingMatchesSelection(
					makeManifest({ workflows: [wf('w1'), wf('w2')] }),
					selection({ workflowIds: ['w1'] }),
				),
			).toThrow('The export does not match the selection (extra w2)');
		});

		it('accepts a delete-only selection when the export has no workflows', () => {
			expect(() =>
				updater.assertStagingMatchesSelection(
					makeManifest({ projects: [alpha] }),
					selection({ deletedWorkflowIds: ['w1'] }),
				),
			).not.toThrow();
		});
	});

	describe('selective workflow pushes', () => {
		const target = 'projects/beta/skills/skill_triage';
		const skillPath = `${target}/skill.json`;
		const flatSkill = {
			id: 'skill_triage',
			skill: { name: 'Triage', description: 'Sort requests', instructions: 'Read requests.' },
			frontmatter: null,
		};
		const currentVersionId = '22222222-2222-4222-8222-222222222222';
		const versionedSkill = {
			id: 'skill_triage',
			currentVersionId,
			snapshots: [
				{
					versionId: '11111111-1111-4111-8111-111111111111',
					skill: { ...flatSkill.skill, name: 'Support' },
					frontmatter: null,
				},
				{ versionId: currentVersionId, skill: flatSkill.skill, frontmatter: null },
			],
		};

		it.each([
			['a legacy flat Skill', flatSkill],
			['a versioned Skill with an inline ID', versionedSkill],
		])('writes the selected workflow and preserves %s in another project', async (_, skill) => {
			const skillFile = `${JSON.stringify(skill)}\n`;
			const workflowPath = 'projects/alpha/workflows/w1/workflow.json';
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/beta/project.json': JSON.stringify({ id: 'p2', name: 'Beta' }),
				[skillPath]: skillFile,
			});
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/project.json': projectFile,
				[workflowPath]: workflowFile('w1'),
				'projects/alpha/workflows/w1/workflow-metadata.json': metadataFile,
			});

			const selected = selection({ workflowIds: ['w1'] });
			const branch = await updater.assertSelectionFitsBranch(exportFolder, selected);
			await updater.applySelection(exportFolder, stagingFolder, staging, selected, branch);

			expect(branch.state.skills).toEqual([{ id: 'skill_triage', name: 'Triage', target }]);
			expect(await readExported(workflowPath)).toBe(workflowFile('w1'));
			expect(await readFile(path.join(exportFolder, skillPath))).toEqual(Buffer.from(skillFile));
			await expectAbsent(`${target}/skill-metadata.json`);
		});

		it.each([
			['an incomplete flat Skill', { ...flatSkill, skill: { name: 'Triage' } }],
			[
				'a missing current snapshot',
				{ ...versionedSkill, snapshots: [versionedSkill.snapshots[0]] },
			],
		])('rejects %s in another project', async (_, skill) => {
			await writeTree(exportFolder, { [skillPath]: JSON.stringify(skill) });

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				`Invalid Skill file at "${skillPath}"`,
			);
		});

		it('requires metadata when the snapshots have no inline ID', async () => {
			await writeTree(exportFolder, {
				[skillPath]: JSON.stringify({ snapshots: versionedSkill.snapshots }),
			});

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				`Missing file at ${target}/skill-metadata.json`,
			);
		});

		it('does not use an inline ID when the metadata file is invalid', async () => {
			await writeTree(exportFolder, {
				[skillPath]: JSON.stringify(versionedSkill),
				[`${target}/skill-metadata.json`]: '{}',
			});

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				`${target}/skill-metadata.json failed schema validation`,
			);
		});

		it('refuses a workflow deletion that would remove an older Skill', async () => {
			const workflow = 'projects/alpha/workflows/w1';
			const file = `${workflow}/skills/skill_triage/skill.json`;
			const skill = JSON.stringify({ ...flatSkill, scope: 'project' });
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				[`${workflow}/workflow.json`]: workflowFile('w1'),
				[file]: skill,
			});

			const staging = makeManifest({ projects: [alpha] });
			await writeTree(stagingFolder, { 'manifest.json': manifestFile(staging) });

			await expect(
				overlaySelection(staging, selection({ deletedWorkflowIds: ['w1'] })),
			).rejects.toThrow('would delete content the selection keeps');
			expect(await readExported(file)).toBe(skill);
		});
	});

	describe('readBranchLayout', () => {
		it('uses the first snapshot name for a Skill with only pinned versions', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/skills/skill_triage/skill-metadata.json': JSON.stringify({
					id: 'skill_triage',
				}),
				'projects/alpha/skills/skill_triage/skill.json': JSON.stringify({
					snapshots: [
						{
							versionId: '11111111-1111-4111-8111-111111111111',
							skill: {
								name: 'Triage',
								description: 'Sort requests',
								instructions: 'Read requests.',
							},
							frontmatter: null,
						},
						{
							versionId: '22222222-2222-4222-8222-222222222222',
							skill: { name: 'Support', description: 'Help customers', instructions: 'Reply.' },
							frontmatter: null,
						},
					],
				}),
			});

			const branch = await updater.readBranchLayout(exportFolder);

			expect(branch.skills).toEqual([
				{ id: 'skill_triage', name: 'Triage', target: 'projects/alpha/skills/skill_triage' },
			]);
		});

		it('takes projects, folders and workflows from their json files', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/folders/sales/folder.json': folderFile('f1', 'Sales'),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/credentials/c1/credential.json': credentialFile('c1'),
			});

			const branch = await updater.readBranchLayout(exportFolder);

			expect(branch.projects).toEqual([alpha]);
			expect(branch.folders).toEqual([folder('f1', 'Sales', 'sales')]);
			expect(branch.workflows).toEqual([wf('w1')]);
			expect(branch).not.toHaveProperty('credentials');
		});

		it('keeps the archive flag from a workflow file', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { isArchived: true }),
			});

			const branch = await updater.readBranchLayout(exportFolder);

			expect(branch.workflows).toEqual([{ ...wf('w1'), isArchived: true }]);
		});

		it('returns an empty state when the export has no entity files', async () => {
			await mkdir(exportFolder, { recursive: true });

			expect(await updater.readBranchLayout(exportFolder)).toEqual({});
		});

		it('returns an empty state when the export folder does not exist', async () => {
			expect(await updater.readBranchLayout(exportFolder)).toEqual({});
		});

		it('rejects malformed JSON in an entity file and names the file', async () => {
			await writeTree(exportFolder, { 'projects/alpha/project.json': '{not-json' });

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				'"projects/alpha/project.json" on the branch is not valid JSON',
			);
		});

		it('rejects an entity file that is missing an id or a name', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': JSON.stringify({ id: 'p1' }),
			});

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				'missing an id or a name',
			);
		});

		it('rejects two workflows that share an id', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/beta/workflows/w1/workflow.json': workflowFile('w1'),
			});

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				/two workflows with id "w1"/,
			);
		});

		it('rejects two credentials that share an id as a bad request', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/credentials/a-c1/credential.json': credentialFile('c1'),
				'projects/alpha/credentials/b-c1/credential.json': credentialFile('c1'),
			});

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				/two credentials with id "c1"/,
			);
		});
	});

	describe('assertDeletionsOnBranch', () => {
		it('rejects deletes of workflows that are not on the branch', () => {
			const branch: BranchLayout = { workflows: [wf('w1')], projects: [alpha] };

			expect(() =>
				updater.assertDeletionsOnBranch(branch, selection({ deletedWorkflowIds: ['w-unknown'] })),
			).toThrow('Deleted workflows not found on the branch: w-unknown');
		});

		it('rejects deletes of workflows that belong to another project', () => {
			const other = {
				id: 'w-other',
				name: 'WOther',
				target: 'projects/beta/workflows/w-other',
				isArchived: false,
			};
			const branch: BranchLayout = {
				workflows: [wf('w1'), other],
				projects: [alpha, { id: 'p2', name: 'Beta', target: 'projects/beta' }],
			};

			expect(() =>
				updater.assertDeletionsOnBranch(branch, selection({ deletedWorkflowIds: ['w-other'] })),
			).toThrow('Deleted workflows do not belong to the selected project: w-other');
		});

		it('accepts deletes of workflows under the selected project', () => {
			const branch: BranchLayout = { workflows: [wf('w1')], projects: [alpha] };

			expect(() =>
				updater.assertDeletionsOnBranch(branch, selection({ deletedWorkflowIds: ['w1'] })),
			).not.toThrow();
		});
	});

	describe('assertNoCrossProjectMoves', () => {
		const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
		const inBeta = {
			id: 'w-moved',
			name: 'WMoved',
			target: 'projects/beta/workflows/w-moved',
			isArchived: false,
		};

		it('rejects a selected workflow that the branch holds under another project', () => {
			const branch: BranchLayout = { workflows: [wf('w1'), inBeta], projects: [alpha, beta] };

			expect(() =>
				updater.assertNoCrossProjectMoves(branch, selection({ workflowIds: ['w-moved'] })),
			).toThrow(PromotionsWorkflowsMovedCrossProjectError);
		});

		it('rejects it even when the branch does not hold the selected project yet', () => {
			const branch: BranchLayout = { workflows: [inBeta], projects: [beta] };

			expect(() =>
				updater.assertNoCrossProjectMoves(branch, selection({ workflowIds: ['w-moved'] })),
			).toThrow(PromotionsWorkflowsMovedCrossProjectError);
		});

		it('accepts a selected workflow that the branch holds under the selected project', () => {
			const branch: BranchLayout = { workflows: [wf('w1')], projects: [alpha] };

			expect(() =>
				updater.assertNoCrossProjectMoves(branch, selection({ workflowIds: ['w1'] })),
			).not.toThrow();
		});

		it('accepts a selected workflow that the branch does not hold yet', () => {
			const branch: BranchLayout = { workflows: [wf('w1')], projects: [alpha] };

			expect(() =>
				updater.assertNoCrossProjectMoves(branch, selection({ workflowIds: ['w-new'] })),
			).not.toThrow();
		});

		it('accepts a selection that moves nothing, so a delete-only push is unaffected', () => {
			const branch: BranchLayout = { workflows: [wf('w1'), inBeta], projects: [alpha, beta] };

			expect(() =>
				updater.assertNoCrossProjectMoves(branch, selection({ deletedWorkflowIds: ['w1'] })),
			).not.toThrow();
		});
	});

	describe('applySelection', () => {
		it('keeps selected and unselected archived workflows on the branch', async () => {
			const selected = { ...wf('w1'), isArchived: true };
			const unselected = { ...wf('w2'), isArchived: true };
			await apply(
				{
					manifest: makeManifest({ projects: [alpha], workflows: [wf('w1'), unselected] }),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
						'projects/alpha/workflows/w2/workflow.json': workflowFile('w2', { isArchived: true }),
					},
				},
				{
					manifest: makeManifest({ projects: [alpha], workflows: [selected] }),
					files: {
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { isArchived: true }),
					},
				},
				{ workflowIds: ['w1'] },
			);

			// The selected workflow is rewritten as archived; the unselected archived
			// workflow stays on the branch with its archive flag intact.
			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1', { isArchived: true }),
			);
			expect(await readExported('projects/alpha/workflows/w2/workflow.json')).toBe(
				workflowFile('w2', { isArchived: true }),
			);
		});

		it('rejects a cross-project delete before it writes', async () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
			const other = {
				id: 'w-other',
				name: 'WOther',
				target: 'projects/beta/workflows/w-other',
				isArchived: false,
			};
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(
					makeManifest({
						projects: [alpha, beta],
						workflows: [wf('w1'), other],
					}),
				),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/beta/project.json': JSON.stringify({ id: beta.id, name: beta.name }),
				'projects/beta/workflows/w-other/workflow.json': workflowFile('w-other'),
				'projects/beta/workflows/w-other/workflow-metadata.json': metadataFile,
			});
			const staging = makeManifest({ projects: [alpha] });
			await writeTree(stagingFolder, { 'manifest.json': manifestFile(staging) });

			await expect(
				overlaySelection(staging, selection({ deletedWorkflowIds: ['w-other'] })),
			).rejects.toThrow('Deleted workflows do not belong to the selected project: w-other');

			expect(await readExported('projects/beta/workflows/w-other/workflow.json')).toBe(
				workflowFile('w-other'),
			);
		});

		it('rejects a delete when two workflows share an id', async () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/beta/project.json': JSON.stringify({ id: beta.id, name: beta.name }),
				'projects/beta/workflows/w1/workflow.json': workflowFile('w1'),
			});
			const staging = makeManifest({ projects: [alpha] });
			await writeTree(stagingFolder, { 'manifest.json': manifestFile(staging) });

			await expect(
				overlaySelection(staging, selection({ deletedWorkflowIds: ['w1'] })),
			).rejects.toThrow(/two workflows with id "w1"/);

			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
			expect(await readExported('projects/beta/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
		});

		it('rejects a cross-project move before it writes', async () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
			const inBeta = {
				id: 'w-moved',
				name: 'WMoved',
				target: 'projects/beta/workflows/w-moved',
				isArchived: false,
			};
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(
					makeManifest({ projects: [alpha, beta], workflows: [inBeta] }),
				),
				'projects/alpha/project.json': projectFile,
				'projects/beta/project.json': JSON.stringify({ id: beta.id, name: beta.name }),
				'projects/beta/workflows/w-moved/workflow.json': workflowFile('w-moved'),
				'projects/beta/workflows/w-moved/workflow-metadata.json': metadataFile,
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w-moved')],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w-moved/workflow.json': workflowFile('w-moved', { v: 2 }),
			});

			await expect(
				overlaySelection(staging, selection({ workflowIds: ['w-moved'] })),
			).rejects.toThrow(PromotionsWorkflowsMovedCrossProjectError);

			expect(await readExported('projects/beta/workflows/w-moved/workflow.json')).toBe(
				workflowFile('w-moved'),
			);
		});

		describe('the metadata file of a workflow in another project', () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
			const betaWorkflow = 'projects/beta/workflows/w-beta';
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });

			const writeBranch = async (files: Record<string, string>) => {
				await writeTree(exportFolder, {
					'manifest.json': manifestFile(
						makeManifest({
							projects: [alpha, beta],
							workflows: [
								wf('w1'),
								{ id: 'w-beta', name: 'WBeta', target: betaWorkflow, isArchived: false },
							],
						}),
					),
					'projects/alpha/project.json': projectFile,
					'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
					'projects/beta/project.json': JSON.stringify({ id: beta.id, name: beta.name }),
					[`${betaWorkflow}/workflow.json`]: workflowFile('w-beta'),
					...files,
				});
				await writeTree(stagingFolder, {
					'manifest.json': manifestFile(staging),
					'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
				});
			};

			it.each([
				[
					'is missing',
					undefined,
					`metadata file is missing at ${betaWorkflow}/workflow-metadata.json`,
				],
				[
					'is not valid JSON',
					'not json',
					`metadata file at ${betaWorkflow}/workflow-metadata.json is not valid JSON`,
				],
				[
					'fails the schema',
					JSON.stringify({ versionId: 1 }),
					`metadata file at ${betaWorkflow}/workflow-metadata.json failed schema validation`,
				],
			])('refuses the push when the file %s', async (_case, content, message) => {
				await writeBranch(
					content === undefined ? {} : { [`${betaWorkflow}/workflow-metadata.json`]: content },
				);

				const error: unknown = await overlaySelection(
					staging,
					selection({ workflowIds: ['w1'] }),
				).catch((caught: unknown) => caught);

				expect(error).toBeInstanceOf(BadRequestError);
				expect(error).toMatchObject({ message: expect.stringContaining(message) });
				expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
					workflowFile('w1'),
				);
			});

			describe('above the per-file import limit', () => {
				const metadataPath = `${betaWorkflow}/workflow-metadata.json`;
				// Not valid JSON, so a read before the size check would fail with another message.
				const oversized = 'x'.repeat(65);

				it('refuses the push before it reads the file, and names the file', async () => {
					await writeBranch({ [metadataPath]: oversized });

					const push = updaterWithEntryLimit(64).assertSelectionFitsBranch(
						exportFolder,
						selection({ workflowIds: ['w1'] }),
					);

					await expect(push).rejects.toThrow(BadRequestError);
					await expect(push).rejects.toThrow(
						`Package entry "${metadataPath}" exceeds the maximum allowed uncompressed size per entry`,
					);
				});

				it('accepts a file at the limit', async () => {
					await writeBranch({ [metadataPath]: metadataFile });

					await expect(
						updaterWithEntryLimit(Buffer.byteLength(metadataFile)).assertSelectionFitsBranch(
							exportFolder,
							selection({ workflowIds: ['w1'] }),
						),
					).resolves.toBeDefined();
				});
			});

			it('leaves the files of the pushed project to the check after the write', async () => {
				await writeBranch({
					[`${betaWorkflow}/workflow-metadata.json`]: metadataFile,
					'projects/alpha/workflows/w1/workflow-metadata.json': 'not json',
				});

				await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

				expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
					workflowFile('w1', { v: 2 }),
				);
			});
		});

		it('keeps Agent folders, skills, and metadata when the project is renamed', async () => {
			const agentFile = JSON.stringify({ id: 'a1', name: 'Agent' });
			const metadata = JSON.stringify({ versionId: 'v1', publishedVersionId: 'v1' });
			const agentFolder = JSON.stringify({ id: 'f1', name: 'Sales', resourceType: 'agent' });
			const currentVersionId = '11111111-1111-4111-8111-111111111111';
			const skill = serializedVersionedSkillSchema.parse({
				id: 'skill_triage',
				currentVersionId,
				snapshots: [
					{
						versionId: currentVersionId,
						skill: {
							name: 'Triage',
							description: 'Triage support requests',
							instructions: 'Read requests.',
						},
						frontmatter: null,
					},
				],
			});
			const skillFile = JSON.stringify({ snapshots: skill.snapshots });
			const skillMetadata = JSON.stringify({ id: skill.id, currentVersionId });
			const renamed = { ...alpha, name: 'Renamed', target: 'projects/renamed' };
			await apply(
				{
					manifest: makeManifest({
						projects: [alpha],
						folders: [folder('f1', 'Sales', 'sales')],
						agents: [{ id: 'a1', name: 'Agent', target: 'projects/alpha/folders/sales/agents/a1' }],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/folders/sales/folder.json': agentFolder,
						'projects/alpha/folders/sales/agents/a1/agent.json': agentFile,
						'projects/alpha/folders/sales/agents/a1/agent-metadata.json': metadata,
						'projects/alpha/skills/skill_triage/skill.json': skillFile,
						'projects/alpha/skills/skill_triage/skill-metadata.json': skillMetadata,
					},
				},
				{
					manifest: makeManifest({
						projects: [renamed],
					}),
					files: {
						'projects/renamed/project.json': JSON.stringify({ id: alpha.id, name: renamed.name }),
					},
				},
			);

			// The rename moves the whole project directory, so the agent folder, the
			// agent and its metadata, and the project skill all sit under the new path.
			expect(await readExported('projects/renamed/folders/sales/folder.json')).toBe(agentFolder);
			expect(await readExported('projects/renamed/folders/sales/agents/a1/agent.json')).toBe(
				agentFile,
			);
			expect(
				await readExported('projects/renamed/folders/sales/agents/a1/agent-metadata.json'),
			).toBe(metadata);
			expect(await readExported('projects/renamed/skills/skill_triage/skill.json')).toBe(skillFile);
			expect(await readExported('projects/renamed/skills/skill_triage/skill-metadata.json')).toBe(
				skillMetadata,
			);
			// The old project directory is gone; the rename moved it.
			await expectAbsent('projects/alpha');
		});

		it('renames the folder on the branch and rides unselected workflows along', async () => {
			await apply(
				{
					manifest: makeManifest({
						projects: [alpha],
						folders: [folder('f1', 'Sales', 'sales')],
						workflows: [inFolder('w1', 'sales'), inFolder('w2', 'sales'), inFolder('w3', 'sales')],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/folders/sales/folder.json': folderFile('f1', 'Sales'),
						'projects/alpha/folders/sales/workflows/w1/workflow.json': workflowFile('w1', { v: 1 }),
						'projects/alpha/folders/sales/workflows/w2/workflow.json': workflowFile('w2'),
						'projects/alpha/folders/sales/workflows/w3/workflow.json': workflowFile('w3'),
					},
				},
				{
					manifest: makeManifest({
						projects: [alpha],
						folders: [folder('f1', 'Revenue', 'revenue')],
						workflows: [inFolder('w1', 'revenue')],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/folders/revenue/folder.json': folderFile('f1', 'Revenue'),
						'projects/alpha/folders/revenue/workflows/w1/workflow.json': workflowFile('w1', {
							v: 2,
						}),
					},
				},
				{ workflowIds: ['w1'], deletedWorkflowIds: ['w3'] },
			);

			// The old folder directory is gone; the rename rode along the selection.
			await expectAbsent('projects/alpha/folders/sales');
			await expectAbsent('projects/alpha/folders/revenue/workflows/w3');
			expect(await readExported('projects/alpha/folders/revenue/folder.json')).toBe(
				folderFile('f1', 'Revenue'),
			);
			expect(await readExported('projects/alpha/folders/revenue/workflows/w1/workflow.json')).toBe(
				workflowFile('w1', { v: 2 }),
			);
			// w2 was not selected, but it moves to the new folder path unchanged.
			expect(await readExported('projects/alpha/folders/revenue/workflows/w2/workflow.json')).toBe(
				workflowFile('w2'),
			);
			const branch = await updater.readBranchLayout(exportFolder);
			expect(branch.folders).toEqual([folder('f1', 'Revenue', 'revenue')]);
			expect(branch.workflows).toEqual(
				expect.arrayContaining([inFolder('w2', 'revenue'), inFolder('w1', 'revenue')]),
			);
		});

		it('swaps two folder directories when their names swap', async () => {
			// f1 is now named B (slug b) and f2 is named A (slug a); w1 and w3 are selected.
			await apply(
				{
					manifest: makeManifest({
						projects: [alpha],
						folders: [folder('f1', 'A', 'a'), folder('f2', 'B', 'b')],
						workflows: [
							inFolder('w1', 'a'),
							inFolder('w2', 'a'),
							inFolder('w3', 'b'),
							inFolder('w4', 'b'),
						],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/folders/a/folder.json': folderFile('f1', 'A'),
						'projects/alpha/folders/b/folder.json': folderFile('f2', 'B'),
						'projects/alpha/folders/a/workflows/w1/workflow.json': workflowFile('w1'),
						'projects/alpha/folders/a/workflows/w2/workflow.json': workflowFile('w2'),
						'projects/alpha/folders/b/workflows/w3/workflow.json': workflowFile('w3'),
						'projects/alpha/folders/b/workflows/w4/workflow.json': workflowFile('w4'),
					},
				},
				{
					manifest: makeManifest({
						projects: [alpha],
						folders: [folder('f1', 'B', 'b'), folder('f2', 'A', 'a')],
						workflows: [inFolder('w1', 'b'), inFolder('w3', 'a')],
					}),
					files: {
						'projects/alpha/folders/b/folder.json': folderFile('f1', 'B'),
						'projects/alpha/folders/a/folder.json': folderFile('f2', 'A'),
						'projects/alpha/folders/b/workflows/w1/workflow.json': workflowFile('w1', {
							moved: true,
						}),
						'projects/alpha/folders/a/workflows/w3/workflow.json': workflowFile('w3', {
							moved: true,
						}),
					},
				},
				{ workflowIds: ['w1', 'w3'] },
			);

			// The folders swap: f1 (now B) takes slug b and f2 (now A) takes slug a.
			// Each folder's unselected workflow rides along to the new path.
			const tree: Record<string, string> = {
				'projects/alpha/folders/b/folder.json': folderFile('f1', 'B'),
				'projects/alpha/folders/a/folder.json': folderFile('f2', 'A'),
				'projects/alpha/folders/b/workflows/w1/workflow.json': workflowFile('w1', { moved: true }),
				'projects/alpha/folders/b/workflows/w2/workflow.json': workflowFile('w2'),
				'projects/alpha/folders/a/workflows/w3/workflow.json': workflowFile('w3', { moved: true }),
				'projects/alpha/folders/a/workflows/w4/workflow.json': workflowFile('w4'),
			};
			for (const [file, content] of Object.entries(tree)) {
				expect(await readExported(file), file).toBe(content);
			}
			// The swap leaves exactly these four workflows and no stale copies at the
			// pre-swap paths.
			await expectAbsent('projects/alpha/folders/a/workflows/w1');
			await expectAbsent('projects/alpha/folders/b/workflows/w3');
		});

		it('refuses a rename when a manually changed branch path occupies its target', async () => {
			await expect(
				apply(
					{
						manifest: makeManifest({
							projects: [alpha],
							folders: [folder('f1', 'A', 'a-f1'), folder('f2', 'B', 'b-f1')],
							workflows: [inFolder('w1', 'a-f1'), inFolder('w2', 'b-f1')],
						}),
						files: {
							'projects/alpha/project.json': projectFile,
							'projects/alpha/folders/a-f1/folder.json': folderFile('f1', 'A'),
							// f2 was manually moved to the path that a renamed f1 will use.
							'projects/alpha/folders/b-f1/folder.json': folderFile('f2', 'B'),
							'projects/alpha/folders/a-f1/workflows/w1/workflow.json': workflowFile('w1'),
							'projects/alpha/folders/b-f1/workflows/w2/workflow.json': workflowFile('w2'),
						},
					},
					{
						manifest: makeManifest({
							projects: [alpha],
							folders: [folder('f1', 'B', 'b-f1')],
							workflows: [inFolder('w1', 'b-f1')],
						}),
						files: {
							'projects/alpha/folders/b-f1/folder.json': folderFile('f1', 'B'),
							'projects/alpha/folders/b-f1/workflows/w1/workflow.json': workflowFile('w1'),
						},
					},
					{ workflowIds: ['w1'] },
				),
			).rejects.toThrow(
				'The branch path "projects/alpha/folders/b-f1" is already in use. Remove it and retry.',
			);

			expect(await readExported('projects/alpha/folders/a-f1/folder.json')).toBe(
				folderFile('f1', 'A'),
			);
			expect(await readExported('projects/alpha/folders/b-f1/folder.json')).toBe(
				folderFile('f2', 'B'),
			);
			expect(await readExported('projects/alpha/folders/a-f1/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
			expect(await readExported('projects/alpha/folders/b-f1/workflows/w2/workflow.json')).toBe(
				workflowFile('w2'),
			);
		});

		it('keeps an unselected variable on the branch after a project rename moves its file', async () => {
			const renamed = { id: alpha.id, name: 'Renamed', target: 'projects/renamed' };
			await apply(
				{
					manifest: makeManifest({
						projects: [alpha],
						workflows: [wf('w1'), wf('w2')],
						variables: [{ id: 'v1', name: 'V1', target: 'projects/alpha/variables/v1' }],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
						'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
						'projects/alpha/variables/v1/variable.json': variableFile('v1', 'V1'),
					},
				},
				{
					manifest: makeManifest({
						projects: [renamed],
						workflows: [
							{ id: 'w1', name: 'W1', target: 'projects/renamed/workflows/w1', isArchived: false },
						],
					}),
					files: {
						'projects/renamed/project.json': JSON.stringify({ id: alpha.id, name: 'Renamed' }),
						'projects/renamed/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
					},
				},
				{ workflowIds: ['w1'] },
			);

			// The rename moves the unselected variable to the new project path, with its
			// content unchanged, and leaves nothing at the old path.
			expect(await readExported('projects/renamed/variables/v1/variable.json')).toBe(
				variableFile('v1', 'V1'),
			);
			await expectAbsent('projects/alpha/variables/v1');
		});

		it('refuses to pull a folder out of another project when only a new workflow is selected', async () => {
			// f1 moved from beta to alpha on the instance and gained w-new. w-new is
			// not on the branch, so the selected-workflow check cannot see the move.
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };
			await expect(
				apply(
					{
						manifest: makeManifest({
							projects: [alpha, beta],
							folders: [{ id: 'f1', name: 'F1', target: 'projects/beta/folders/f1' }],
							workflows: [
								{
									id: 'w-beta',
									name: 'WBeta',
									target: 'projects/beta/folders/f1/workflows/w-beta',
									isArchived: false,
								},
							],
						}),
						files: {
							'projects/alpha/project.json': projectFile,
							'projects/beta/project.json': JSON.stringify({ id: beta.id, name: beta.name }),
							'projects/beta/folders/f1/folder.json': folderFile('f1', 'F1'),
							'projects/beta/folders/f1/workflows/w-beta/workflow.json': workflowFile('w-beta'),
							'projects/beta/folders/f1/workflows/w-beta/workflow-metadata.json': metadataFile,
						},
					},
					{
						manifest: makeManifest({
							projects: [alpha],
							folders: [folder('f1', 'F1', 'f1')],
							workflows: [inFolder('w-new', 'f1')],
						}),
						files: {
							'projects/alpha/folders/f1/folder.json': folderFile('f1', 'F1'),
							'projects/alpha/folders/f1/workflows/w-new/workflow.json': workflowFile('w-new'),
						},
					},
					{ workflowIds: ['w-new'] },
				),
			).rejects.toThrow('belongs to another project on the branch');

			expect(await readExported('projects/beta/folders/f1/workflows/w-beta/workflow.json')).toBe(
				workflowFile('w-beta'),
			);
		});

		it('refuses to move a project whose entity file sits at the export root', async () => {
			// A malformed branch scans the root project.json as target `.`.
			await expect(
				apply(
					{
						manifest: makeManifest({
							projects: [{ ...alpha, target: '.' }],
							workflows: [{ id: 'w1', name: 'W1', target: 'workflows/w1', isArchived: false }],
						}),
						files: {
							'project.json': projectFile,
							'workflows/w1/workflow.json': workflowFile('w1'),
							'workflows/w1/workflow-metadata.json': metadataFile,
						},
					},
					{
						manifest: makeManifest({ projects: [alpha], workflows: [wf('w2')] }),
						files: {
							'projects/alpha/project.json': projectFile,
							'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
						},
					},
					{ workflowIds: ['w2'] },
				),
			).rejects.toThrow('Container target "." is not a managed leaf directory');

			expect(await readExported('project.json')).toBe(projectFile);
			expect(await readExported('workflows/w1/workflow.json')).toBe(workflowFile('w1'));
			await expectAbsent('projects/alpha');
		});

		it('leaves an unused credential stub the selection dropped', async () => {
			await apply(
				{
					manifest: makeManifest({
						projects: [alpha],
						workflows: [wf('w1'), wf('w2')],
						credentials: [cred('c1'), cred('c-old')],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
						'projects/alpha/workflows/w2/workflow.json': workflowFile('w2'),
						'projects/alpha/credentials/c1/credential.json': credentialFile('c1'),
						'projects/alpha/credentials/c-old/credential.json': credentialFile('c-old'),
					},
				},
				{
					manifest: makeManifest({
						projects: [alpha],
						workflows: [wf('w1')],
						credentials: [cred('c1')],
					}),
					files: {
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
						'projects/alpha/credentials/c1/credential.json': credentialFile('c1'),
					},
				},
				{ workflowIds: ['w1'] },
			);

			expect(await readExported('projects/alpha/credentials/c-old/credential.json')).toBe(
				credentialFile('c-old'),
			);
			expect(await readExported('projects/alpha/credentials/c1/credential.json')).toBe(
				credentialFile('c1'),
			);
		});

		it('keeps an unused dependency that belongs to another project', async () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };

			await apply(
				{
					manifest: makeManifest({
						projects: [alpha, beta],
						workflows: [wf('w1')],
						credentials: [
							cred('c-old'),
							{ id: 'c-beta', name: 'c-beta', target: 'projects/beta/credentials/c-beta' },
						],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
						'projects/alpha/credentials/c-old/credential.json': credentialFile('c-old'),
						'projects/beta/credentials/c-beta/credential.json': credentialFile('c-beta'),
					},
				},
				{
					manifest: makeManifest({ projects: [alpha], workflows: [wf('w1')] }),
					files: {
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
					},
				},
				{ workflowIds: ['w1'] },
			);

			expect(await readExported('projects/alpha/credentials/c-old/credential.json')).toBe(
				credentialFile('c-old'),
			);
			expect(await readExported('projects/beta/credentials/c-beta/credential.json')).toBe(
				credentialFile('c-beta'),
			);
		});

		it('leaves the export untouched when a write is rejected', async () => {
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest({ projects: [alpha], workflows: [wf('w1')] })),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			await symlink(
				path.join(root, 'outside'),
				path.join(exportFolder, 'projects/alpha/workflows/w-new'),
			);
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w-new')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w-new/workflow.json': workflowFile('w-new'),
			});

			await expect(
				overlaySelection(staging, selection({ workflowIds: ['w-new'] })),
			).rejects.toThrow(/symbolic link/);

			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
		});

		it('refuses a stale target occupied by an unselected leaf', async () => {
			const shared = 'projects/alpha/workflows/shared';
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				[`${shared}/workflow.json`]: workflowFile('w1'),
				[`${shared}/w2/workflow.json`]: workflowFile('w2'),
			});
			const staging = makeManifest({ projects: [alpha] });
			await writeTree(stagingFolder, { 'manifest.json': manifestFile(staging) });

			await expect(
				overlaySelection(staging, selection({ deletedWorkflowIds: ['w1'] })),
			).rejects.toThrow('would delete content the selection keeps');

			expect(await readExported(`${shared}/workflow.json`)).toBe(workflowFile('w1'));
			expect(await readExported(`${shared}/w2/workflow.json`)).toBe(workflowFile('w2'));
		});

		it('refuses a stale target that holds a kept folder', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				// A workflow.json at a container level makes the scanner treat
				// "projects/alpha/folders" as a workflow target.
				'projects/alpha/folders/workflow.json': workflowFile('wbad'),
				'projects/alpha/folders/sales/folder.json': folderFile('f1', 'Sales'),
			});
			const staging = makeManifest({ projects: [alpha] });
			await writeTree(stagingFolder, { 'manifest.json': manifestFile(staging) });

			await expect(
				overlaySelection(staging, selection({ deletedWorkflowIds: ['wbad'] })),
			).rejects.toThrow('would delete content the selection keeps');

			expect(await readExported('projects/alpha/folders/sales/folder.json')).toBe(
				folderFile('f1', 'Sales'),
			);
		});

		it('applies a first push to a branch with no export directory', async () => {
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
		});

		it('accepts an export whose ancestor directory is a symbolic link', async () => {
			// e.g. a container volume mount or a symlinked home on the path.
			const realHome = path.join(root, 'real-home');
			const linkedHome = path.join(root, 'linked-home');
			const linkedExport = path.join(linkedHome, 'repository', 'n8n');
			await mkdir(path.join(realHome, 'repository'), { recursive: true });
			await symlink(realHome, linkedHome);
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});

			await updater.applySelection(
				linkedExport,
				stagingFolder,
				staging,
				selection({ workflowIds: ['w1'] }),
				await updater.assertSelectionFitsBranch(linkedExport, selection({ workflowIds: ['w1'] })),
			);

			expect(
				await readFile(
					path.join(realHome, 'repository/n8n/projects/alpha/workflows/w1/workflow.json'),
					'utf-8',
				),
			).toBe(workflowFile('w1'));
		});

		it('creates the temp working dir outside the git clone', async () => {
			vi.mocked(mkdtemp).mockClear();
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			const tempCall = vi.mocked(mkdtemp).mock.calls.find(([p]) => String(p).includes('n8n-'));
			expect(tempCall).toBeDefined();
			// temp dir sits above the git clone (root), not inside it (root/repository)
			expect(path.dirname(String(tempCall![0]))).toBe(root);
			expect(await readdir(path.dirname(exportFolder))).toEqual(['n8n']);
		});

		it('removes the old directory of a renamed credential a selected workflow still uses', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/credentials/old-c1/credential.json': credentialFile('c1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
				credentials: [{ id: 'c1', name: 'New', target: 'projects/alpha/credentials/new-c1' }],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/credentials/new-c1/credential.json': credentialFile('c1'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			expect(await readExported('projects/alpha/credentials/new-c1/credential.json')).toBe(
				credentialFile('c1'),
			);
			await expectAbsent('projects/alpha/credentials/old-c1');
		});

		it('removes the old directories of a renamed data table and tag', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/data-tables/old-d1/data-table.json': dataTableFile('d1'),
				'tags/old-t1/tag.json': tagFile('t1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
				dataTables: [{ id: 'd1', name: 'New', target: 'projects/alpha/data-tables/new-d1' }],
				tags: [{ id: 't1', name: 'New', target: 'tags/new-t1' }],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/data-tables/new-d1/data-table.json': dataTableFile('d1'),
				'tags/new-t1/tag.json': tagFile('t1'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			await expectAbsent('projects/alpha/data-tables/old-d1');
			await expectAbsent('tags/old-t1');
			expect(await readExported('projects/alpha/data-tables/new-d1/data-table.json')).toBe(
				dataTableFile('d1'),
			);
			expect(await readExported('tags/new-t1/tag.json')).toBe(tagFile('t1'));
		});

		it('removes only the relocated file when a directory holds another dependency', async () => {
			// A malformed branch can place two dependency files in one directory.
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/shared/credential.json': credentialFile('c1'),
				'projects/alpha/shared/tag.json': tagFile('t1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
				credentials: [{ id: 'c1', name: 'New', target: 'projects/alpha/credentials/new-c1' }],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/credentials/new-c1/credential.json': credentialFile('c1'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			await expectAbsent('projects/alpha/shared/credential.json');
			expect(await readExported('projects/alpha/shared/tag.json')).toBe(tagFile('t1'));
			expect(await readExported('projects/alpha/credentials/new-c1/credential.json')).toBe(
				credentialFile('c1'),
			);
		});

		it('relocates a dependency that moved from global to project scope', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'credentials/old-c1/credential.json': credentialFile('c1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
				credentials: [{ id: 'c1', name: 'C1', target: 'projects/alpha/credentials/new-c1' }],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/credentials/new-c1/credential.json': credentialFile('c1'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			expect(await readExported('projects/alpha/credentials/new-c1/credential.json')).toBe(
				credentialFile('c1'),
			);
			await expectAbsent('credentials/old-c1');
		});

		it('keeps a dependency directory that staging does not re-include', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/credentials/leftover-c9/credential.json': credentialFile('c9'),
			});
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			expect(await readExported('projects/alpha/credentials/leftover-c9/credential.json')).toBe(
				credentialFile('c9'),
			);
		});

		it('keeps a dependency the branch holds under a project the push does not export', async () => {
			const beta = { id: 'p2', name: 'Beta', target: 'projects/beta' };

			await apply(
				{
					manifest: makeManifest({
						projects: [alpha, beta],
						workflows: [wf('w1')],
						credentials: [{ id: 'c1', name: 'c1', target: 'projects/beta/credentials/c1' }],
					}),
					files: {
						'projects/alpha/project.json': projectFile,
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
						'projects/beta/project.json': JSON.stringify({ id: beta.id, name: beta.name }),
						'projects/beta/credentials/c1/credential.json': credentialFile('c1'),
					},
				},
				{
					manifest: makeManifest({
						projects: [alpha],
						workflows: [wf('w1')],
						credentials: [{ id: 'c1', name: 'c1', target: 'credentials/c1' }],
					}),
					files: {
						'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
						'credentials/c1/credential.json': credentialFile('c1'),
					},
				},
				{ workflowIds: ['w1'] },
			);

			expect(await readExported('projects/beta/credentials/c1/credential.json')).toBe(
				credentialFile('c1'),
			);
			await expectAbsent('credentials/c1/credential.json');
		});

		it('leaves a renamed variable directory in place, deferred to a full push', async () => {
			await writeTree(exportFolder, {
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/variables/old-v1/variable.json': variableFile('v1', 'old'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
				variables: [{ id: 'v1', name: 'new', target: 'projects/alpha/variables/new-v1' }],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
				'projects/alpha/variables/new-v1/variable.json': variableFile('v1', 'new'),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			// The overlay keeps the old directory. The check before the commit then refuses the two
			// files with the same variable id, so the Promote stops. A full push removes the old one.
			expect(await readExported('projects/alpha/variables/old-v1/variable.json')).toBe(
				variableFile('v1', 'old'),
			);
			expect(await readExported('projects/alpha/variables/new-v1/variable.json')).toBe(
				variableFile('v1', 'new'),
			);
		});

		it('leaves the export in place when moving it aside fails', async () => {
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest({ projects: [alpha], workflows: [wf('w1')] })),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
			});
			vi.mocked(rename).mockRejectedValueOnce(new Error('EACCES'));

			await expect(overlaySelection(staging, selection({ workflowIds: ['w1'] }))).rejects.toThrow(
				'Failed to apply the selection to the branch',
			);

			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
		});

		it('restores the original export when swapping the work folder in fails', async () => {
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest({ projects: [alpha], workflows: [wf('w1')] })),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
			});
			const { rename: actualRename } =
				await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
			vi.mocked(rename)
				.mockImplementationOnce(async (from, to) => await actualRename(from, to))
				.mockRejectedValueOnce(new Error('EACCES'));

			await expect(overlaySelection(staging, selection({ workflowIds: ['w1'] }))).rejects.toThrow(
				'Failed to apply the selection to the branch',
			);

			expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
				workflowFile('w1'),
			);
		});

		it('removes a newly created export directory when a first push fails before the swap', async () => {
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			vi.mocked(mkdtemp).mockRejectedValueOnce(new Error('ENOSPC'));

			await expect(overlaySelection(staging, selection({ workflowIds: ['w1'] }))).rejects.toThrow(
				'Failed to apply the selection to the branch',
			);

			await expect(stat(exportFolder)).rejects.toThrow();
		});

		it('leaves the new export in place when removing the backup fails', async () => {
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest({ projects: [alpha], workflows: [wf('w1')] })),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
			});
			const { rm: actualRm } =
				await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
			vi.mocked(rm).mockImplementation(async (target, opts) => {
				if (String(target).includes('-bak-')) {
					throw new Error('EACCES');
				}
				return await actualRm(target, opts);
			});

			try {
				await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

				expect(await readExported('projects/alpha/workflows/w1/workflow.json')).toBe(
					workflowFile('w1', { v: 2 }),
				);
			} finally {
				vi.mocked(rm).mockImplementation(async (target, opts) => await actualRm(target, opts));
			}
		});

		it('moves the export aside to a unique backup directory', async () => {
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest({ projects: [alpha], workflows: [wf('w1')] })),
				'projects/alpha/project.json': projectFile,
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});
			const staging = makeManifest({
				projects: [alpha],
				workflows: [wf('w1')],
			});
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1', { v: 2 }),
			});

			await overlaySelection(staging, selection({ workflowIds: ['w1'] }));

			const aside = vi
				.mocked(rename)
				.mock.calls.find(([from]) => from === exportFolder)
				?.at(1);
			expect(aside).toEqual(expect.any(String));
			expect(path.dirname(String(aside))).toBe(path.dirname(path.dirname(exportFolder)));
			expect(path.basename(String(aside))).toMatch(/^\.n8n-bak-[0-9a-f-]{36}$/);
			expect(aside).not.toBe(`${exportFolder}.bak`);
		});
	});

	describe('removeProjectFolder', () => {
		it('refuses a folder named for the project ID that holds another project', async () => {
			const other = JSON.stringify({ id: 'p2', name: 'Beta' });
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest()),
				'projects/alpha-p1/project.json': other,
			});

			await expect(updater.removeProjectFolder(exportFolder, 'p1', () => {})).rejects.toThrow(
				'"projects/alpha-p1" on the branch holds another project. Remove it and retry.',
			);
			expect(await readExported('projects/alpha-p1/project.json')).toBe(other);
		});

		it('refuses a folder named for the project ID that holds another project deeper down', async () => {
			const nested = JSON.stringify({ id: 'p2', name: 'Beta' });
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest()),
				'projects/alpha-p1/project.json': projectFile,
				'projects/alpha-p1/sub/project.json': nested,
			});

			await expect(updater.removeProjectFolder(exportFolder, 'p1', () => {})).rejects.toThrow(
				'"projects/alpha-p1/sub" on the branch holds another project. Remove it and retry.',
			);
			expect(await readExported('projects/alpha-p1/sub/project.json')).toBe(nested);
		});

		it('removes nothing when the check before the first write fails', async () => {
			const manifest = manifestFile(
				makeManifest({ projects: [{ ...alpha, target: 'projects/alpha-p1' }] }),
			);
			await writeTree(exportFolder, {
				'manifest.json': manifest,
				'projects/alpha-p1/project.json': projectFile,
			});

			await expect(
				updater.removeProjectFolder(exportFolder, 'p1', () => {
					throw new Error('lease lost');
				}),
			).rejects.toThrow('lease lost');
			expect(await readExported('projects/alpha-p1/project.json')).toBe(projectFile);
			expect(await readExported('manifest.json')).toBe(manifest);
		});
	});

	describe('symbolic links on the branch', () => {
		let outside: string;

		beforeEach(async () => {
			outside = path.join(root, 'outside');
			await mkdir(outside, { recursive: true });
		});

		it('writes nothing through a symbolic link', async () => {
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest({ projects: [alpha] })),
				'projects/alpha/project.json': projectFile,
			});
			await symlink(outside, path.join(exportFolder, 'projects/alpha/workflows'));
			const staging = makeManifest({ projects: [alpha], workflows: [wf('w1')] });
			await writeTree(stagingFolder, {
				'manifest.json': manifestFile(staging),
				'projects/alpha/workflows/w1/workflow.json': workflowFile('w1'),
			});

			await expect(overlaySelection(staging, selection({ workflowIds: ['w1'] }))).rejects.toThrow(
				/"projects\/alpha\/workflows" on the branch is a symbolic link/,
			);
			expect(await readdir(outside)).toEqual([]);
		});

		it('refuses an export root that is a symbolic link', async () => {
			await writeTree(outside, { 'manifest.json': manifestFile(makeManifest()) });
			await mkdir(path.dirname(exportFolder), { recursive: true });
			await symlink(outside, exportFolder);

			await expect(updater.readBranchLayout(exportFolder)).rejects.toThrow(
				/"\." on the branch is a symbolic link/,
			);
		});

		it('refuses a manifest that is a symbolic link', async () => {
			await writeTree(outside, { 'manifest.json': manifestFile(makeManifest()) });
			await writeTree(exportFolder, { 'projects/alpha-p1/project.json': projectFile });
			await symlink(path.join(outside, 'manifest.json'), path.join(exportFolder, 'manifest.json'));

			await expect(updater.removeProjectFolder(exportFolder, 'p1', () => {})).rejects.toThrow(
				/"manifest.json" on the branch is a symbolic link/,
			);
			expect(await readFile(path.join(outside, 'manifest.json'), 'utf-8')).toBe(
				manifestFile(makeManifest()),
			);
			expect(await readExported('projects/alpha-p1/project.json')).toBe(projectFile);
		});

		it('refuses a projects folder that is a symbolic link', async () => {
			await writeTree(outside, { 'alpha-p1/project.json': projectFile });
			await writeTree(exportFolder, { 'manifest.json': manifestFile(makeManifest()) });
			await symlink(outside, path.join(exportFolder, 'projects'));

			await expect(updater.removeProjectFolder(exportFolder, 'p1', () => {})).rejects.toThrow(
				/"projects" on the branch is a symbolic link/,
			);
			expect(await readdir(path.join(outside, 'alpha-p1'))).toEqual(['project.json']);
		});

		it('refuses a project folder that is a symbolic link', async () => {
			await writeTree(outside, { 'project.json': projectFile });
			await writeTree(exportFolder, { 'manifest.json': manifestFile(makeManifest()) });
			await mkdir(path.join(exportFolder, 'projects'));
			await symlink(outside, path.join(exportFolder, 'projects/alpha-p1'));

			await expect(updater.removeProjectFolder(exportFolder, 'p1', () => {})).rejects.toThrow(
				/"projects\/alpha-p1" on the branch is a symbolic link/,
			);
			expect(await readdir(outside)).toEqual(['project.json']);
		});

		it('rejects a stale target whose parent is a symbolic link instead of deleting through it', async () => {
			await writeTree(outside, { 'w1/workflow.json': workflowFile('w1') });
			await writeTree(exportFolder, {
				'manifest.json': manifestFile(makeManifest({ projects: [alpha] })),
				'projects/alpha/project.json': projectFile,
			});
			await symlink(outside, path.join(exportFolder, 'projects/alpha/workflows'));
			const staging = makeManifest({ projects: [alpha] });
			await writeTree(stagingFolder, { 'manifest.json': manifestFile(staging) });

			await expect(
				overlaySelection(staging, selection({ deletedWorkflowIds: ['w1'] })),
			).rejects.toThrow(/"projects\/alpha\/workflows" on the branch is a symbolic link/);
			expect(await readdir(path.join(outside, 'w1'))).toEqual(['workflow.json']);
		});
	});
});
