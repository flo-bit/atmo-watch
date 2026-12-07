import type {} from '@atcute/lexicons';
import * as v from '@atcute/lexicons/validations';
import type {} from '@atcute/lexicons/ambient';

const _itemSchema = /*#__PURE__*/ v.object(
	{
		"$type": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.literal("watch.atmo.listItem.getProfileWatchlist#item")),
		"addedAt": /*#__PURE__*/ v.string(),
		"creativeWorkType": /*#__PURE__*/ v.string<"movie" | "tv_show" | (string & {})>(),
		/**
		 * CID of the poster blob on the record, if any.
		 */
		"posterCid": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
		"posterUrl": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
		"releaseDate": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
		"title": /*#__PURE__*/ v.string(),
		/**
		 * @minimum 1
		 */
		"tmdbId": /*#__PURE__*/ v.constrain(
			/*#__PURE__*/ v.integer(),
			[/*#__PURE__*/ v.integerRange(1)]
		),
	}
);
const _mainSchema = /*#__PURE__*/ v.query(
	"watch.atmo.listItem.getProfileWatchlist",
	{
		"params": /*#__PURE__*/ v.object(
			{
				"actor": /*#__PURE__*/ v.didString(),
				"cursor": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
				/**
				 * @minimum 1
				 * @maximum 100
				 * @default 60
				 */
				"limit": /*#__PURE__*/ v.optional(
					/*#__PURE__*/ v.constrain(
						/*#__PURE__*/ v.integer(),
						[/*#__PURE__*/ v.integerRange(1, 100)]
					),
					60
				),
			}
		),
		"output": {
			"type": "lex",
			"schema": /*#__PURE__*/ v.object(
				{
					"cursor": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
					get "items"() {
						return /*#__PURE__*/ v.array(itemSchema)
					},
				}
			),
		}
	}
);
type item$schematype = typeof _itemSchema;
type main$schematype = typeof _mainSchema;

export interface itemSchema extends item$schematype {}

export interface mainSchema extends main$schematype {}
export const itemSchema = _itemSchema as itemSchema;
export const mainSchema = _mainSchema as mainSchema;

export interface Item extends v.InferInput<typeof itemSchema> {}

export interface $params extends v.InferInput<mainSchema['params']> {}

export interface $output extends v.InferXRPCBodyInput<mainSchema['output']> {}
declare module '@atcute/lexicons/ambient' {
	interface XRPCQueries {
		"watch.atmo.listItem.getProfileWatchlist": mainSchema;
	}
}
