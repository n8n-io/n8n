/**
 * An in-memory fake of the Origin Private File System, enough for wa-sqlite's
 * `AccessHandlePoolVFS`. A sync access handle is exclusive, as in the browser: a second
 * `createSyncAccessHandle` on the same file throws `NoModificationAllowedError`.
 */

function busyError(name: string) {
	return new DOMException('The file is in use', name);
}

function bytesOf(view: ArrayBufferView) {
	return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

export class FakeFile {
	data = new Uint8Array(0);
	locked = false;
	/** The error a held file throws. Chromium throws `NoModificationAllowedError`, Safari `InvalidStateError`. */
	busyErrorName = 'NoModificationAllowedError';
}

class FakeSyncAccessHandle {
	private closed = false;

	constructor(private readonly file: FakeFile) {}

	read(view: ArrayBufferView, { at = 0 } = {}) {
		const chunk = this.file.data.subarray(at, at + view.byteLength);
		bytesOf(view).set(chunk);
		return chunk.length;
	}

	write(view: ArrayBufferView, { at = 0 } = {}) {
		const bytes = bytesOf(view);
		if (at + bytes.length > this.file.data.length) this.truncate(at + bytes.length);
		this.file.data.set(bytes, at);
		return bytes.length;
	}

	getSize() {
		return this.file.data.length;
	}

	truncate(size: number) {
		const data = new Uint8Array(size);
		data.set(this.file.data.subarray(0, size));
		this.file.data = data;
	}

	flush() {}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.file.locked = false;
	}
}

export class FakeFileHandle {
	readonly kind = 'file';

	constructor(readonly file: FakeFile) {}

	async createSyncAccessHandle() {
		if (this.file.locked) throw busyError(this.file.busyErrorName);
		this.file.locked = true;
		return new FakeSyncAccessHandle(this.file);
	}
}

export class FakeDirectoryHandle {
	readonly kind = 'directory';
	readonly children = new Map<string, FakeFileHandle | FakeDirectoryHandle>();

	async getDirectoryHandle(name: string, { create = false } = {}) {
		let child = this.children.get(name);
		if (!child && create) {
			child = new FakeDirectoryHandle();
			this.children.set(name, child);
		}
		if (!(child instanceof FakeDirectoryHandle)) throw new DOMException(name, 'NotFoundError');
		return child;
	}

	async getFileHandle(name: string, { create = false } = {}) {
		let child = this.children.get(name);
		if (!child && create) {
			child = new FakeFileHandle(new FakeFile());
			this.children.set(name, child);
		}
		if (!(child instanceof FakeFileHandle)) throw new DOMException(name, 'NotFoundError');
		return child;
	}

	async removeEntry(name: string) {
		const child = this.children.get(name);
		if (child && this.isLocked(child)) throw busyError('NoModificationAllowedError');
		this.children.delete(name);
	}

	files(): FakeFile[] {
		return [...this.children.values()].flatMap((child) =>
			child instanceof FakeFileHandle ? [child.file] : child.files(),
		);
	}

	async *entries() {
		yield* this.children.entries();
	}

	[Symbol.asyncIterator]() {
		return this.entries();
	}

	private isLocked(child: FakeFileHandle | FakeDirectoryHandle) {
		return child instanceof FakeFileHandle
			? child.file.locked
			: child.files().some((file) => file.locked);
	}
}
