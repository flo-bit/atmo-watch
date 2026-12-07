import { error } from '@sveltejs/kit';
import { getDiaryPage } from '$lib/diary.server';
import type { PageServerLoad } from './$types';

const MAX_CURSOR_LENGTH = 1_000;

export const load: PageServerLoad = async ({ parent, url }) => {
	const { profile } = await parent();
	const cursor = url.searchParams.get('before') ?? undefined;
	if (cursor !== undefined && (!cursor || cursor.length > MAX_CURSOR_LENGTH)) {
		error(400, 'Invalid page');
	}

	const page = await getDiaryPage(profile.did, cursor).catch((cause) => {
		console.error('Could not load diary from Contrail', cause);
		error(502, 'Could not load diary');
	});

	return { ...page, firstPage: !cursor };
};
