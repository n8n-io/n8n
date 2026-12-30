import type { SourceControlledFile } from '@n8n/api-types';

import { ConflictError, NotFoundError, UnexpectedError, UserError } from '@n8n/errors';

import { classifyRestError } from '../rest-error-classifier';
import { AiPreferenceScopeFullError } from '../response-errors/ai-preference-scope-full.error';
import { serializeInternalRestError, serializePublicApiError } from '../rest-error-response';

describe('rest-error-response', () => {
	it('returns completed Preference and Skill results without saved content or unrelated metadata', () => {
		const preference = {
			id: '09c33210-d8be-43a8-859f-1fec0501c035',
			scope: 'instance',
			status: 'created',
		};
		const skill = {
			skillId: 'guide',
			name: 'Guide',
			projectId: null,
			status: 'created',
			followingAgentCount: 0,
		};
		const counts = {
			preferences: { created: 1, updated: 0, removed: 0, skipped: 0 },
			skills: { created: 1, updated: 0, deleted: 0, skipped: 0, unchanged: 0 },
		};
		const descriptor = classifyRestError(
			new ConflictError('Import stopped', undefined, {
				preferences: [{ ...preference, content: 'Private content' }],
				skills: [{ ...skill, content: 'Private content' }],
				counts: { ...counts, internal: 'Private metadata' },
				internal: 'Private metadata',
			}),
		);
		expect(serializePublicApiError(descriptor)).toEqual({
			status: 409,
			body: { message: 'Import stopped', preferences: [preference], skills: [skill], counts },
		});
	});

	it('serializes a ResponseError with a minimal public message', () => {
		const descriptor = classifyRestError(new NotFoundError('x'));
		expect(serializePublicApiError(descriptor)).toEqual({
			status: 404,
			body: { message: 'x' },
		});
	});

	it('serializes a ResponseError with its code for internal requests', () => {
		const descriptor = classifyRestError(new NotFoundError('x'));
		expect(serializeInternalRestError(descriptor)).toEqual({
			status: 404,
			body: {
				code: 404,
				message: 'x',
			},
		});
	});

	it('serializes source control conflicts in both response formats', () => {
		const conflicts: SourceControlledFile[] = [
			{
				file: 'workflows/wf-1.json',
				id: 'wf-1',
				name: 'My workflow',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: true,
				updatedAt: '2024-01-01T00:00:00.000Z',
			},
		];
		const descriptor = classifyRestError(
			new ConflictError(
				'Push blocked by conflicting files. Pass `force: true` to push anyway.',
				undefined,
				{ conflicts },
			),
		);

		expect(serializePublicApiError(descriptor)).toEqual({
			status: 409,
			body: {
				message: expect.stringContaining('conflicting files'),
				conflicts,
			},
		});
		expect(serializeInternalRestError(descriptor)).toEqual({
			status: 409,
			body: {
				code: 409,
				message: expect.stringContaining('conflicting files'),
				meta: { conflicts },
			},
		});
	});

	it('returns the result of a stopped Apply without other metadata', () => {
		const result = {
			status: 'source-changed',
			environmentId: 'env1',
			git: { branchName: 'main', commitSha: 'a'.repeat(40) },
		};
		const code = 'promotions-not-completed';
		const descriptor = classifyRestError(
			new ConflictError('Nothing was applied', undefined, {
				code,
				result: { ...result, internal: 'Private metadata' },
				internal: 'Private metadata',
			}),
		);

		expect(serializePublicApiError(descriptor)).toEqual({
			status: 409,
			body: { message: 'Nothing was applied', meta: { code, result } },
		});
	});

	it('leaves internal-only meta out of both response formats', () => {
		const error = new AiPreferenceScopeFullError('user', { limit: 50, actual: 50 });
		const descriptor = classifyRestError(error);

		expect(serializeInternalRestError(descriptor)).toEqual({
			status: 400,
			body: { code: 400, message: 'A user cannot hold more than 50 preferences' },
		});
		expect(serializePublicApiError(descriptor)).toEqual({
			status: 400,
			body: { message: 'A user cannot hold more than 50 preferences' },
		});
		expect(error.meta).toEqual({ limit: 50, actual: 50 });
	});

	it('exposes validated Skill import results without other metadata', () => {
		const skills = [
			{
				skillId: 's',
				name: 'Guide',
				projectId: null,
				status: 'created',
				followingAgentCount: 0,
			},
		];
		const counts = { skills: { created: 1, updated: 0, skipped: 0, unchanged: 0, deleted: 0 } };
		const descriptor = classifyRestError(
			new ConflictError('Import failed', undefined, { skills, counts, privateData: 'secret' }),
		);
		expect(serializePublicApiError(descriptor)).toEqual({
			status: 409,
			body: { message: 'Import failed', skills, counts },
		});
		const invalid = classifyRestError(
			new ConflictError('Import failed', undefined, { skills: 'secret', counts }),
		);
		expect(serializePublicApiError(invalid).body).toEqual({ message: 'Import failed' });
	});

	it('maps UserError to 400', () => {
		const descriptor = classifyRestError(new UserError('bad input'));
		expect(serializePublicApiError(descriptor)).toEqual({
			status: 400,
			body: { message: 'bad input' },
		});
		expect(serializeInternalRestError(descriptor)).toEqual({
			status: 400,
			body: { code: 0, message: 'bad input' },
		});
	});

	it('sanitizes UnexpectedError for public responses', () => {
		const descriptor = classifyRestError(new UnexpectedError('secret'));
		expect(serializePublicApiError(descriptor)).toEqual({
			status: 500,
			body: { message: 'Internal server error' },
		});
		expect(serializeInternalRestError(descriptor)).toEqual({
			status: 500,
			body: { code: 0, message: 'secret' },
		});
	});
});
