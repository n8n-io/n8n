import type { CreatedPersonalTokenDto, PersonalTokenDto, UserDto } from '@n8n/connectors-manifest';

import { PERSONAL_TOKEN_PREFIX } from '../auth/oauth-provider';

import { generateToken, hashPassword, hashToken, verifyPassword } from '../crypto';
import type { PersonalToken, Store, User } from '../db/store';
import { badRequest, forbidden, notFound, unauthorized } from '../errors';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;

function toPersonalTokenDto(token: PersonalToken): PersonalTokenDto {
	return {
		id: token.id,
		name: token.name,
		prefix: token.prefix,
		createdAt: token.createdAt,
		lastUsedAt: token.lastUsedAt,
	};
}

export function toUserDto(user: User): UserDto {
	return { id: user.id, email: user.email, role: user.role };
}

export class AuthService {
	constructor(private readonly store: Store) {}

	get setupRequired(): boolean {
		return this.store.countUsers() === 0;
	}

	private async createUser(email: string, password: string, role: User['role']) {
		const normalized = email.trim().toLowerCase();
		if (!/^[^\s@]+@[^\s@]+$/.test(normalized)) throw badRequest('Enter a valid email address');
		if (password.length < MIN_PASSWORD_LENGTH) {
			throw badRequest(`Use a password with at least ${MIN_PASSWORD_LENGTH} characters`);
		}
		if (this.store.findUserByEmail(normalized)) throw badRequest('This email is already in use');
		return this.store.createUser(normalized, await hashPassword(password), role);
	}

	async setup(email: string, password: string): Promise<User> {
		if (!this.setupRequired) throw forbidden('The owner account already exists');
		return await this.createUser(email, password, 'owner');
	}

	async addMember(email: string, password: string): Promise<User> {
		return await this.createUser(email, password, 'member');
	}

	async login(email: string, password: string): Promise<User> {
		const user = this.store.findUserByEmail(email.trim().toLowerCase());
		if (!user || !(await verifyPassword(password, user.passwordHash))) {
			throw unauthorized('Wrong email or password');
		}
		return user;
	}

	/** Creates a session and returns the token for the cookie. */
	startSession(user: User): { token: string; expiresAt: Date } {
		const token = generateToken('');
		const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
		this.store.createSession(hashToken(token), user.id, expiresAt.toISOString());
		return { token, expiresAt };
	}

	resolveSession(token: string | undefined): User | undefined {
		return token ? this.store.findSessionUser(hashToken(token)) : undefined;
	}

	endSession(token: string | undefined) {
		if (token) this.store.deleteSession(hashToken(token));
	}

	listPersonalTokens(userId: string): PersonalTokenDto[] {
		return this.store.listPersonalTokens(userId).map(toPersonalTokenDto);
	}

	/** Creates a personal access token for agents that cannot sign in with OAuth. */
	createPersonalToken(userId: string, name: string): CreatedPersonalTokenDto {
		const token = generateToken(PERSONAL_TOKEN_PREFIX);
		const created = this.store.createPersonalToken({
			userId,
			name,
			hash: hashToken(token),
			prefix: token.slice(0, PERSONAL_TOKEN_PREFIX.length + 6),
		});
		return { ...toPersonalTokenDto(created), token };
	}

	revokePersonalToken(userId: string, id: string) {
		if (!this.store.revokePersonalToken(userId, id)) throw notFound('Token');
	}
}
