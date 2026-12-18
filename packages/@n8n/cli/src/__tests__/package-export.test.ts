import { Config } from '@oclif/core';
import * as fs from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';

import type { N8nClient } from '../client';
import PackageExport from '../commands/package/export';

vi.mock('node:fs');

const mockedWriteFileSync = vi.mocked(fs.writeFileSync);

interface ExportFlags {
	skillId?: string[];
	includeSkills?: boolean;
	includeSkillAvailability?: boolean;
	agentId?: string[];
	workflowId?: string[];
	folderId?: string[];
	projectId?: string[];
	output: string;
	includeVariableValues?: string;
	includeTags?: string;
	dependencyPolicy?: string;
	versionPolicy?: string;
	credentialExportPolicy?: string;
	includeArchived?: string;
	includePreferences?: string;
}

/** The command methods we stub to isolate behaviour from oclif/networking. */
interface ExportInternals {
	parse: () => Promise<{ flags: ExportFlags }>;
	getClient: () => N8nClient;
	succeed: (message: string, ...args: unknown[]) => void;
	error: (message: string) => never;
}

const DEFAULT_COUNTS = {
	workflows: 0,
	folders: 0,
	credentials: 0,
	dataTables: 0,
	variables: 0,
};

function stubCommand(
	flags: ExportFlags,
	exportPackage = vi
		.fn()
		.mockResolvedValue({ archive: Buffer.from([1, 2, 3]), counts: DEFAULT_COUNTS }),
) {
	const command = new PackageExport([], {} as Config);
	const internals = command as unknown as ExportInternals;
	// Bypass oclif arg parsing, connection setup, and the success/exit path.
	vi.spyOn(internals, 'parse').mockResolvedValue({
		flags: { dependencyPolicy: 'fail', ...flags },
	});
	vi.spyOn(internals, 'getClient').mockReturnValue({ exportPackage } as unknown as N8nClient);
	vi.spyOn(internals, 'succeed').mockImplementation(() => {});
	vi.spyOn(internals, 'error').mockImplementation((message: string) => {
		throw new Error(message);
	});
	return { command, internals, exportPackage };
}

describe('package export command', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([false, true])('omits disabled Preferences with project=%s', async (project) => {
		const { command, exportPackage } = stubCommand({
			...(project ? { projectId: ['team'] } : { workflowId: ['workflow'] }),
			includePreferences: 'false',
			output: '/tmp/export.n8np',
		});
		await command.run();
		expect(exportPackage).toHaveBeenCalledOnce();
		expect(exportPackage).toHaveBeenCalledWith(
			expect.not.objectContaining({ includePreferences: expect.anything() }),
		);
	});

	it.each([false, true])('parses shared Preferences with project=%s', async (project) => {
		const id = 'b86d323f-c829-4cd9-877e-c34a80cb6dfa';
		const argv = [`--preference-id=${id}`, '--output=/tmp/preferences.n8np'];
		if (project) argv.push('--project-id=team', '--include-preferences=true');
		const command = new PackageExport(argv, await Config.load(process.cwd()));
		const internals = command as unknown as ExportInternals;
		const counts = { ...DEFAULT_COUNTS, preferences: 1 };
		const exportPackage = vi.fn().mockResolvedValue({ archive: Buffer.from('package'), counts });
		vi.spyOn(internals, 'getClient').mockReturnValue({ exportPackage } as unknown as N8nClient);
		vi.spyOn(internals, 'succeed').mockImplementation(() => {});
		await command.run();
		expect(exportPackage).toHaveBeenCalledWith(expect.objectContaining({ preferenceIds: [id] }));
		if (project)
			expect(exportPackage).toHaveBeenCalledWith(
				expect.objectContaining({
					projectIds: ['team'],
					includePreferences: true,
				}),
			);
		expect(internals.succeed).toHaveBeenCalledWith(
			`Exported 1 Preference(s)${project ? ', 1 project(s)' : ''} to /tmp/preferences.n8np`,
			expect.anything(),
			expect.objectContaining({ counts }),
		);
	});

	it.each([false, true])('parses repeated Agent selection with mixed=%s', async (mixed) => {
		const argv = ['--agent-id=agent-1', '--agent-id=agent-2', '--output=/tmp/agents.n8np'];
		if (mixed)
			argv.push(
				'--workflow-id=workflow',
				'--folder-id=folder',
				'--dependency-policy=include-in-package',
				'--version-policy=published-strict',
			);
		const command = new PackageExport(argv, await Config.load(process.cwd()));
		const internals = command as unknown as ExportInternals;
		const counts = { ...DEFAULT_COUNTS, agents: 3, workflows: 1 };
		const exportPackage = vi.fn().mockResolvedValue({ archive: Buffer.from('package'), counts });
		vi.spyOn(internals, 'getClient').mockReturnValue({ exportPackage } as unknown as N8nClient);
		vi.spyOn(internals, 'succeed').mockImplementation(() => {});
		await command.run();
		expect(exportPackage).toHaveBeenCalledWith(
			expect.objectContaining({
				agentIds: ['agent-1', 'agent-2'],
				workflowIds: mixed ? ['workflow'] : [],
				folderIds: mixed ? ['folder'] : [],
				versionPolicy: mixed ? 'published-strict' : 'latest',
				dependencyPolicy: mixed ? 'include-in-package' : 'fail',
			}),
		);
		expect(internals.succeed).toHaveBeenCalledWith(
			'Exported 3 agent(s), 1 workflow(s) to /tmp/agents.n8np',
			expect.anything(),
			expect.objectContaining({ agentIds: ['agent-1', 'agent-2'], counts }),
		);
		expect(mockedWriteFileSync).toHaveBeenCalledWith('/tmp/agents.n8np', Buffer.from('package'));
	});

	it.each([
		{ counts: undefined, summary: '1 agent(s), 0 workflow(s) and 0 folder(s)' },
		{ counts: DEFAULT_COUNTS, summary: '1 agent(s)' },
		{ counts: { ...DEFAULT_COUNTS, agents: 0 }, summary: 'nothing' },
	])('reports Agent exports with counts=$counts', async ({ counts, summary }) => {
		const { command, internals } = stubCommand(
			{ agentId: ['agent'], output: '/tmp/agent.n8np' },
			vi.fn().mockResolvedValue({ archive: Buffer.from('package'), counts }),
		);
		await command.run();
		expect(internals.succeed).toHaveBeenCalledWith(
			`Exported ${summary} to /tmp/agent.n8np`,
			expect.anything(),
			expect.objectContaining({ agentIds: ['agent'] }),
		);
	});

	it('forwards workflow ids (and an empty folder list) and writes the archive', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1', 'wf-2'],
			output: '/tmp/team.n8np',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1', 'wf-2'],
			folderIds: [],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
		expect(mockedWriteFileSync).toHaveBeenCalledWith('/tmp/team.n8np', Buffer.from([1, 2, 3]));
	});

	it('supports a folder-only export', async () => {
		const { command, exportPackage } = stubCommand({
			folderId: ['fld-1'],
			output: '/tmp/folders.n8np',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: [],
			folderIds: ['fld-1'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
		expect(mockedWriteFileSync).toHaveBeenCalledWith('/tmp/folders.n8np', Buffer.from([1, 2, 3]));
	});

	it('supports exporting workflows and folders together', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			folderId: ['fld-1'],
			output: '/tmp/mixed.n8np',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: ['fld-1'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
	});

	it('forwards a non-default dependency policy for workflows and folders', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			folderId: ['fld-1'],
			output: '/tmp/mixed.n8np',
			dependencyPolicy: 'reference-only',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: ['fld-1'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'reference-only',
		});
	});

	it('forwards a non-default version policy for workflows and folders', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			folderId: ['fld-1'],
			output: '/tmp/mixed.n8np',
			versionPolicy: 'published-strict',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: ['fld-1'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
			versionPolicy: 'published-strict',
		});
	});

	it('forwards a non-default version policy for projects', async () => {
		const { command, exportPackage } = stubCommand({
			projectId: ['proj-1'],
			output: '/tmp/projects.n8np',
			versionPolicy: 'ignore-unpublished',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			projectIds: ['proj-1'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
			versionPolicy: 'ignore-unpublished',
		});
	});

	it('forwards includeArchived when set to true', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			output: '/tmp/archive.n8np',
			includeArchived: 'true',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: [],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
			includeArchived: true,
		});
	});

	it('forwards a non-default credential export policy for workflows and folders', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			output: '/tmp/team.n8np',
			credentialExportPolicy: 'no-values',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: [],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
			credentialExportPolicy: 'no-values',
		});
	});

	it('forwards a non-default credential export policy for projects', async () => {
		const { command, exportPackage } = stubCommand({
			projectId: ['proj-1'],
			output: '/tmp/projects.n8np',
			credentialExportPolicy: 'no-values',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			projectIds: ['proj-1'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
			credentialExportPolicy: 'no-values',
		});
	});

	it('forwards project ids and writes the archive', async () => {
		const { command, exportPackage } = stubCommand({
			projectId: ['proj-1', 'proj-2'],
			output: '/tmp/projects.n8np',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			projectIds: ['proj-1', 'proj-2'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
		expect(mockedWriteFileSync).toHaveBeenCalledWith('/tmp/projects.n8np', Buffer.from([1, 2, 3]));
	});

	it('forwards a non-default dependency policy for projects', async () => {
		const { command, exportPackage } = stubCommand({
			projectId: ['proj-1'],
			output: '/tmp/projects.n8np',
			dependencyPolicy: 'include-in-package',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			projectIds: ['proj-1'],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'include-in-package',
		});
	});

	it('forwards includeVariableValues=false when the flag is set', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			output: '/tmp/export.n8np',
			includeVariableValues: 'false',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: [],
			includeVariableValues: false,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
	});

	it('forwards includeVariableValues=false for a project export', async () => {
		const { command, exportPackage } = stubCommand({
			projectId: ['proj-1'],
			output: '/tmp/project.n8np',
			includeVariableValues: 'false',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			projectIds: ['proj-1'],
			includeVariableValues: false,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
	});

	it('forwards includeTags=false when the flag is set', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			output: '/tmp/export.n8np',
			includeTags: 'false',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: [],
			includeVariableValues: true,
			includeTags: false,
			dependencyPolicy: 'fail',
		});
	});

	it('forwards includeTags=false for a project export', async () => {
		const { command, exportPackage } = stubCommand({
			projectId: ['proj-1'],
			output: '/tmp/project.n8np',
			includeTags: 'false',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			projectIds: ['proj-1'],
			includeVariableValues: true,
			includeTags: false,
			dependencyPolicy: 'fail',
		});
	});

	it('treats an explicit --include-tags=true like the default', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			output: '/tmp/export.n8np',
			includeTags: 'true',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: [],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
	});

	it('declares the includeTags flag with its alias, options, and default', () => {
		const flag = PackageExport.flags.includeTags;
		expect(flag.aliases).toEqual(['include-tags']);
		expect(flag.options).toEqual(['true', 'false']);
		expect(flag.default).toBe('true');
	});

	it('treats an explicit --include-variable-values=true like the default', async () => {
		const { command, exportPackage } = stubCommand({
			workflowId: ['wf-1'],
			output: '/tmp/export.n8np',
			includeVariableValues: 'true',
		});

		await command.run();

		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			workflowIds: ['wf-1'],
			folderIds: [],
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
		});
	});

	it.each(['agent-id', 'workflow-id', 'folder-id'])(
		'rejects --%s with a project selection',
		async (flag) => {
			const command = new PackageExport(
				[`--${flag}=entity`, '--project-id=project'],
				await Config.load(process.cwd()),
			);
			await expect(command.run()).rejects.toThrow(
				'Provide either --agent-id/--workflow-id/--folder-id or --project-id, not both',
			);
		},
	);

	it('errors when neither a workflow, folder, nor project is given', async () => {
		const { command, exportPackage } = stubCommand({ output: '/tmp/empty.n8np' });

		await expect(command.run()).rejects.toThrow(/at least one/i);
		expect(exportPackage).not.toHaveBeenCalled();
	});

	it('omits a zero folder count from a workflow-only export message', async () => {
		const exportPackage = vi.fn().mockResolvedValue({
			archive: Buffer.from([1, 2, 3]),
			counts: { workflows: 2, folders: 0, credentials: 0, dataTables: 0, variables: 0 },
		});
		const { command, internals } = stubCommand(
			{ workflowId: ['wf-1', 'wf-2'], output: '/tmp/team.n8np' },
			exportPackage,
		);

		await command.run();

		const message = vi.mocked(internals.succeed).mock.calls[0][0];
		expect(message).toBe('Exported 2 workflow(s) to /tmp/team.n8np');
		expect(message).not.toContain('folder');
	});

	it('reports the real bundled workflow count for a folder export', async () => {
		const exportPackage = vi.fn().mockResolvedValue({
			archive: Buffer.from([1, 2, 3]),
			counts: { workflows: 3, folders: 1, credentials: 0, dataTables: 0, variables: 0 },
		});
		const { command, internals } = stubCommand(
			{ folderId: ['fld-1'], output: '/tmp/folders.n8np' },
			exportPackage,
		);

		await command.run();

		const message = vi.mocked(internals.succeed).mock.calls[0][0];
		expect(message).toBe('Exported 3 workflow(s), 1 folder(s) to /tmp/folders.n8np');
	});

	it('includes a non-zero tag count in the export message', async () => {
		const exportPackage = vi.fn().mockResolvedValue({
			archive: Buffer.from([1, 2, 3]),
			counts: { workflows: 2, folders: 0, credentials: 0, dataTables: 0, variables: 0, tags: 2 },
		});
		const { command, internals } = stubCommand(
			{ workflowId: ['wf-1', 'wf-2'], output: '/tmp/team.n8np' },
			exportPackage,
		);

		await command.run();

		const message = vi.mocked(internals.succeed).mock.calls[0][0];
		expect(message).toBe('Exported 2 workflow(s), 2 tag(s) to /tmp/team.n8np');
	});
});

it('exports selected Skills and includes the saved count', async () => {
	const { command, internals, exportPackage } = stubCommand(
		{ skillId: ['one', 'two'], output: '/tmp/skills.n8np' },
		vi.fn().mockResolvedValue({
			archive: Buffer.from('package'),
			counts: { ...DEFAULT_COUNTS, skills: 2 },
		}),
	);
	await command.run();
	expect(exportPackage).toHaveBeenCalledWith(expect.objectContaining({ skillIds: ['one', 'two'] }));
	expect(internals.succeed).toHaveBeenCalledWith(
		'Exported 2 skill(s) to /tmp/skills.n8np',
		expect.anything(),
		expect.objectContaining({ skillIds: ['one', 'two'] }),
	);
});

it.each([
	{ selection: 'Skill', flags: { skillId: ['one'] } },
	{ selection: 'project', flags: { projectId: ['project'], includeSkills: true } },
])('passes include-skill-availability with a $selection selection', async ({ flags }) => {
	const { command, exportPackage } = stubCommand({
		...flags,
		includeSkillAvailability: true,
		output: '/tmp/skills.n8np',
	});
	await command.run();
	expect(exportPackage).toHaveBeenCalledWith(
		expect.objectContaining({ includeSkillAvailability: true }),
	);
});

it('leaves out include-skill-availability when it is not set', async () => {
	const { command, exportPackage } = stubCommand({ skillId: ['one'], output: '/tmp/skills.n8np' });
	await command.run();
	expect(exportPackage.mock.calls[0][0]).not.toHaveProperty('includeSkillAvailability');
});

it('requires project selection for include-skills', async () => {
	const { command, exportPackage } = stubCommand({
		skillId: ['one'],
		includeSkills: true,
		output: '/tmp/skills.n8np',
	});
	await expect(command.run()).rejects.toThrow('--include-skills requires --project-id');
	expect(exportPackage).not.toHaveBeenCalled();
});
