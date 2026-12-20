import { defineLexiconConfig } from '@atcute/lex-cli';

export default defineLexiconConfig({
	generate: {
		files: [
			'lexicons/custom/**/*.json',
			'lexicons/pulled/com/**/*.json',
			'lexicons/generated/**/*.json'
		],
		// Use OAuth's published actor profile schema instead of a second ambient declaration.
		imports: ['@atcute/bluesky'],
		outdir: 'src/lib/contrail/types/'
	}
});
