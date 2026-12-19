import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getPersonPage } from '$lib/tmdb.server';
import { catalogError } from '$lib/catalog-error.server';
import { parseTmdbId } from '@atmo-dev/kit/watch-data';

export const load: PageServerLoad = async ({ params, setHeaders }) => {
	const id = parseTmdbId(params.id);
	if (!id) error(404, 'Not found');
	try {
		return await getPersonPage(id);
	} catch (cause) {
		catalogError(cause, setHeaders);
	}
};
