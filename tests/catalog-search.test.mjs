import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../catalog-search.js', import.meta.url), 'utf8');

function catalog(getData) {
    const batch = async requests => requests.map(request => getData(request.path, request.params));
    return runInNewContext(source + '\n({ exactSearchTitles, resolveSearchIntent, collectSearchPages, verifyResults })', {
        document: { addEventListener() {} },
        normalizeSearch: value => String(value ?? '').trim().toLowerCase().replaceAll('ё', 'е'),
        tmdbGet: async (path, params) => getData(path, params),
        tmdbBatch: batch,
        tmdbItem: (raw, mediaType) => ({ key: mediaType + ':' + raw.id, title: raw.title || raw.name }),
    });
}

function item(id, title, mediaType = 'movie', genres = [878], popularity = 1) {
    return {
        id, media_type: mediaType, popularity, genre_ids: genres, release_date: '2022-01-01', first_air_date: '2022-01-01',
        ...(mediaType === 'tv' ? { name: title, original_name: title } : { title, original_title: title })
    };
}

function details({ title = '', mediaType = 'movie', original = '', originalLanguage = 'en', type = 'Scripted',
    keywords = [], genres = [], countries = [], runtime = 100 } = {}) {
    const field = mediaType === 'tv' ? 'name' : 'title';
    const keywordField = mediaType === 'tv' ? 'results' : 'keywords';
    return {
        [field]: original, ['original_' + field]: original, original_language: originalLanguage, type, runtime,
        translations: { translations: [{ iso_639_1: 'ru', iso_3166_1: 'RU', data: { [field]: title } }] },
        genres: genres.map(id => ({ id })), origin_country: countries,
        keywords: { [keywordField]: keywords.map((name, id) => ({ id, name })) }
    };
}

const signal = () => new AbortController().signal;
const emptyFilters = { terms: [], countries: [], runtime: Infinity };
const view = (manual = []) => ({
    found: [], manual, removed: new Set(), type: 'all', results: [], submitted: '', intent: null
});

test('checks Russian title metadata, preserving localized Latin titles and Russian originals', async () => {
    const raw = [item(1, 'Formula One'), item(2, 'Псевдоперевод'), item(3, 'Родное название'),
        item(4, 'Original name', 'tv', [18]), item(5, 'Unverified')];
    const responses = [details({ title: 'F1' }), details({ original: 'Unlocalized' }),
        details({ original: 'Родное название', originalLanguage: 'ru' }),
        details({ title: '1993', mediaType: 'tv' }), { error: 'Unavailable' }];
    const search = catalog(path => responses[Number(path.split('/')[1]) - 1]);
    const result = await search.verifyResults(raw, emptyFilters, signal());

    assert.equal(result.incomplete, true);
    assert.equal(Array.from(result.items, entry => entry.title || entry.name).join('|'), 'F1|Родное название|1993');
});

test('rejects exact award, entertainment and interview matches while keeping documentary and animation', async () => {
    const raw = [item(1, 'Match', 'tv', []), item(2, 'Match', 'tv', [35]), item(3, 'Match', 'tv', [99]),
        item(4, 'Match', 'tv', [16]), item(5, 'Match', 'movie', [99, 10770]), item(6, 'Match', 'tv', [35]),
        item(7, 'Match', 'tv', [18]), item(8, 'Match', 'tv', [18])];
    const responses = [
        details({ title: 'Церемония', mediaType: 'tv', keywords: ['awards show'] }),
        details({ title: 'Шоу', mediaType: 'tv', type: 'Talk Show' }),
        details({ title: 'Документальный сериал', mediaType: 'tv', type: 'Documentary', genres: [99], keywords: ['celebrity interview'] }),
        details({ title: 'Мультсериал', mediaType: 'tv', genres: [16], keywords: ['competition'] }),
        details({ title: 'Интервью', genres: [99, 10770], keywords: ['interview'] }),
        details({ title: 'Конкурс', mediaType: 'tv', keywords: ['talent show'] }),
        details({ title: 'Реалити', mediaType: 'tv', type: 'Reality' }),
        details({ title: 'Новости', mediaType: 'tv', type: 'News' })
    ];
    const search = catalog(path => responses[Number(path.split('/')[1]) - 1]);
    const result = await search.exactSearchTitles(raw, 'match', signal());
    assert.equal(Array.from(result.exact, entry => entry.id).join(','), '3,4');
});

test('the known Tom Cruise alias resolves to his TMDB record even when there are namesakes', async () => {
    const search = catalog(path => {
        assert.equal(path, 'search/multi');
        return { results: [
            { id: 500, media_type: 'person', name: 'Том Круз' },
            { id: 6092083, media_type: 'person', name: 'Tom Cruise' }
        ], total_pages: 1 };
    });
    const state = { ...view(), submitted: 'Фантастика с Томом Крузом' };
    const intent = await search.resolveSearchIntent(state, signal());
    assert.equal(Array.from(intent.found, chip => chip.kind + ':' + chip.id).join(','), 'genre:science,actor:500');
});

test('actor plus genre backfills from later pages and carries the cursor to load more', async () => {
    const credits = [
        item(99, 'News review', 'tv', [10763, 10765], 1000),
        item(98, 'Sitcom', 'tv', [35], 900),
        ...Array.from({ length: 80 }, (_, n) => item(n + 1, 'Movie ' + (n + 1), 'movie', [878], 800 - n))
    ];
    const search = catalog(path => {
        if (path === 'person/500/combined_credits') return { cast: credits };
        const id = Number(path.split('/')[1]);
        return details({ title: id < 23 ? '' : 'Название ' + id });
    });
    const state = view([
        { kind: 'actor', id: '500', label: 'Том Круз' },
        { kind: 'genre', id: 'science', label: 'Фантастика' }
    ]);
    const first = await search.collectSearchPages(state, 1, signal());
    assert.equal(first.items.length, 26);
    assert.equal(first.items[0].key, 'movie:23');
    assert.equal(first.nextPage, 3);
    assert.equal(first.more, true);

    const second = await search.collectSearchPages({ ...state, results: first.items }, first.nextPage, signal());
    assert.equal(second.items.length, 50);
    assert.equal(second.items.at(-1).key, 'movie:72');
    assert.equal(second.nextPage, 4);
    assert.equal(new Set(Array.from(second.items, entry => entry.key)).size, second.items.length);
});

test('genre and country filters compose with localization during discovery and retry a partial page', async () => {
    let fail = true;
    const search = catalog((path, params) => {
        if (path === 'discover/movie') {
            assert.equal(params.with_genres, '53');
            assert.equal(params.with_origin_country, 'KR');
            return { results: params.page === 1 ? [item(1, 'Missing', 'movie', [53]), item(2, 'Wrong region', 'movie', [53])]
                : [item(3, 'Good', 'movie', [53]), item(4, 'Temporary error', 'movie', [53])], total_pages: 2 };
        }
        const id = Number(path.split('/')[1]);
        if (id === 4 && fail) return { error: 'Temporary error' };
        return details({ title: id === 1 ? '' : 'Триллер ' + id, countries: [id === 2 ? 'JP' : 'KR'] });
    });
    const state = view([
        { kind: 'genre', id: 'thriller', label: 'Триллеры' },
        { kind: 'country', id: 'KR', label: 'Южная Корея' }
    ]);
    const partial = await search.collectSearchPages(state, 1, signal());
    assert.equal(Array.from(partial.items, entry => entry.key).join(','), 'movie:3');
    assert.equal(partial.incomplete, true);
    assert.equal(partial.nextPage, 2);

    fail = false;
    const result = await search.collectSearchPages({ ...state, results: partial.items }, partial.nextPage, signal());
    assert.equal(Array.from(result.items, entry => entry.key).join(','), 'movie:3,movie:4');
    assert.equal(result.more, false);
    assert.equal(result.incomplete, false);
});
