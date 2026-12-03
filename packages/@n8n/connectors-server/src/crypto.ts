import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
	scrypt,
	timingSafeEqual,
} from 'node:crypto';

async function scryptAsync(password: string, salt: Buffer, length: number): Promise<Buffer> {
	return await new Promise((resolve, reject) => {
		scrypt(password, salt, length, (error, key) => (error ? reject(error) : resolve(key)));
	});
}

/** Encrypts connection secrets at rest with AES-256-GCM. */
export class SecretBox {
	private readonly key: Buffer;

	constructor(secret: string) {
		// Derive a fixed-length key, so any secret string works as the configured key.
		this.key = createHash('sha256').update(secret).digest();
	}

	encrypt(value: unknown): string {
		const iv = randomBytes(12);
		const cipher = createCipheriv('aes-256-gcm', this.key, iv);
		const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
		return [
			'v1',
			iv.toString('base64'),
			cipher.getAuthTag().toString('base64'),
			data.toString('base64'),
		].join(':');
	}

	decrypt(payload: string): unknown {
		const [version, iv, tag, data] = payload.split(':');
		if (version !== 'v1' || !iv || !tag || !data) {
			throw new Error('Unknown encrypted payload format');
		}
		const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
		decipher.setAuthTag(Buffer.from(tag, 'base64'));
		const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]);
		return JSON.parse(plain.toString('utf8'));
	}
}

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const hash = await scryptAsync(password, salt, 64);
	return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const [scheme, salt, hash] = stored.split(':');
	if (scheme !== 'scrypt' || !salt || !hash) return false;
	const expected = Buffer.from(hash, 'base64');
	const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Hashes a high-entropy token for storage. Tokens are random, so a fast hash is enough. */
export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function generateToken(prefix: string): string {
	return `${prefix}${randomBytes(32).toString('base64url')}`;
}

export function generateId(): string {
	return randomBytes(12).toString('base64url');
}
