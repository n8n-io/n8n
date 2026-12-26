import { z } from 'zod';

/** Options for `safeParse`. The request registries use them to stop at the first issue. */
export type DtoParseParams = z.core.ParseContext<z.core.$ZodIssue>;

export interface ZodClass<T = unknown, Shape extends z.ZodRawShape = z.ZodRawShape> {
	new (data: T): T;
	schema: z.ZodObject<Shape, z.core.$strip | z.core.$strict>;
	safeParse(data: unknown, params?: DtoParseParams): z.ZodSafeParseResult<T>;
	parse(data: unknown): T;
	extend<U extends z.ZodRawShape>(shape: U): ZodClass<T & z.infer<z.ZodObject<U>>, Shape & U>;
}

export interface ZodArrayClass<T, Item extends z.ZodType = z.ZodType> {
	new (data: T): T;
	schema: z.ZodArray<Item>;
	safeParse(data: unknown, params?: DtoParseParams): z.ZodSafeParseResult<T>;
	parse(data: unknown): T;
}

/**
 * Replacement for: https://www.npmjs.com/package/zod-class
 *
 * Creates a class with static `.parse()` and `.safeParse()` methods,
 * compatible with reflection-based validation in the controller registry.
 *
 * Usage is identical to `zod-class`.
 *
 * ```ts
 * export class LoginDto extends Z.class({
 *   email: z.email(),
 *   password: z.string().min(8),
 * }) {}
 *
 * // Inheritance via extend:
 * export class ChildDto extends ParentDto.extend({
 *   additionalField: z.string(),
 * }) {}
 *
 * export class StrictDto extends Z.class({ email: z.string() }, { strict: true }) {}
 * ```
 */
export const Z = {
	class: <T extends z.ZodRawShape>(
		shape: T,
		options: { strict?: boolean } = {},
	): ZodClass<z.infer<z.ZodObject<T>>, T> => {
		const schema = options.strict ? z.object(shape).strict() : z.object(shape);
		type Output = z.infer<z.ZodObject<T>>;

		const DtoClass = class {
			static schema = schema;

			constructor(data: Output) {
				const parsed = schema.parse(data);
				Object.assign(this, parsed);
			}

			static safeParse(data: unknown, params?: DtoParseParams) {
				return schema.safeParse(data, params);
			}

			static parse(data: unknown): Output {
				return schema.parse(data);
			}

			static extend<U extends z.ZodRawShape>(additionalShape: U) {
				return Z.class({ ...shape, ...additionalShape }, options);
			}
		};

		return DtoClass as unknown as ZodClass<Output, T>;
	},

	/**
	 * Array-rooted counterpart to `Z.class`, for endpoints whose request body or response is a bare
	 * JSON array rather than an object. Same usage as `Z.class`:
	 *
	 * ```ts
	 * export class TagIdsPublicDto extends Z.array(z.object({ id: z.string() })) {}
	 * ```
	 */
	array: <Item extends z.ZodType>(itemSchema: Item): ZodArrayClass<Array<z.infer<Item>>, Item> => {
		const schema = z.array(itemSchema);
		type Output = Array<z.infer<Item>>;

		const ArrayDtoClass = class {
			static schema = schema;

			constructor(data: Output) {
				return schema.parse(data);
			}

			static safeParse(data: unknown, params?: DtoParseParams) {
				return schema.safeParse(data, params);
			}

			static parse(data: unknown): Output {
				return schema.parse(data);
			}
		};

		return ArrayDtoClass as unknown as ZodArrayClass<Output, Item>;
	},
};
