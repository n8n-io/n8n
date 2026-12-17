import type { Message } from 'chat';

import { BotMessageSettler, withEditedContent } from '../bot-message-settler';

function botMessage(
	text: string,
	id = '1719000999.000100',
	threadId = 'slack:C1:1719000000.000100',
) {
	return { id, threadId, text } as Message;
}

describe('BotMessageSettler', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('releases a message that is never edited after the quiet window', async () => {
		const settler = new BotMessageSettler(4_000);
		const posted = botMessage('Done.');
		let result: Message | undefined;
		void settler.settle(posted).then((m) => (result = m));

		await vi.advanceTimersByTimeAsync(3_999);
		expect(result).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(result).toBe(posted);
	});

	it('waits for the edits to stop and releases the last version', async () => {
		const settler = new BotMessageSettler(4_000);
		let result: Message | undefined;
		void settler.settle(botMessage('Pulled')).then((m) => (result = m));

		await vi.advanceTimersByTimeAsync(1_500);
		settler.update(botMessage('Pulled the Q3'));
		await vi.advanceTimersByTimeAsync(3_000);
		const final = botMessage('Pulled the Q3 campaign numbers: CTR is up 12%.');
		settler.update(final);
		await vi.advanceTimersByTimeAsync(3_999);
		expect(result).toBeUndefined();

		await vi.advanceTimersByTimeAsync(1);
		expect(result).toBe(final);
	});

	it('releases a message that keeps changing once the hold limit is reached', async () => {
		const settler = new BotMessageSettler(4_000, 10_000);
		let result: Message | undefined;
		void settler.settle(botMessage('a')).then((m) => (result = m));

		for (let i = 0; i < 5; i++) {
			await vi.advanceTimersByTimeAsync(1_500);
			settler.update(botMessage(`a${i}`));
		}
		await vi.advanceTimersByTimeAsync(2_499);
		expect(result).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(result?.text).toBe('a4');
	});

	it('keeps messages apart by thread and message id, and ignores edits to messages it does not hold', async () => {
		const settler = new BotMessageSettler(4_000);
		const results: Array<string | undefined> = [];
		void settler.settle(botMessage('first', 'ts-1')).then((m) => results.push(m?.text));
		void settler
			.settle(botMessage('other thread', 'ts-1', 'slack:C1:other'))
			.then((m) => results.push(m?.text));

		settler.update(botMessage('first, edited', 'ts-1'));
		settler.update(botMessage('never held', 'ts-2'));
		await vi.advanceTimersByTimeAsync(4_000);

		expect(results.sort()).toEqual(['first, edited', 'other thread']);
	});

	it('answers a bot that never stops editing after 60 seconds by default', async () => {
		const settler = new BotMessageSettler(4_000);
		let result: Message | undefined;
		void settler.settle(botMessage('tick 0')).then((m) => (result = m));

		for (let i = 1; i <= 39; i++) {
			await vi.advanceTimersByTimeAsync(1_500);
			settler.update(botMessage(`tick ${i}`));
		}
		await vi.advanceTimersByTimeAsync(1_499);
		expect(result).toBeUndefined();

		await vi.advanceTimersByTimeAsync(1);
		expect(result?.text).toBe('tick 39');
	});

	it('drops held messages and stops its timers when disposed', async () => {
		const settler = new BotMessageSettler(4_000);
		const settled = settler.settle(botMessage('Pulled'));

		settler.dispose();

		await expect(settled).resolves.toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('drops messages that arrive after it was disposed', async () => {
		const settler = new BotMessageSettler(4_000);
		settler.dispose();

		await expect(settler.settle(botMessage('Pulled'))).resolves.toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('answers at once when it already holds the most messages it may', async () => {
		const settler = new BotMessageSettler(4_000, 60_000, 2);
		void settler.settle(botMessage('a', 'ts-1'));
		void settler.settle(botMessage('b', 'ts-2'));
		const overflow = botMessage('c', 'ts-3');

		await expect(settler.settle(overflow)).resolves.toBe(overflow);
		expect(vi.getTimerCount()).toBe(2);
	});

	it('gives a message delivered twice one shared result', async () => {
		const settler = new BotMessageSettler(4_000);
		const first = settler.settle(botMessage('Pulled'));
		const second = settler.settle(botMessage('Pulled'));
		const final = botMessage('Pulled the numbers.');
		settler.update(final);
		await vi.advanceTimersByTimeAsync(4_000);

		await expect(first).resolves.toBe(final);
		await expect(second).resolves.toBe(final);
	});
});

describe('withEditedContent', () => {
	it('takes only the content from the edit and keeps everything else from the first post', () => {
		const attachments = [{ type: 'file', name: 'report.csv' }];
		const first = {
			id: 'ts-1',
			threadId: 'slack:C1:1.2',
			text: 'Pulled',
			formatted: { type: 'root', children: [] },
			links: [],
			isMention: true,
			author: { userId: 'U_OTHER', isBot: true, isMe: false },
			attachments,
			raw: {
				ts: 'ts-1',
				channel: 'C1',
				channel_type: 'channel',
				thread_ts: '1.2',
				n8nWorkspaceId: 'T1',
				text: 'Pulled',
			},
		} as unknown as Message;
		const formatted = { type: 'root', children: [{ type: 'paragraph', children: [] }] };
		const links = [{ url: 'https://example.com' }];
		const edited = {
			id: 'ts-1',
			threadId: 'slack:C1:1.2',
			text: 'Pulled the numbers.',
			formatted,
			links,
			attachments: [],
			author: { userId: 'U_OTHER', isBot: true, isMe: false },
			raw: {
				ts: 'ts-1',
				channel: 'C1',
				text: 'Pulled the numbers.',
				blocks: [{ type: 'markdown', text: 'Pulled the numbers.' }],
				edited: { ts: 'ts-2' },
			},
		} as unknown as Message;

		const result = withEditedContent(first, edited);

		expect(result).toBe(first);
		expect(result).toMatchObject({
			text: 'Pulled the numbers.',
			formatted,
			links,
			isMention: true,
			attachments,
			raw: {
				ts: 'ts-1',
				channel: 'C1',
				channel_type: 'channel',
				thread_ts: '1.2',
				n8nWorkspaceId: 'T1',
				text: 'Pulled the numbers.',
				blocks: [{ type: 'markdown', text: 'Pulled the numbers.' }],
				edited: { ts: 'ts-2' },
			},
		});
	});
});
