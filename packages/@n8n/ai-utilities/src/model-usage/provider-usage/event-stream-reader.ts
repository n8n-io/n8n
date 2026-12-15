import type { StreamUsage } from './stream-events';
import { parseRecord } from './text-readers';
import { MAX_BUFFERED_SIZE, type BodyReader } from './types';

/** An AWS event stream frame starts with 12 bytes: its length, its header length and a checksum. */
const FRAME_PRELUDE_BYTES = 12;

/** Each frame ends with a checksum of the frame. */
const FRAME_CHECKSUM_BYTES = 4;

/** The JSON payload of one frame. An InvokeModel stream wraps the model's own event in base64. */
function eventOfFramePayload(payload: Buffer) {
	const frame = parseRecord(payload.toString('utf8'));
	if (!frame || typeof frame.bytes !== 'string') return frame;
	return parseRecord(Buffer.from(frame.bytes, 'base64').toString('utf8'));
}

/**
 * Reads an AWS event stream (`application/vnd.amazon.eventstream`), the binary stream of AWS
 * Bedrock. It reads only the JSON payload of each frame, so it skips the headers and does not
 * check the checksums. It keeps the chunks of at most one frame of `MAX_BUFFERED_SIZE` bytes, and
 * joins them once the frame is complete. A larger frame, such as an image, is skipped, and the
 * frames after it are still read. A malformed frame stops the reading; the usage read before it
 * is kept.
 */
export function createEventStreamReader(stream: StreamUsage): BodyReader {
	let chunks: Buffer[] = [];
	let bufferedBytes = 0;
	let bytesToSkip = 0;
	let malformed = false;

	/** The buffered bytes as one Buffer. Joins them only when they are in more than one chunk. */
	const buffered = () => {
		if (chunks.length > 1) chunks = [Buffer.concat(chunks, bufferedBytes)];
		return chunks[0] ?? Buffer.alloc(0);
	};

	const drop = (bytes: number) => {
		const rest = buffered().subarray(bytes);
		chunks = rest.length ? [rest] : [];
		bufferedBytes = rest.length;
	};

	const readFrames = () => {
		while (bufferedBytes >= FRAME_PRELUDE_BYTES) {
			const prelude = chunks[0].length >= FRAME_PRELUDE_BYTES ? chunks[0] : buffered();
			const frameBytes = prelude.readUInt32BE(0);
			const headerBytes = prelude.readUInt32BE(4);
			if (frameBytes < FRAME_PRELUDE_BYTES + headerBytes + FRAME_CHECKSUM_BYTES) {
				malformed = true;
				chunks = [];
				return;
			}
			if (frameBytes > MAX_BUFFERED_SIZE) {
				// Too large to keep: drop what is here, and the rest of it as it arrives.
				const dropped = Math.min(frameBytes, bufferedBytes);
				drop(dropped);
				bytesToSkip = frameBytes - dropped;
				if (bytesToSkip > 0) return;
				continue;
			}
			if (bufferedBytes < frameBytes) return;
			const frame = buffered();
			const payloadStart = FRAME_PRELUDE_BYTES + headerBytes;
			const event = eventOfFramePayload(
				frame.subarray(payloadStart, frameBytes - FRAME_CHECKSUM_BYTES),
			);
			if (event) stream.add(event);
			drop(frameBytes);
		}
	};

	return {
		push(chunk) {
			if (malformed) return;
			const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			const skipped = Math.min(bytesToSkip, bytes.length);
			bytesToSkip -= skipped;
			const rest = bytes.subarray(skipped);
			if (rest.length === 0) return;
			chunks.push(rest);
			bufferedBytes += rest.length;
			readFrames();
		},
		get done() {
			return malformed;
		},
		result: () => stream.result(),
	};
}
