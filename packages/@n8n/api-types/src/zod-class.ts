import { z } from 'zod';

export interface ZodClass<T = unknown, Shape extends z.ZodRawShape = z.ZodRawShape> {
	new (data: T): T;
	schema: z.ZodObject<Shape, z.core.$strip | z.core.$strict>;
	safeParse(data: unknown): z.ZodSafeParseResult<T>;
	parse(data: unknown): T;
	extend<U extends z.ZodRawShape>(shape: U): ZodClass<T & z.infer<z.ZodObject<U>>, Shape & U>;
}

export interface ZodArrayClass<T, Item extends z.ZodType = z.ZodType> {
	new (data: T): T;
	schema: z.ZodArray<Item>;
	safeParse(data: unknown): z.ZodSafeParseResult<T>;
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

			static safeParse(data: unknown) {
				return schema.safeParse(data);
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
	 * export class TagIdsPublicDto extends Z.array(z.object({ id: z.string() }), { max: 1000 }) {}
	 * ```
	 *
	 * `max` is required. Zod checks the length before it parses the elements, so the limit stops an
	 * oversized body early.
	 */
	array: <Item extends z.ZodType>(
		itemSchema: Item,
		{ max }: { max: number },
	): ZodArrayClass<Array<z.infer<Item>>, Item> => {
		const schema = z.array(itemSchema).max(max);
		type Output = Array<z.infer<Item>>;

		const ArrayDtoClass = class {
			static schema = schema;

			constructor(data: Output) {
				return schema.parse(data);
			}

			static safeParse(data: unknown) {
				return schema.safeParse(data);
			}

			static parse(data: unknown): Output {
				return schema.parse(data);
			}
		};

		return ArrayDtoClass as unknown as ZodArrayClass<Output, Item>;
	},
};
