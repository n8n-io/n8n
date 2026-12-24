import { afterEach, describe, expect, it, vi } from 'vitest';

import { isMicrosoftAdminUrl } from './constants';
import { useTeamsFileAccessMenu } from './useTeamsFileAccessMenu';

const copy = vi.fn();
vi.mock('@n8n/composables/useClipboard', () => ({ useClipboard: () => ({ copy }) }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showMessage: vi.fn() }) }));

const CONSENT_URL = 'https://login.microsoftonline.com/tenant-1/adminconsent?client_id=app-1';
const ENTRA_URL = 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps';

const OTHER_URLS = [
	'mailto:admin@example.com',
	'data:text/html,hello',
	'http://login.microsoftonline.com/tenant-1/adminconsent',
	'https://example.com/adminconsent',
	'https://login.microsoftonline.com.example.com/adminconsent',
	'https://login.microsoftonline.com@example.com/adminconsent',
	'/projects/p/agents/a',
	'not a url',
];

describe('isMicrosoftAdminUrl', () => {
	it.each([CONSENT_URL, ENTRA_URL])('accepts %s', (url) => {
		expect(isMicrosoftAdminUrl(url)).toBe(true);
	});

	it.each(OTHER_URLS)('rejects %s', (url) => {
		expect(isMicrosoftAdminUrl(url)).toBe(false);
	});
});

describe('useTeamsFileAccessMenu', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		copy.mockReset();
	});

	it('opens a Microsoft approval link in a new tab', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const { onSelect } = useTeamsFileAccessMenu({ url: CONSENT_URL, organization: '' });

		await onSelect('approve');

		expect(open).toHaveBeenCalledWith(CONSENT_URL, '_blank', 'noopener');
	});

	it('copies a Microsoft approval link', async () => {
		const { onSelect } = useTeamsFileAccessMenu({ url: ENTRA_URL, organization: '' });

		await onSelect('copy');

		expect(copy).toHaveBeenCalledWith(ENTRA_URL);
	});

	it.each(OTHER_URLS)('does not open or copy %s', async (url) => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const { onSelect } = useTeamsFileAccessMenu({ url, organization: '', openInPlace: true });

		await onSelect('approve');
		await onSelect('copy');

		expect(open).not.toHaveBeenCalled();
		expect(copy).not.toHaveBeenCalled();
	});
});
