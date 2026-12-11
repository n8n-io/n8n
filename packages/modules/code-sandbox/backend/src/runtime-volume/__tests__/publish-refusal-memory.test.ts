import { SandboxServiceError } from '@n8n/sandbox-client';

import { isPublishRefusal } from '../publish-refusal-memory';

describe('isPublishRefusal', () => {
	it.each([400, 409, 413, 499])('is true for the client error status %i', (status) => {
		expect(isPublishRefusal(new SandboxServiceError('refused', status))).toBe(true);
	});

	it.each([0, 399, 500, 503])('is false for the status %i', (status) => {
		expect(isPublishRefusal(new SandboxServiceError('failed', status))).toBe(false);
	});

	it('is false when the service limits the request rate', () => {
		expect(isPublishRefusal(new SandboxServiceError('limited', 429))).toBe(false);
	});

	it('is false when another publish of the volume is in progress', () => {
		const error = new SandboxServiceError('busy', 409, undefined, 'publish_in_progress');

		expect(isPublishRefusal(error)).toBe(false);
	});

	it('is false for an error that is not from the sandbox service', () => {
		expect(isPublishRefusal(Object.assign(new Error('failed'), { status: 409 }))).toBe(false);
	});
});
