import type { KnowledgeCollectionDto } from '@n8n/api-types';
import type { TelemetryProxy } from '@n8n/backend-services';
import { ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeCollectionCatalogService } from '../knowledge-collection-catalog.service';
import { KnowledgeCollectionsController } from '../knowledge-collections.controller';

const user = { id: 'user-1' };
const req = { user } as never;
const projectId = 'project-1';
const collectionId = 'collection-1';

function makeController() {
	const catalogService = mock<KnowledgeCollectionCatalogService>();
	const telemetry = mock<TelemetryProxy>();
	return {
		controller: new KnowledgeCollectionsController(catalogService, telemetry),
		catalogService,
		telemetry,
	};
}

describe('KnowledgeCollectionsController save failures', () => {
	it('returns the created collection and tracks nothing', async () => {
		const { controller, catalogService, telemetry } = makeController();
		const created = mock<KnowledgeCollectionDto>();
		catalogService.create.mockResolvedValue(created);

		await expect(
			controller.create(req, undefined as never, projectId, { name: 'A', description: 'B' }),
		).resolves.toBe(created);

		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('tracks a name conflict on create and rethrows it', async () => {
		const { controller, catalogService, telemetry } = makeController();
		const error = new ConflictError('taken');
		catalogService.create.mockRejectedValue(error);

		await expect(
			controller.create(req, undefined as never, projectId, { name: 'A', description: 'B' }),
		).rejects.toBe(error);

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_FAILED_SAVING_KNOWLEDGE_COLLECTION,
			{ action: 'create', reason: 'name_exists', project_id: projectId, user_id: user.id },
		);
	});

	it('tracks a name conflict on update and rethrows it', async () => {
		const { controller, catalogService, telemetry } = makeController();
		const error = new ConflictError('taken');
		catalogService.update.mockRejectedValue(error);

		await expect(
			controller.update(req, undefined as never, projectId, collectionId, { name: 'A' }),
		).rejects.toBe(error);

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_FAILED_SAVING_KNOWLEDGE_COLLECTION,
			{ action: 'update', reason: 'name_exists', project_id: projectId, user_id: user.id },
		);
	});

	it('tracks an unknown reason for another error', async () => {
		const { controller, catalogService, telemetry } = makeController();
		catalogService.create.mockRejectedValue(new Error('database down'));

		await expect(
			controller.create(req, undefined as never, projectId, { name: 'A', description: 'B' }),
		).rejects.toThrow('database down');

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.AGENTS.USER_FAILED_SAVING_KNOWLEDGE_COLLECTION,
			expect.objectContaining({ action: 'create', reason: 'unknown' }),
		);
	});

	it.each([new NotFoundError('missing'), new ForbiddenError('no access')])(
		'tracks nothing for %s',
		async (error) => {
			const { controller, catalogService, telemetry } = makeController();
			catalogService.update.mockRejectedValue(error);

			await expect(
				controller.update(req, undefined as never, projectId, collectionId, { name: 'A' }),
			).rejects.toBe(error);

			expect(telemetry.track).not.toHaveBeenCalled();
		},
	);
});
