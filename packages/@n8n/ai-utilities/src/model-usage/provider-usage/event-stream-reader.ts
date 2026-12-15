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
 * check the checksums. It keeps at most one frame of `MAX_BUFFERED_SIZE` bytes. A larger frame,
 * such as an image, is skipped, and the frames after it are still read.
 */
export function createEventStreamReader(stream: StreamUsage): BodyReader {
	let frame: Buffer = Buffer.alloc(0);
	let bytesToSkip = 0;
	let malformed = false;

	const readFrames = () => {
		while (frame.length >= FRAME_PRELUDE_BYTES) {
			const frameBytes = frame.readUInt32BE(0);
			const headerBytes = frame.readUInt32BE(4);
			if (frameBytes < FRAME_PRELUDE_BYTES + headerBytes + FRAME_CHECKSUM_BYTES) {
				malformed = true;
				return;
			}
			if (frameBytes > MAX_BUFFERED_SIZE) {
				// Too large to keep: drop what is here, and the rest of it as it arrives.
				const dropped = Math.min(frameBytes, frame.length);
				frame = frame.subarray(dropped);
				bytesToSkip = frameBytes - dropped;
				if (bytesToSkip > 0) return;
				continue;
			}
			if (frame.length < frameBytes) return;
			const payloadStart = FRAME_PRELUDE_BYTES + headerBytes;
			const event = eventOfFramePayload(
				frame.subarray(payloadStart, frameBytes - FRAME_CHECKSUM_BYTES),
			);
			if (event) stream.add(event);
			frame = frame.subarray(frameBytes);
		}
	};

	return {
		push(chunk) {
			if (malformed) return;
			const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			const skipped = Math.min(bytesToSkip, bytes.length);
			bytesToSkip -= skipped;
			if (bytesToSkip > 0) return;
			const rest = bytes.subarray(skipped);
			frame = frame.length ? Buffer.concat([frame, rest]) : rest;
			readFrames();
		},
		get done() {
			return malformed;
		},
		result: () => (malformed ? undefined : stream.result()),
	};
}
