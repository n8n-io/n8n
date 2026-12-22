/** An item the scroller can identify. The named key field is a string. */
export type ItemWithKey<Key extends string> = {
	[K in Key]: string;
};
