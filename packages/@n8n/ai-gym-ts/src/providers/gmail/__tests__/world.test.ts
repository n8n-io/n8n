import type { ServiceContext } from '../../../core/service';
import { TenantStore } from '../../../core/store';
import { CapacityExceededError } from '../../../core/tenant';
import { completeHeaders, fromRaw, readPart, snippetOf, toRaw } from '../mime';
import { EMAIL, gmailSeedRecords, KIND, labelId, messageId, putAll } from '../world';

const contextOf = (store: TenantStore) => ({ store }) as unknown as ServiceContext;

describe('Gmail world', () => {
	it('seeds one mailbox at the first history ID of the reference Gym', () => {
		expect(gmailSeedRecords()).toEqual([
			[KIND.mailbox, EMAIL, { email: EMAIL, history: 1000, seq: 1, messages: 0, threads: 0 }],
		]);
	});

	it('derives message and label IDs as the reference Gym does', () => {
		expect(messageId(EMAIL, 1)).toBe('0faedbc3ceb07f962bf66233f3005b8e');
		expect(messageId(EMAIL, 2)).toBe('579bc3a6016df24c50d4b111446cf86a');
		expect(labelId('Reports')).toBe('Label_yqKKQRhV');
	});

	it('writes all records or none when the tenant is full', () => {
		const store = new TenantStore(2);
		store.put(KIND.mailbox, EMAIL, { history: 1000 });
		expect(() =>
			putAll(contextOf(store), [
				[KIND.mailbox, EMAIL, { history: 1001 }],
				[KIND.message, 'a', { id: 'a' }],
				[KIND.thread, 'a', { id: 'a' }],
			]),
		).toThrow(CapacityExceededError);
		expect(store.get(KIND.mailbox, EMAIL)).toEqual({ history: 1000 });
		expect(store.get(KIND.message, 'a')).toBeUndefined();
		expect(store.size).toBe(1);
	});
});

describe('Gmail MIME', () => {
	it('keeps the bytes of a message through base64url', () => {
		const message = 'Subject: CafÃ©\r\n\r\nbody';
		expect(fromRaw(toRaw(message))).toBe(message);
	});

	it('reads folded and encoded headers', () => {
		const part = readPart(
			'Content-Type: text/plain;\r\n charset=utf-8\r\nSubject: =?UTF-8?B?Q2Fmw6k=?= menu\r\n\r\nHi',
		);
		expect(part.headers).toEqual([
			{ name: 'Content-Type', value: 'text/plain; charset=utf-8' },
			{ name: 'Subject', value: 'Café menu' },
		]);
		expect(part.body).toBe('Hi');
	});

	it('joins adjacent encoded words without the space between them', () => {
		const head = 'Subject: =?UTF-8?Q?Caf=C3?=\r\n =?UTF-8?Q?=A9_menu?= =?UTF-8?B?IQ==?= ok';
		expect(readPart(`${head}\r\n\r\n`).headers).toEqual([
			{ name: 'Subject', value: 'Café menu! ok' },
		]);
	});

	it('makes the snippet from the text, or from the HTML without tags, escaped once', () => {
		expect(snippetOf('Subject: x\r\n\r\n  Hello\r\n\r\n  "you"  ')).toBe('Hello &quot;you&quot;');
		const html = 'Content-Type: text/html\r\n\r\n<style>p{}</style><p>A &amp; B</p><div>C</div>';
		expect(snippetOf(html)).toBe('A &amp; B C');
		expect(snippetOf(`Subject: x\r\n\r\n${'a'.repeat(300)}`)).toHaveLength(200);
	});

	it('adds From, Message-ID and Date only when a message lacks them', () => {
		const now = Date.UTC(2026, 11, 16, 18, 48, 5);
		expect(completeHeaders('To: a@b.test\r\nFrom: \r\n\r\nHi', EMAIL, now)).toBe(
			`To: a@b.test\r\nFrom: <${EMAIL}>\r\nMessage-ID: <${now}.sim@${EMAIL}>\r\nDate: Wed, 16 Dec 2026 18:48:05 +0000\r\n\r\nHi`,
		);
		const full = 'From: a@b.test\r\nMessage-ID: <x@y>\r\nDate: Tue, 15 Dec 2026\r\n\r\nHi';
		expect(completeHeaders(full, EMAIL, now)).toBe(full);
	});
});
