import { Config } from '@oclif/core';
import * as fs from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { ApiError, type N8nClient } from '../client';
import PackageImport from '../commands/package/import';

vi.mock('node:fs');

// Tests run with the package directory as cwd (see AGENTS.md), so this is the
// @n8n/cli package root oclif needs to read the command manifest.
const packageRoot = process.cwd();

interface ImportInternals {
	getClient: () => N8nClient;
	output: () => void;
}

async function setupCommand(
	argv: string[],
	importPackage = vi.fn().mockResolvedValue({ workflows: [] }),
) {
	vi.mocked(fs.existsSync).mockReturnValue(true);
	vi.mocked(fs.readFileSync).mockReturnValue(Buffer.from('pkg'));
	const command = new PackageImport(argv, await Config.load(packageRoot));
	const internals = command as unknown as ImportInternals;
	vi.spyOn(internals, 'getClient').mockReturnValue({ importPackage } as unknown as N8nClient);
	vi.spyOn(internals, 'output').mockImplementation(() => {});
	return { command, internals, importPackage };
}

async function runWithArgv(argv: string[]) {
	const { command, importPackage } = await setupCommand(argv);
	await command.run();
	return importPackage;
}

describe('package import command', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('outputs saved Skill results in JSON and still exits with an error', async () => {
		const details = {
			skills: [
				{
					skillId: 'skill',
					name: 'Guide',
					projectId: null,
					status: 'created',
					snapshots: {
						mappings: [
							{
								originVersionId: '11111111-1111-4111-8111-111111111111',
								versionId: '22222222-2222-4222-8222-222222222222',
								version: 1,
							},
						],
						addedVersionIds: ['22222222-2222-4222-8222-222222222222'],
						preservationVersionId: null,
						currentVersionId: '22222222-2222-4222-8222-222222222222',
						copyPolicy: 'independent-unsynced',
					},
				},
			],
			counts: { skills: { created: 1, updated: 0, unchanged: 0, skipped: 0, deleted: 0 } },
		};
		const { command, internals } = await setupCommand(
			['--file=/tmp/export.n8np', '--json'],
			vi.fn().mockRejectedValue(new ApiError(500, 'Import failed', undefined, details)),
		);
		await expect(command.run()).rejects.toMatchObject({ oclif: { exit: 1 } });
		expect(internals.output).toHaveBeenCalledWith(
			{ message: 'Import failed', statusCode: 500, ...details },
			expect.objectContaining({ json: true }),
		);
	});

	it('forwards publishingPolicy and all sibling options to the import API', async () => {
		const importPackage = await runWithArgv([
			'--file=/tmp/export.n8np',
			'--project-id=p-1',
			'--folder-id=f-1',
			'--conflict-policy=skip',
			'--publishing-policy=publish-all',
			'--id-policy=source',
			'--missing-node-type-mode=import-anyway',
			'--project-conflict-policy=overwrite',
			'--folder-conflict-policy=merge',
			'--overwrite-deletion-policy=hard-delete',
			'--credential-matching-mode=id-only',
			'--credential-missing-mode=create-stub',
			'--credential-conflict-policy=overwrite',
			'--data-table-matching-mode=by-id',
			'--data-table-missing-mode=create',
			'--data-table-schema-conflict-policy=keep-existing',
			'--variable-missing-mode=create-with-value',
			'--variable-conflict-policy=fail',
			'--variable-parent-policy=global',
			'--skill-parent-policy=project',
			'--tag-missing-mode=do-nothing',
			'--tag-conflict-policy=rename',
			'--bindings={}',
		]);
		expect(importPackage).toHaveBeenCalledOnce();
		expect(importPackage.mock.calls[0][0]).toStrictEqual({
			buffer: Buffer.from('pkg'),
			filename: 'export.n8np',
		});
		expect(importPackage.mock.calls[0][1]).toStrictEqual({
			preferenceConflictPolicy: undefined,
			deletedPreferenceIds: undefined,
			projectId: 'p-1',
			folderId: 'f-1',
			conflictPolicy: 'skip',
			publishingPolicy: 'publish-all',
			idPolicy: 'source',
			missingNodeTypeMode: 'import-anyway',
			projectConflictPolicy: 'overwrite',
			folderConflictPolicy: 'merge',
			overwriteDeletionPolicy: 'hard-delete',
			credentialMatchingMode: 'id-only',
			credentialMissingMode: 'create-stub',
			credentialConflictPolicy: 'overwrite',
			dataTableMatchingMode: 'by-id',
			dataTableMissingMode: 'create',
			dataTableSchemaConflictPolicy: 'keep-existing',
			variableMissingMode: 'create-with-value',
			variableConflictPolicy: 'fail',
			variableParentPolicy: 'global',
			skillParentPolicy: 'project',
			tagMissingMode: 'do-nothing',
			tagConflictPolicy: 'rename',
			bindings: '{}',
		});
	});

	it.each([
		['preserve-published-state', 'keep-existing'],
		['match-source', 'overwrite'],
		['unpublish-all', 'fail'],
	])(
		'accepts publishing policy %s and credential conflict policy %s',
		async (publishingPolicy, credentialConflictPolicy) => {
			const importPackage = await runWithArgv([
				'--file=/tmp/export.n8np',
				'--conflict-policy=fail',
				`--publishing-policy=${publishingPolicy}`,
				`--credential-conflict-policy=${credentialConflictPolicy}`,
			]);
			expect(importPackage).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					conflictPolicy: 'fail',
					publishingPolicy,
					credentialConflictPolicy,
				}),
			);
		},
	);

	it('returns Agent summaries, channel setup, and publication failures without failing the definition import', async () => {
		const result = {
			agents: [
				{
					sourceAgentId: 'source',
					localId: 'source',
					name: 'Reviewer',
					projectId: 'project',
					activeVersionId: null,
					status: 'created',
					publishing: { state: 'failed', error: 'Publication refused' },
					channels: [],
				},
				{
					sourceAgentId: 'helper',
					localId: 'helper',
					name: 'Helper',
					projectId: 'project',
					activeVersionId: null,
					status: 'created',
					publishing: { state: 'blocked', blockedReason: 'channel-setup-required' },
					channels: [
						{
							type: 'slack',
							status: 'setup-required',
							reason: 'new-channel',
							setupUrl: 'https://n8n.example.com/projects/project/agents/helper',
						},
					],
				},
			],
			workflows: [],
			bindings: { agents: { source: 'source', helper: 'helper' }, workflows: {}, credentials: {} },
			counts: { agents: { created: 2, updated: 0, skipped: 0 } },
		};
		const { command, internals } = await setupCommand(
			['--file=/tmp/agent.n8np', '--publishing-policy=publish-all'],
			vi.fn().mockResolvedValue(result),
		);
		await expect(command.run()).resolves.toBeUndefined();
		expect(internals.output).toHaveBeenCalledWith(result, expect.anything());
	});

	it('parses explicit Preference replacement and removals', async () => {
		const id = 'b86d323f-c829-4cd9-877e-c34a80cb6dfa';
		const importPackage = await runWithArgv([
			'--file=/tmp/export.n8np',
			'--preference-conflict-policy=replace',
			`--deleted-preference-ids=${id}`,
		]);
		expect(importPackage).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				preferenceConflictPolicy: 'replace',
				deletedPreferenceIds: [id],
			}),
		);
	});

	it('applies the new-version default when the flag is omitted', async () => {
		const importPackage = await runWithArgv(['--file=/tmp/export.n8np']);

		expect(importPackage).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				conflictPolicy: 'new-version',
				idPolicy: undefined,
				publishingPolicy: undefined,
				credentialConflictPolicy: undefined,
				skillParentPolicy: undefined,
				tagMissingMode: undefined,
				tagConflictPolicy: undefined,
			}),
		);
	});

	it('resolves the backward-compatible --project and --folder aliases', async () => {
		const importPackage = await runWithArgv([
			'--file=/tmp/export.n8np',
			'--project=p-1',
			'--project-conflict-policy=merge',
			'--folder=f-1',
		]);

		expect(importPackage).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				projectId: 'p-1',
				folderId: 'f-1',
				projectConflictPolicy: 'merge',
			}),
		);
	});

	it('rejects an unsupported credential conflict policy', async () => {
		await expect(
			runWithArgv(['--file=/tmp/export.n8np', '--credential-conflict-policy=merge']),
		).rejects.toThrow(/Expected --credentialConflictPolicy=merge/);
	});

	it.each(['--workflow-conflict-policy=fail', '--workflow-id-policy=source'])(
		'rejects the removed option %s',
		async (option) => {
			await expect(runWithArgv(['--file=/tmp/export.n8np', option])).rejects.toThrow(
				/Nonexistent flag/i,
			);
		},
	);

	it('selects and removes global Skills by ID', async () => {
		const importPackage = await runWithArgv([
			'--file=/tmp/skills.n8np',
			'--skill-id=one',
			'--skill-parent-policy=global',
			'--delete-skill-id=two',
		]);
		expect(importPackage).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				skillIds: ['one'],
				deletedSkillIds: ['two'],
				skillParentPolicy: 'global',
			}),
		);
	});
});
