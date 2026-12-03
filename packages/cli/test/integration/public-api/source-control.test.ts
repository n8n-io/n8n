import type { SourceControlledFile } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';

import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { SourceControlPreferencesService } from '@/modules/source-control.ee/source-control-preferences.service.ee';
import { SourceControlRemoteAheadError } from '@/modules/source-control.ee/source-control-remote-ahead.error';
import { SourceControlService } from '@/modules/source-control.ee/source-control.service.ee';
import { Telemetry } from '@/telemetry';
import { createMemberWithApiKey, createOwnerWithApiKey } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';

const sourceControlledFileFixture = (
	id: string,
	overrides: Partial<SourceControlledFile> = {},
): SourceControlledFile => ({
	file: `workflows/${id}.json`,
	id,
	name: `Workflow ${id}`,
	type: 'workflow',
	status: 'created',
	location: 'remote',
	conflict: false,
	updatedAt: '2024-01-01T00:00:00.000Z',
	...overrides,
});

describe('Source Control (Public API)', () => {
	const testServer = setupTestServer({ endpointGroups: [publicApiEndpoints] });
	mockInstance(Telemetry);

	let owner: User;

	beforeAll(async () => {
		owner = await createOwnerWithApiKey();
	});

	beforeEach(() => {
		testServer.license.reset();
		vi.restoreAllMocks();
	});

	const mockConnected = () => {
		const preferences = Container.get(SourceControlPreferencesService);
		vi.spyOn(preferences, 'isSourceControlConnected').mockReturnValue(true);
	};

	describe('POST /source-control/pull', () => {
		const pullUrl = '/source-control/pull';
		const validBody = { autoPublish: 'none' as const };

		it('should return 401 when API key is missing', async () => {
			const response = await testServer.publicApiAgentWithoutApiKey().post(pullUrl).send(validBody);

			expect(response.status).toBe(401);
			expect(response.body).toEqual({ message: 'Unauthorized' });
		});

		it('should return 401 when API key is invalid', async () => {
			const response = await testServer
				.publicApiAgentWithApiKey('not-a-real-api-key')
				.post(pullUrl)
				.send(validBody);

			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message');
		});

		it('should return 403 when API key lacks sourceControl:pull scope', async () => {
			testServer.license.enable('feat:sourceControl');
			const member = await createMemberWithApiKey({ scopes: ['tag:list'] });

			const response = await testServer.publicApiAgentFor(member).post(pullUrl).send(validBody);

			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'Forbidden' });
		});

		it('should return 403 when Source Control is not licensed', async () => {
			const response = await testServer.publicApiAgentFor(owner).post(pullUrl).send(validBody);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message');
			expect(response.body.message).toContain('feat:sourceControl');
		});

		it('should return 400 when licensed but Source Control is not connected', async () => {
			testServer.license.enable('feat:sourceControl');

			const response = await testServer.publicApiAgentFor(owner).post(pullUrl).send(validBody);

			expect(response.status).toBe(400);
			expect(response.body).toEqual({
				status: 'Error',
				message: 'Source Control is not connected to a repository',
			});
		});

		it('should return 200 and import result when pull succeeds', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const statusResult: SourceControlledFile[] = [
				sourceControlledFileFixture('wf-1'),
				sourceControlledFileFixture('wf-2'),
				sourceControlledFileFixture('wf-3'),
			];
			const pullSpy = vi
				.spyOn(Container.get(SourceControlService), 'pullWorkfolder')
				.mockResolvedValue({ statusCode: 200, statusResult });

			const emitSpy = vi.spyOn(Container.get(EventService), 'emit').mockImplementation(() => true);

			const response = await testServer.publicApiAgentFor(owner).post(pullUrl).send(validBody);

			expect(response.status).toBe(200);
			expect(response.body).toEqual(statusResult);
			expect(pullSpy).toHaveBeenCalledWith(
				expect.objectContaining({ id: owner.id }),
				expect.anything(),
				'other',
			);
			expect(emitSpy).toHaveBeenCalledWith(
				'source-control-user-pulled-api',
				expect.objectContaining({ forced: false }),
			);
		});

		it('replays a successful pull and does not pull again', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const statusResult: SourceControlledFile[] = [sourceControlledFileFixture('wf-1')];
			const pullSpy = vi
				.spyOn(Container.get(SourceControlService), 'pullWorkfolder')
				.mockResolvedValue({ statusCode: 200, statusResult });

			const first = await testServer
				.publicApiAgentFor(owner)
				.post(pullUrl)
				.set('Idempotency-Key', 'pull-once')
				.send(validBody);
			const second = await testServer
				.publicApiAgentFor(owner)
				.post(pullUrl)
				.set('Idempotency-Key', 'pull-once')
				.send(validBody);

			expect(first.status).toBe(200);
			expect(second.status).toBe(200);
			expect(second.body).toEqual(first.body);
			expect(pullSpy).toHaveBeenCalledTimes(1);
		});

		it('should return 409 when pull reports conflicts', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const statusResult: SourceControlledFile[] = [];
			vi.spyOn(Container.get(SourceControlService), 'pullWorkfolder').mockResolvedValue({
				statusCode: 409,
				statusResult,
			});

			const response = await testServer
				.publicApiAgentFor(owner)
				.post(pullUrl)
				.send({ force: false });

			expect(response.status).toBe(409);
			expect(response.body).toEqual(statusResult);
		});

		it('should return 400 as plain text when pullWorkfolder throws', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			vi.spyOn(Container.get(SourceControlService), 'pullWorkfolder').mockRejectedValue(
				new Error('Git operation failed'),
			);

			const response = await testServer.publicApiAgentFor(owner).post(pullUrl).send(validBody);

			expect(response.status).toBe(400);
			expect(response.text).toBe('Git operation failed');
		});

		it('should return HTTP 415 for a request with no body and no Content-Type', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const pullSpy = vi.spyOn(Container.get(SourceControlService), 'pullWorkfolder');

			const response = await testServer.publicApiAgentFor(owner).post(pullUrl);

			expect(response.status).toBe(415);
			expect(response.body).toEqual({ message: 'unsupported media type undefined' });
			expect(pullSpy).not.toHaveBeenCalled();
		});

		it('should return HTTP 400 for an invalid body', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const response = await testServer
				.publicApiAgentFor(owner)
				.post(pullUrl)
				.send({ autoPublish: 'not-a-valid-mode' });

			expect(response.status).toBe(400);
			expect(response.body).toEqual({
				message:
					"request/body/autoPublish Invalid enum value. Expected 'none' | 'all' | 'published', received 'not-a-valid-mode'",
			});
		});
	});

	describe('GET /source-control/status', () => {
		const statusUrl = '/source-control/status';

		it('should return 403 when API key lacks sourceControl:read scope', async () => {
			testServer.license.enable('feat:sourceControl');
			const member = await createMemberWithApiKey({ scopes: ['tag:list'] });

			const response = await testServer
				.publicApiAgentFor(member)
				.get(statusUrl)
				.query({ direction: 'push' });

			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'Forbidden' });
		});

		it('should return 403 when API key has sourceControl:pull but not sourceControl:read', async () => {
			testServer.license.enable('feat:sourceControl');
			const member = await createMemberWithApiKey({ scopes: ['sourceControl:pull'] });

			const response = await testServer
				.publicApiAgentFor(member)
				.get(statusUrl)
				.query({ direction: 'push' });

			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'Forbidden' });
		});

		it('should return 403 when Source Control is not licensed', async () => {
			const response = await testServer
				.publicApiAgentFor(owner)
				.get(statusUrl)
				.query({ direction: 'push' });

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message');
			expect(response.body.message).toContain('feat:sourceControl');
		});

		it('should return 400 when licensed but Source Control is not connected', async () => {
			testServer.license.enable('feat:sourceControl');

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(statusUrl)
				.query({ direction: 'push' });

			expect(response.status).toBe(400);
			expect(response.body).toEqual({
				message: 'Source Control is not connected to a repository',
			});
		});

		it('should return 400 when direction is missing', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const response = await testServer.publicApiAgentFor(owner).get(statusUrl);

			expect(response.status).toBe(400);
		});

		it('should return 400 when direction is invalid', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(statusUrl)
				.query({ direction: 'sideways' });

			expect(response.status).toBe(400);
		});

		it('should return 403 for a member with a read-only key but no authorized project', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();
			const member = await createMemberWithApiKey({ scopes: ['sourceControl:read'] });

			const response = await testServer
				.publicApiAgentFor(member)
				.get(statusUrl)
				.query({ direction: 'push' });

			expect(response.status).toBe(403);
		});

		it('should authorize before revealing whether a repository is connected', async () => {
			testServer.license.enable('feat:sourceControl');
			// Source control deliberately left disconnected.
			const member = await createMemberWithApiKey({ scopes: ['sourceControl:read'] });

			const response = await testServer
				.publicApiAgentFor(member)
				.get(statusUrl)
				.query({ direction: 'push' });

			// 403 from RBAC, not the 400 that would disclose the connection state.
			expect(response.status).toBe(403);
		});

		it('should return 200 with the status envelope for direction=push', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const files = [
				sourceControlledFileFixture('wf-1'),
				sourceControlledFileFixture('wf-2'),
				sourceControlledFileFixture('wf-3'),
			];
			const getStatusSpy = vi
				.spyOn(Container.get(SourceControlService), 'getStatus')
				.mockResolvedValue(files);

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(statusUrl)
				.query({ direction: 'push' });

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ data: files });
			expect(getStatusSpy).toHaveBeenCalledWith(
				expect.objectContaining({ id: owner.id }),
				expect.objectContaining({
					direction: 'push',
					preferLocalVersion: true,
					verbose: false,
					publicApi: 'other',
				}),
			);
		});

		it('should return 200 with the status envelope for direction=pull', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const files = [
				sourceControlledFileFixture('wf-1'),
				sourceControlledFileFixture('wf-2'),
				sourceControlledFileFixture('wf-3'),
			];
			const getStatusSpy = vi
				.spyOn(Container.get(SourceControlService), 'getStatus')
				.mockResolvedValue(files);

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(statusUrl)
				.query({ direction: 'pull' });

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ data: files });
			expect(getStatusSpy).toHaveBeenCalledWith(
				expect.objectContaining({ id: owner.id }),
				expect.objectContaining({
					direction: 'pull',
					// Pull previews the incoming side, matching what `pullWorkfolder` applies.
					preferLocalVersion: false,
					verbose: false,
					publicApi: 'other',
				}),
			);
		});
	});

	describe('POST /source-control/push', () => {
		const pushUrl = '/source-control/push';
		const validBody = {
			commitMessage: 'chore: sync',
			fileNames: [{ id: 'wf-1', type: 'workflow' }],
		};

		it('should return 401 when API key is missing', async () => {
			const response = await testServer.publicApiAgentWithoutApiKey().post(pushUrl).send(validBody);

			expect(response.status).toBe(401);
			expect(response.body).toEqual({ message: 'Unauthorized' });
		});

		it('should return 401 when API key is invalid', async () => {
			const response = await testServer
				.publicApiAgentWithApiKey('not-a-real-api-key')
				.post(pushUrl)
				.send(validBody);

			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message');
		});

		it('should return 403 when API key lacks sourceControl:push scope', async () => {
			testServer.license.enable('feat:sourceControl');
			const member = await createMemberWithApiKey({ scopes: ['tag:list'] });

			const response = await testServer.publicApiAgentFor(member).post(pushUrl).send(validBody);

			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'Forbidden' });
		});

		it('should return 403 when API key has sourceControl:read but not sourceControl:push', async () => {
			testServer.license.enable('feat:sourceControl');
			const member = await createMemberWithApiKey({ scopes: ['sourceControl:read'] });

			const response = await testServer.publicApiAgentFor(member).post(pushUrl).send(validBody);

			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'Forbidden' });
		});

		it('should return 403 when Source Control is not licensed', async () => {
			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message');
			expect(response.body.message).toContain('feat:sourceControl');
		});

		it('should return 403 for a member with a push-scoped key but no authorized project', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();
			const member = await createMemberWithApiKey({ scopes: ['sourceControl:push'] });

			const response = await testServer.publicApiAgentFor(member).post(pushUrl).send(validBody);

			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'You are not allowed to push changes' });
		});

		it('should authorize before revealing whether a repository is connected', async () => {
			testServer.license.enable('feat:sourceControl');
			// Source control deliberately left disconnected.
			const member = await createMemberWithApiKey({ scopes: ['sourceControl:push'] });

			const response = await testServer.publicApiAgentFor(member).post(pushUrl).send(validBody);

			// 403 from RBAC, not the 400 that would disclose the connection state.
			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'You are not allowed to push changes' });
		});

		it('should return 400 when licensed but Source Control is not connected', async () => {
			testServer.license.enable('feat:sourceControl');

			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(400);
			expect(response.body).toEqual({
				message: 'Source Control is not connected to a repository',
			});
		});

		it('should return 400 when fileNames is empty', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const response = await testServer
				.publicApiAgentFor(owner)
				.post(pushUrl)
				.send({ commitMessage: 'chore: sync', fileNames: [] });

			expect(response.status).toBe(400);
			expect(response.body).toEqual({
				message: 'request/body/fileNames Array must contain at least 1 element(s)',
			});
		});

		it('should return 400 when fileNames is missing', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const response = await testServer
				.publicApiAgentFor(owner)
				.post(pushUrl)
				.send({ commitMessage: 'chore: sync' });

			expect(response.status).toBe(400);
			expect(response.body).toEqual({
				message: "request/body must have required property 'fileNames'",
			});
		});

		it('should return 400 when commitMessage is missing', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const response = await testServer
				.publicApiAgentFor(owner)
				.post(pushUrl)
				.send({ fileNames: [{ id: 'wf-1', type: 'workflow' }] });

			expect(response.status).toBe(400);
			expect(response.body).toEqual({
				message: "request/body must have required property 'commitMessage'",
			});
		});

		it('should return 200 with the push envelope and pass only (id, type) selectors through', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const statusResult = [sourceControlledFileFixture('wf-1', { pushed: true })];
			const pushSpy = vi
				.spyOn(Container.get(SourceControlService), 'pushWorkfolder')
				.mockResolvedValue({ statusCode: 200, pushResult: undefined, statusResult });

			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ data: statusResult });
			expect(pushSpy).toHaveBeenCalledWith(
				expect.objectContaining({ id: owner.id }),
				{
					commitMessage: 'chore: sync',
					fileNames: [{ id: 'wf-1', type: 'workflow' }],
					force: undefined,
				},
				'other',
			);
		});

		it('should return 409 with the conflicting files when unforced conflicts exist', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const statusResult = [sourceControlledFileFixture('wf-1', { conflict: true })];
			vi.spyOn(Container.get(SourceControlService), 'pushWorkfolder').mockResolvedValue({
				statusCode: 409,
				pushResult: undefined,
				statusResult,
			});

			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(409);
			expect(response.body).toEqual({
				message: expect.stringContaining('conflicting files'),
				conflicts: statusResult,
			});
		});

		it('should only list the conflicting files, not the whole selection, on 409', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const conflictingFile = sourceControlledFileFixture('wf-1', { conflict: true });
			const cleanFile = sourceControlledFileFixture('wf-2', { conflict: false });
			vi.spyOn(Container.get(SourceControlService), 'pushWorkfolder').mockResolvedValue({
				statusCode: 409,
				pushResult: undefined,
				statusResult: [conflictingFile, cleanFile],
			});

			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(409);
			expect(response.body).toEqual({
				message: expect.stringContaining('conflicting files'),
				conflicts: [conflictingFile],
			});
		});

		it('should return 200 when force is true even with conflicts', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			const statusResult = [sourceControlledFileFixture('wf-1', { pushed: true })];
			const pushSpy = vi
				.spyOn(Container.get(SourceControlService), 'pushWorkfolder')
				.mockResolvedValue({ statusCode: 200, pushResult: undefined, statusResult });

			const response = await testServer
				.publicApiAgentFor(owner)
				.post(pushUrl)
				.send({ ...validBody, force: true });

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ data: statusResult });
			expect(pushSpy).toHaveBeenCalledWith(
				expect.objectContaining({ id: owner.id }),
				expect.objectContaining({ force: true }),
				'other',
			);
		});

		it('should return 409 with a pull-first message when the remote has unpulled commits', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			vi.spyOn(Container.get(SourceControlService), 'pushWorkfolder').mockRejectedValue(
				new SourceControlRemoteAheadError(),
			);

			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(409);
			expect(response.body).toEqual({
				message: expect.stringContaining('Pull the changes first'),
			});
		});

		it('should return 400 when pushing onto a read-only branch', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			vi.spyOn(Container.get(SourceControlService), 'pushWorkfolder').mockRejectedValue(
				new BadRequestError('Cannot push onto read-only branch.'),
			);

			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(400);
			expect(response.body).toEqual({ message: 'Cannot push onto read-only branch.' });
		});

		it('should return 403 when pushing an unauthorized file', async () => {
			testServer.license.enable('feat:sourceControl');
			mockConnected();

			vi.spyOn(Container.get(SourceControlService), 'pushWorkfolder').mockRejectedValue(
				new ForbiddenError('You are not allowed to push these changes'),
			);

			const response = await testServer.publicApiAgentFor(owner).post(pushUrl).send(validBody);

			expect(response.status).toBe(403);
			expect(response.body).toEqual({ message: 'You are not allowed to push these changes' });
		});
	});
});
