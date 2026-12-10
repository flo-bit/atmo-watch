import type {} from '@atcute/lexicons';
import * as v from '@atcute/lexicons/validations';
import type {} from '@atcute/lexicons/ambient';

const _likeSchema = /*#__PURE__*/ v.object({
	"$type": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.literal("watch.atmo.like.getViewerLikes#like")),
	"subjectUri": /*#__PURE__*/ v.resourceUriString(),
	"uri": /*#__PURE__*/ v.resourceUriString(),
});
const _mainSchema = /*#__PURE__*/ v.query(
	"watch.atmo.like.getViewerLikes",
	{
		"params": /*#__PURE__*/ v.object(
			{
				"actor": /*#__PURE__*/ v.didString(),
				/**
				 * @minLength 1
				 * @maxLength 100
				 */
				"subjectUris": /*#__PURE__*/ v.constrain(
					/*#__PURE__*/ v.array(/*#__PURE__*/ v.resourceUriString()),
					[/*#__PURE__*/ v.arrayLength(1, 100)]
				),
			}
		),
		"output": {
			"type": "lex",
			"schema": /*#__PURE__*/ v.object(
				{
					get "likes"() {
						return /*#__PURE__*/ v.array(likeSchema)
					},
				}
			),
		}
	}
);
type like$schematype = typeof _likeSchema;
type main$schematype = typeof _mainSchema;

export interface likeSchema extends like$schematype {}

export interface mainSchema extends main$schematype {}
export const likeSchema = _likeSchema as likeSchema;
export const mainSchema = _mainSchema as mainSchema;

export interface Like extends v.InferInput<typeof likeSchema> {}

export interface $params extends v.InferInput<mainSchema['params']> {}

export interface $output extends v.InferXRPCBodyInput<mainSchema['output']> {}
declare module '@atcute/lexicons/ambient' {
	interface XRPCQueries {
		"watch.atmo.like.getViewerLikes": mainSchema;
	}
}
