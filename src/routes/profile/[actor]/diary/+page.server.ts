import { error } from '@sveltejs/kit';
import { getDiaryPage } from '$lib/diary.server';
import { loadProfileRoute, profileRouteDid } from '$lib/profile-route.server';
import type { PageServerLoad } from './$types';

const MAX_CURSOR_LENGTH = 1_000;

export const load: PageServerLoad = async ({ params, url }) => {
	const cursor = url.searchParams.get('before') ?? undefined;
	if (cursor !== undefined && (!cursor || cursor.length > MAX_CURSOR_LENGTH)) {
		error(400, 'Invalid page');
	}

	const did = await profileRouteDid(params.actor);
	const diary = getDiaryPage(did, cursor).then(
		(page) => ({ page }),
		(cause: unknown) => ({ cause })
	);
	// A missing profile is a 404, even when its diary failed first.
	await loadProfileRoute(params.actor);
	const result = await diary;
	if ('cause' in result) {
		console.error('Could not load diary from Contrail', result.cause);
		error(502, 'Could not load diary');
	}

	return { ...result.page, firstPage: !cursor };
};
