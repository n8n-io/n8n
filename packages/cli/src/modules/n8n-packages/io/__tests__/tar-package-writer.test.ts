import { streamToBuffer, unpackTar } from '../../__tests__/utils/tar-support';
import { TarPackageWriter } from '../tar/tar-package-writer';

describe('TarPackageWriter', () => {
	it('keeps the files present at finalize, including a large file between two small files', async () => {
		const writer = new TarPackageWriter();
		const large = Buffer.alloc(256 * 1024 + 1, 'a');
		writer.writeFile('manifest.json', '{}');
		writer.writeFile('workflows/a/workflow.json', large);
		writer.writeFile('workflows/a/workflow-metadata.json', '{"versionId":"v1"}');

		const stream = writer.finalize();
		writer.writeFile('manifest.json', '{"changed":true}');
		writer.writeFile('later.json', '{}');

		const entries = await unpackTar(await streamToBuffer(stream));
		expect(entries.map(({ name }) => name)).toEqual([
			'manifest.json',
			'workflows/a/workflow.json',
			'workflows/a/workflow-metadata.json',
		]);
		expect(entries[0].content.toString()).toBe('{}');
		expect(entries[1].content.equals(large)).toBe(true);
		expect(entries[2].content.toString()).toBe('{"versionId":"v1"}');
	});

	it('emits manifest.json as the first entry regardless of write order', async () => {
		const writer = new TarPackageWriter();

		writer.writeDirectory('workflows/wf-abc');
		writer.writeFile('workflows/wf-abc/workflow.json', '{"id":"abc"}');
		writer.writeFile('manifest.json', '{"packageFormatVersion":"1"}');

		const buffer = await streamToBuffer(writer.finalize());
		const entries = await unpackTar(buffer);

		expect(entries[0].name).toBe('manifest.json');
		expect(JSON.parse(entries[0].content.toString())).toEqual({ packageFormatVersion: '1' });
	});

	it('uses a fixed epoch mtime so packages are byte-identical for the same input', async () => {
		const build = async () => {
			const writer = new TarPackageWriter();
			writer.writeFile('manifest.json', '{}');
			writer.writeDirectory('workflows/x');
			writer.writeFile('workflows/x/workflow.json', '{"id":"x"}');
			return await streamToBuffer(writer.finalize());
		};

		const first = await build();
		// Wait a tick so any wall-clock-derived mtime would differ between runs.
		await new Promise((r) => setTimeout(r, 5));
		const second = await build();

		expect(first.equals(second)).toBe(true);
		// RFC 1952: OS 255 makes the gzip header independent of the host.
		expect(first[9]).toBe(255);

		const entries = await unpackTar(first);
		for (const entry of entries) {
			expect(entry.mtime?.getTime()).toBe(0);
		}
	});

	it('normalises leading "./" entry paths', async () => {
		const writer = new TarPackageWriter();
		writer.writeFile('manifest.json', '{}');
		writer.writeFile('./workflows/wf/workflow.json', '{}');
		writer.writeDirectory('./workflows/wf');

		const buffer = await streamToBuffer(writer.finalize());
		const entries = await unpackTar(buffer);
		const names = entries.map((e) => e.name);

		expect(names).toEqual(
			expect.arrayContaining(['manifest.json', 'workflows/wf/workflow.json', 'workflows/wf/']),
		);
		expect(names.every((n) => !n.startsWith('./'))).toBe(true);
	});
});
