import type {
	SkillListItem,
	SkillSourceCheckResponse,
	SkillSourceConnectResponse,
} from '@n8n/api-types';
import type { ProxyServer } from 'n8n-containers/services/proxy';
import type { N8NStack } from 'n8n-containers/stack';
import { nanoid } from 'nanoid';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { test, expect } from '../../../fixtures/base';

const run = promisify(execFile);

test.use({
	capability: {
		services: ['proxy'],
		env: {
			N8N_ENABLED_MODULES: 'agents',
			N8N_SKILL_SYNC_MANAGED_BY_ENV: 'true',
			N8N_SKILL_SYNC_ENABLED: 'true',
			TEST_ISOLATION: 'skill-source-updates',
		},
	},
});

/** Serve a fixed GitHub revision. All n8n API requests reach the real backend. */
async function serveRevision(
	proxy: ProxyServer,
	repository: string,
	revision: string,
	instructions: string,
	directory: string,
) {
	for (const name of ['docx', 'xlsx']) {
		const folder = join(directory, 'repository', name);
		await mkdir(folder, { recursive: true });
		await writeFile(
			join(folder, 'SKILL.md'),
			`---\nname: ${name}\ndescription: Format documents\n---\n\n${instructions}\n`,
		);
	}
	const archive = join(directory, 'repository.tar.gz');
	await run('tar', ['-czf', archive, '-C', directory, 'repository']);
	const refs =
		[`${revision} HEAD symref-target:refs/heads/main\n`, `${revision} refs/heads/main\n`]
			.map((line) => `${(Buffer.byteLength(line) + 4).toString(16).padStart(4, '0')}${line}`)
			.join('') + '0000';
	await proxy.clearAllExpectations();
	await proxy.failOnUnmatched([`/acme/${repository}.*`, `/repos/acme/${repository}.*`]);
	await proxy.createExpectation({
		httpRequest: { method: 'POST', path: `/acme/${repository}\\.git/git-upload-pack` },
		httpResponse: { statusCode: 200, body: refs },
	});
	await proxy.createExpectation({
		httpRequest: { method: 'GET', path: `/acme/${repository}/tar\\.gz/${revision}` },
		httpResponse: {
			statusCode: 200,
			body: { type: 'BINARY', base64Bytes: (await readFile(archive)).toString('base64') },
		},
	});
	await proxy.createExpectation({
		httpRequest: { method: 'GET', path: `/repos/acme/${repository}/git/commits/${revision}` },
		httpResponse: {
			statusCode: 200,
			body: JSON.stringify({ message: 'Update document instructions', author: { name: 'Alex' } }),
		},
	});
}

/** Move only this import outside the manual check interval. */
async function backdateSourceCheck(stack: N8NStack, sourceId: string) {
	if (stack.serviceResults.postgres) {
		expect(sourceId).toMatch(/^[0-9a-f-]+$/i);
		const result = await stack.services.postgres.exec(
			`UPDATE skill_source SET "lastCheckedAt" = "lastCheckedAt" - INTERVAL '1 minute'
			 WHERE id = '${sourceId}'`,
		);
		expect(result.trim()).toBe('UPDATE 1');
		return;
	}

	const [main] = stack.findContainers(/-n8n$/);
	const { exitCode, output } = await main.exec([
		'node',
		'--no-warnings',
		'-p',
		`const { DatabaseSync } = require('node:sqlite');
		const home = process.env.N8N_USER_FOLDER || require('node:os').homedir();
		const db = new DatabaseSync(home + '/.n8n/database.sqlite');
		db.prepare("UPDATE skill_source SET lastCheckedAt = datetime(lastCheckedAt, '-1 minute') WHERE id = ?")
			.run(process.argv[1]).changes`,
		sourceId,
	]);
	expect(exitCode, output).toBe(0);
	expect(output.trim()).toBe('1');
}

test.describe(
	'Skill source updates',
	{ annotation: [{ type: 'owner', description: 'Context' }] },
	() => {
		test('connects a source, checks it, and accepts only the selected update', async ({
			n8n,
			n8nContainer,
			services,
		}, testInfo) => {
			const repository = `skills-${nanoid().toLowerCase()}`;
			await serveRevision(
				services.proxy,
				repository,
				'a'.repeat(40),
				'Use plain text.',
				testInfo.outputPath('before'),
			);
			await n8n.start.fromHome();
			const skills = n8n.settingsSkills;
			await skills.goto();
			const connected = n8n.page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === '/rest/skill-sources' &&
					response.request().method() === 'POST',
			);
			await skills.connect(`https://github.com/acme/${repository}`);
			await n8n.notifications.waitForNotificationAndClose('Added 2 skills');
			const {
				data: { sourceId, imported },
			} = (await (await connected).json()) as { data: SkillSourceConnectResponse };
			expect(imported.map(({ name }) => name).sort()).toEqual(['docx', 'xlsx']);

			await serveRevision(
				services.proxy,
				repository,
				'b'.repeat(40),
				'Use Markdown headings.',
				testInfo.outputPath('after'),
			);
			await backdateSourceCheck(n8nContainer, sourceId);
			const checked = n8n.page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === `/rest/skill-sources/${sourceId}/check` &&
					response.request().method() === 'POST',
			);
			await skills.checkForUpdates(sourceId);
			const { data } = (await (await checked).json()) as { data: SkillSourceCheckResponse };
			expect(data).toMatchObject({ throttled: false, updatesFound: 2 });
			await n8n.notifications.waitForNotificationAndClose(`Checked acme/${repository}`);
			await expect(skills.getUpdateBadge(sourceId)).toHaveText('2 updates');
			await skills.getUpdateBadge(sourceId).click();
			await expect(skills.getDiff()).toContainText('Use plain text.');
			await expect(skills.getDiff()).toContainText('Use Markdown headings.');
			await expect(skills.getUpdateCheckbox('docx')).toBeChecked();
			await skills.getUpdateCheckbox('xlsx').uncheck();
			await skills.getAcceptButton().click();
			await expect(skills.getUpdateDialog()).toBeHidden();
			await expect(skills.getUpdateBadge(sourceId)).toHaveText('1 update');
			await expect(n8n.notifications.getNotificationByTitle('Updated 1 skill')).toContainText(
				'No agents follow these skills yet.',
			);

			const reloaded = n8n.page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === '/rest/skills' &&
					response.request().method() === 'GET',
			);
			await n8n.page.reload();
			await expect(skills.getUpdateBadge(sourceId)).toHaveText('1 update');
			const {
				data: { data: saved },
			} = (await (await reloaded).json()) as { data: { data: SkillListItem[] } };
			for (const { skillId, name } of imported) {
				expect(saved.find(({ id }) => id === skillId)).toMatchObject({
					latestVersion: name === 'docx' ? 2 : 1,
					syncState: name === 'docx' ? 'up_to_date' : 'update_available',
				});
			}
		});
	},
);
