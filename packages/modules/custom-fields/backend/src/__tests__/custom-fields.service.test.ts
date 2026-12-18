import type { EventService } from '@n8n/backend-services';
import type { CustomFieldDefinition, OperationContext, TransactionRunner } from '@n8n/db';
import { ConflictError } from '@n8n/errors';
import { QueryFailedError } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { CustomFieldsService } from '../custom-fields.service';
import type { CustomFieldDefinitionRepository } from '../custom-field-definition.repository';
import type { CustomFieldOptionRepository } from '../custom-field-option.repository';

// A real database cannot make these failures on demand. The integration tests cover the rest.
describe('CustomFieldsService', () => {
	const definitions = mock<CustomFieldDefinitionRepository>();
	const options = mock<CustomFieldOptionRepository>();
	const transactionRunner = mock<TransactionRunner>();
	const service = new CustomFieldsService(
		definitions,
		options,
		transactionRunner,
		mock<EventService>(),
	);

	beforeEach(() => {
		vi.resetAllMocks();
		transactionRunner.run.mockImplementation(async (_ctx, fn) => await fn({} as OperationContext));
	});

	it('refuses with ConflictError when a create at the same time inserts the key first', async () => {
		definitions.countAll.mockResolvedValue(0);
		definitions.existsByKey.mockResolvedValue(false);
		definitions.insertRow.mockRejectedValue(
			new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate'), { code: '23505' })),
		);

		await expect(
			service.create(
				{ id: 'user-1' },
				{ key: 'team', label: 'Team', type: 'user', required: false, appliesTo: ['workflow'] },
				{},
			),
		).rejects.toThrow(ConflictError);
	});

	it('refuses with ConflictError when an update at the same time adds the same option label', async () => {
		definitions.findByIdWithOptions.mockResolvedValue({
			id: 'def-1',
			type: 'single-select',
			options: [],
		} as unknown as Awaited<ReturnType<CustomFieldDefinitionRepository['findByIdWithOptions']>>);
		options.findMaxPosition.mockResolvedValue(-1);
		options.insertRows.mockRejectedValue(
			new QueryFailedError('INSERT', [], Object.assign(new Error('duplicate'), { code: '23505' })),
		);

		await expect(
			service.update({ id: 'user-1' }, 'def-1', { options: [{ label: 'Legal' }] }, {}),
		).rejects.toThrow(ConflictError);
	});

	it('throws when the insert of a missing option fails without an error', async () => {
		definitions.findById.mockResolvedValue({
			id: 'def-1',
			type: 'single-select',
		} as CustomFieldDefinition);
		options.findByDefinitionIdAndLabelKeys.mockResolvedValue([]);
		options.findMaxPosition.mockResolvedValue(-1);

		await expect(service.findOrCreateOptions('def-1', ['Legal'], {})).rejects.toThrow(
			'Could not create the options of the custom field',
		);
	});
});
