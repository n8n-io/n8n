import type { Project } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { ProjectSerializer } from '../project.serializer';

describe('ProjectSerializer', () => {
	const serializer = new ProjectSerializer();

	const baseProject = mock<Project>({
		id: '550e8400-e29b-41d4-a716-446655440000',
		name: 'billing',
		type: 'team',
		description: null,
		icon: null,
		customTelemetryTags: [],
	});

	it('should serialize a project with only id and name when no optional fields', () => {
		const result = serializer.serialize(baseProject);

		expect(result).toEqual({
			id: '550e8400-e29b-41d4-a716-446655440000',
			name: 'billing',
		});
	});

	it('should include description, icon and customTelemetryTags when set', () => {
		const optionalFields = {
			description: 'Billing project',
			icon: { type: 'emoji' as const, value: 'receipt' },
			customTelemetryTags: [
				{ key: 'team', value: 'ligo' },
				{ key: 'env', value: 'prod' },
			],
		};
		const result = serializer.serialize({ ...baseProject, ...optionalFields } as Project);

		expect(result).toEqual({
			id: '550e8400-e29b-41d4-a716-446655440000',
			name: 'billing',
			...optionalFields,
		});
	});
});
