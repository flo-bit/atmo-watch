import type {} from '@atcute/lexicons';
import * as v from '@atcute/lexicons/validations';
import type {} from '@atcute/lexicons/ambient';
import * as WatchAtmoReviewListRecords from "./listRecords.js";

const _itemSchema = /*#__PURE__*/ v.object(
	{
		"$type": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.literal("watch.atmo.review.listActivity#item")),
		"creativeWorkType": /*#__PURE__*/ v.string<"movie" | "tv_show" | (string & {})>(),
		"did": /*#__PURE__*/ v.didString(),
		"hasText": /*#__PURE__*/ v.boolean(),
		"isRevisit": /*#__PURE__*/ v.boolean(),
		"kind": /*#__PURE__*/ v.string<"liked" | "review" | "watched" | "watchlist" | (string & {})>(),
		/**
		 * CID of the poster blob on the record, if any.
		 */
		"posterCid": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
		"posterUrl": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
		/**
		 * @minimum 1
		 * @maximum 10
		 */
		"rating": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.constrain(
			/*#__PURE__*/ v.integer(),
			[/*#__PURE__*/ v.integerRange(1, 10)]
		)),
		"title": /*#__PURE__*/ v.string(),
		/**
		 * @minimum 1
		 */
		"tmdbId": /*#__PURE__*/ v.constrain(
			/*#__PURE__*/ v.integer(),
			[/*#__PURE__*/ v.integerRange(1)]
		),
		"uri": /*#__PURE__*/ v.resourceUriString(),
		/**
		 * When it happened: the watch date of a log, otherwise when the item was added.
		 */
		"watchedAt": /*#__PURE__*/ v.string(),
	}
);
const _mainSchema = /*#__PURE__*/ v.query(
	"watch.atmo.review.listActivity",
	{
		"params": /*#__PURE__*/ v.object(
			{
				/**
				 * @minLength 1
				 * @maxLength 2500
				 */
				"actors": /*#__PURE__*/ v.constrain(
					/*#__PURE__*/ v.array(/*#__PURE__*/ v.didString()),
					[/*#__PURE__*/ v.arrayLength(1, 2500)]
				),
				/**
				 * @minimum 1
				 * @maximum 50
				 * @default 12
				 */
				"limit": /*#__PURE__*/ v.optional(
					/*#__PURE__*/ v.constrain(
						/*#__PURE__*/ v.integer(),
						[/*#__PURE__*/ v.integerRange(1, 50)]
					),
					12
				),
			}
		),
		"output": {
			"type": "lex",
			"schema": /*#__PURE__*/ v.object(
				{
					get "items"() {
						return /*#__PURE__*/ v.array(itemSchema)
					},
					get "profiles"() {
						return /*#__PURE__*/ v.array(WatchAtmoReviewListRecords.profileEntrySchema)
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
		"watch.atmo.review.listActivity": mainSchema;
	}
}
