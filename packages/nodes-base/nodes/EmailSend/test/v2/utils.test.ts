import type { NodeEgressFilter } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { configureTransport } from '../../v2/utils';

const { createTransport } = vi.hoisted(() => ({
	createTransport: vi.fn(),
}));

vi.mock('nodemailer', () => ({
	createTransport,
}));

describe('EmailSend transport configuration', () => {
	it('should apply content access restrictions to the transport', () => {
		configureTransport(
			{
				host: 'smtp.example.com',
				port: 587,
				secure: false,
			},
			{},
			mock<NodeEgressFilter>(),
		);

		expect(createTransport).toHaveBeenCalledWith(
			expect.objectContaining({
				host: 'smtp.example.com',
				port: 587,
				secure: false,
			}),
			{
				disableFileAccess: true,
				disableUrlAccess: true,
			},
		);
	});
});
