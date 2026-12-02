const SEARCH_LOCALES = ['ru-RU', 'en-US'];
const SEARCH_HISTORY_LIMIT = 15;
const searchViews = new Map();
const personCredits = new Map();
const searchNames = new Map();
const searchGenres = [
    ['comedy', 'Комедии', 35, 35, /комеди\p{L}*|comed(?:y|ies)/giu],
    ['action', 'Боевики', 28, 10759, /боевик\p{L}*|экшен\p{L}*|action/giu],
    ['drama', 'Драмы', 18, 18, /драм\p{L}*|dramas?/giu],
    ['science', 'Фантастика', 878, 10765, /фантастик\p{L}*|фантастическ\p{L}*|science fiction|sci[ -]?fi/giu],
    ['thriller', 'Триллеры', 53, null, /триллер\p{L}*|thrillers?/giu],
    ['horror', 'Ужасы', 27, null, /ужас\p{L}*|ужастик\p{L}*|horror/giu],
    ['romance', 'Мелодрамы', 10749, null, /мелодрам\p{L}*|romances?/giu],
    ['mystery', 'Детективы', 9648, 9648, /детектив\p{L}*|myster(?:y|ies)/giu],
    ['adventure', 'Приключения', 12, 10759, /приключени\p{L}*|adventures?/giu],
    ['animation', 'Анимация', 16, 16, /анимаци\p{L}*|мультфильм\p{L}*|animation/giu],
    ['fantasy', 'Фэнтези', 14, 10765, /фэнтези|fantasy/giu],
    ['crime', 'Криминал', 80, 80, /криминал\p{L}*|crime/giu],
    ['family', 'Семейное', 10751, 10751, /семейн\p{L}*|family/giu],
    ['documentary', 'Документальное', 99, 99, /документальн\p{L}*|documentar(?:y|ies)/giu],
    ['history', 'Историческое', 36, null, /историческ\p{L}*|history/giu],
    ['music', 'Музыка', 10402, null, /мюзикл\p{L}*|musicals?/giu],
    ['war', 'Военное', 10752, 10768, /военн\p{L}*|war/giu],
    ['western', 'Вестерны', 37, 37, /вестерн\p{L}*|westerns?/giu]
];
const searchCountries = [
    ['KR', 'Южная Корея', /южн\p{L}* коре\p{L}*|корейск\p{L}*|korean|south korea/giu],
    ['FR', 'Франция', /франци\p{L}*|французск\p{L}*|french|france/giu],
    ['US', 'США', /сша|американск\p{L}*|american|united states|usa/giu],
    ['GB', 'Великобритания', /великобритани\p{L}*|британск\p{L}*|british|united kingdom|uk/giu],
    ['RU', 'Россия', /росси\p{L}*|российск\p{L}*|русск\p{L}*|russian|russia/giu],
    ['JP', 'Япония', /япони\p{L}*|японск\p{L}*|japanese|japan/giu],
    ['IT', 'Италия', /итали\p{L}*|итальянск\p{L}*|italian|italy/giu],
    ['DE', 'Германия', /германи\p{L}*|немецк\p{L}*|german\p{L}*/giu],
    ['IN', 'Индия', /инди\p{L}*|индийск\p{L}*|indian|india/giu],
    ['CN', 'Китай', /китай\p{L}*|chinese|china/giu],
    ['ES', 'Испания', /испани\p{L}*|испанск\p{L}*|spanish|spain/giu]
];
const searchTopics = [
    ['space', /космос\p{L}*|outer space|space travel|space/giu],
    ['timetravel', /путешестви\p{L}* во времени|time travel|time loop/giu],
    ['truestory', /на реальн\p{L}* событи\p{L}*|based on a true story|true story/giu],
    ['superhero', /супергеро\p{L}*|superheroes|superhero/giu],
    ['heist', /ограблени\p{L}*|heists?/giu],
    ['zombie', /зомби|zombies?/giu],
    ['vampire', /вампир\p{L}*|vampires?/giu]
];
const searchPersonAliases = [
    ['Tom Cruise', 'actor', /том(?:ом|а|у)? круз(?:ом|а|у)?/giu],
    ['Christopher Nolan', 'director', /(?:кристофер(?:ом|а|у)? )?нолан(?:ом|а|у)?|(?:christopher )?nolan/giu]
];
const searchCategories = [
    ['genre', 'Жанры'], ['actor', 'Актёры'], ['director', 'Режиссёры'],
    ['topic', 'Тематика'], ['year', 'Десятилетия'], ['country', 'Страны']
];
const popularSearches = [
    'Фантастика с Томом Крузом', 'Нолан фантастика', 'Детективы 2010-х',
    'Корейские триллеры', 'Ужасы про космос', 'Путешествия во времени'
];

function searchContext() {
    return `${me?.id || 'guest'}:${owner?.id || targetHandle(state)}`;
}

function catalogSearchView(route = state) {
    const context = searchContext();
    const key = `${context}:${route.personFilter || ''}`;
    if (!searchViews.has(key)) searchViews.set(key, {
        context, key, q: '', type: 'all',
        manual: route.personFilter ? [makeChip(...route.personFilter.split(':'), route.personName || 'Фильмография')] : [],
        removed: new Set(), found: [],
        results: [], nextPage: 1, more: false, category: '', submitted: '', controller: null
    });
    return searchViews.get(key);
}

function searchHistory(view) {
    try { return JSON.parse(localStorage.getItem(`catalog-history:${view.context}`)) || []; } catch { return []; }
}

function rememberSearch(view) {
    const q = view.q.trim();
    if (!q) return;
    const filters = view.manual;
    const identity = JSON.stringify([normalizeSearch(q), filters.map(chipKey).sort()]);
    const entries = [{ identity, q, filters }, ...searchHistory(view).filter(entry => entry.identity !== identity)].slice(0, SEARCH_HISTORY_LIMIT);
    try { localStorage.setItem(`catalog-history:${view.context}`, JSON.stringify(entries)); } catch { /* история необязательна */ }
}

function chipKey(chip) { return `${chip.kind}:${chip.id}`; }
function makeChip(kind, id, label) { return { kind, id: String(id), label }; }
function topicChip(tag) { return makeChip('topic', tag.id, tagTitle(tag)); }

function popSearchPhrase(text, pattern, onMatch) {
    return text.replaceAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern.source})(?![\\p{L}\\p{N}])`, 'giu'), (...match) => {
        onMatch(...match);
        return ' ';
    });
}

function parseCatalogQuery(query) {
    let rest = normalizeSearch(query.toLowerCase());
    const filters = new Map();
    const add = chip => filters.set(chipKey(chip), chip);
    if (/\bwithout\b|(?:^|\s)без(?:\s|$)/iu.test(rest)) return { filters: [], rest, unsupported: true, people: [] };
    for (const [id, pattern] of searchTopics) rest = popSearchPhrase(rest, pattern, () => add(topicChip(tagById(id))));
    rest = popSearchPhrase(rest, /(19[2-9]0|20[0-2]0)[ -]?(?:х|s)\b|(?:19[2-9]0|20[0-2]0)-х/giu, value => {
        const year = value.match(/\d{4}/)[0];
        add(makeChip('year', year, `${year}-е`));
    });
    rest = popSearchPhrase(rest, /(?:до\s+|under\s+|up to\s+)([1-9]\d{0,2})\s*(?:мин\p{L}*|minutes?|mins?)/giu,
        (_, value) => add(makeChip('duration', value, `До ${value} минут · фильмы`)));
    for (const [id, label, movie, tv, pattern] of searchGenres) rest = popSearchPhrase(rest, pattern, () => add(makeChip('genre', id, label)));
    for (const [id, label, pattern] of searchCountries) rest = popSearchPhrase(rest, pattern, () => add(makeChip('country', id, label)));
    const people = [];
    for (const [name, role, pattern] of searchPersonAliases) {
        rest = popSearchPhrase(rest, pattern, () => people.push({ name, role }));
    }
    const role = /(?:^|\s)(?:режиссер\p{L}*|director)(?:\s|$)/iu.test(rest) ? 'director'
        : /(?:^|\s)(?:актер\p{L}*|актрис\p{L}*|actor|actress)(?:\s|$)/iu.test(rest) ? 'actor' : null;
    if (filters.size || people.length || role) rest = rest
        .replace(/(^|\s)(с|со|про|о|об|and|with|about|режиссер\p{L}*|актер\p{L}*|актрис\p{L}*|director|actor|actress)(?=\s|$)/giu, '$1')
        .replace(/\s{2,}/g, ' ').trim();
    if (rest.length >= 2) people.push({ name: rest, role });
    return { filters: [...filters.values()], rest, people };
}

const titleText = text => normalizeSearch(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function rawTitles(item) {
    return [item.title, item.name, item.original_title, item.original_name].filter(Boolean);
}

function searchResultType(raw, type) {
    if (!['movie', 'tv'].includes(raw.media_type) || raw.adult || !rawTitles(raw).length) return false;
    const animation = (raw.genre_ids || []).includes(16);
    return type === 'all' || (type === 'animation' ? animation : raw.media_type === type && !animation);
}

function dedupeSearch(items) {
    const used = new Set();
    return items.filter(item => {
        const key = `${item.media_type}:${item.id}`;
        if (used.has(key)) return false;
        used.add(key);
        return true;
    });
}

async function batchSearch(requests, signal) {
    const results = [];
    for (let index = 0; index < requests.length; index += 12) {
        const chunk = requests.slice(index, index + 12);
        results.push(...await tmdbBatch(chunk, signal));
    }
    const incomplete = results.length !== requests.length || results.some(item => !item || item.error);
    if (incomplete && !results.some(item => item && !item.error)) throw new Error('Каталог недоступен');
    return { results, incomplete };
}

async function multiSearch(q, page, signal) {
    const { results, incomplete } = await batchSearch(SEARCH_LOCALES.map(language => ({
        path: 'search/multi', params: { query: q, language, include_adult: false, page }
    })), signal);
    return {
        items: results.flatMap(data => data?.results || []),
        more: results.some(data => data?.total_pages > page), incomplete
    };
}

async function exactAliases(raw, query, signal) {
    if (!raw.length) return { exact: [], incomplete: false };
    const choices = dedupeSearch(raw).slice(0, 6);
    const { results, incomplete } = await batchSearch(choices.map(item => ({
        path: `${item.media_type}/${item.id}`, params: { language: 'ru-RU', append_to_response: 'alternative_titles' }
    })), signal).catch(error => {
        if (signal.aborted) throw error;
        return { results: [], incomplete: true };
    });
    const exact = choices.filter((item, index) => {
        const names = results[index]?.alternative_titles;
        return (names?.titles || names?.results || []).some(entry => titleText(entry.title) === query);
    });
    return { exact, incomplete };
}

function personRole(item) {
    return item.known_for_department === 'Directing' ? 'director' : item.known_for_department === 'Acting' ? 'actor' : null;
}

async function findSearchPeople(query, signal, multi = []) {
    const cacheKey = normalizeSearch(query);
    if (searchNames.has(cacheKey)) return searchNames.get(cacheKey);
    let people = multi.filter(item => item.media_type === 'person');
    try {
        const data = await tmdbGet('search/person', { query, language: 'ru-RU', include_adult: false }, signal);
        people = [...data.results || [], ...people];
    } catch (error) {
        if (signal.aborted) throw error;
        if (!people.length) people = (await multiSearch(query, 1, signal)).items.filter(item => item.media_type === 'person');
    }
    const unique = new Map();
    people.filter(person => !person.adult).forEach(person => { if (!unique.has(person.id)) unique.set(person.id, person); });
    const options = [...unique.values()].slice(0, 8);
    if (options.length) searchNames.set(cacheKey, options);
    return options;
}

function personChip(person, role) { return makeChip(role, person.id, person.name); }

async function resolveSearchIntent(view, signal) {
    const query = view.submitted;
    const result = await multiSearch(query, 1, signal);
    const titles = result.items.filter(item => searchResultType(item, 'all'));
    const normalized = titleText(query);
    let exact = dedupeSearch(titles.filter(item => rawTitles(item).some(title => titleText(title) === normalized)));
    let incomplete = result.incomplete;
    if (!exact.length) {
        const aliases = await exactAliases(titles, normalized, signal);
        exact = aliases.exact;
        incomplete ||= aliases.incomplete;
    }
    if (exact.length) return { exact, found: [], people: [], titleResult: result, incomplete };

    const parsed = parseCatalogQuery(query);
    const found = parsed.filters;
    const people = [];
    let verifiedPerson = false;
    for (const entry of parsed.people) {
        if (view.manual.some(chip => ['actor', 'director', 'creator'].includes(chip.kind))) break;
        const matches = await findSearchPeople(entry.name, signal, entry.name === query ? result.items : []);
        const name = titleText(entry.name);
        const allExact = matches.filter(person => [person.name, person.original_name].filter(Boolean).some(value => titleText(value) === name));
        const certain = allExact.length ? allExact : entry.role && !parsed.rest ? matches.filter(item => personRole(item) === entry.role).slice(0, 1) : [];
        if (certain.length === 1 && (entry.role || personRole(certain[0]))) {
            found.push(personChip(certain[0], entry.role || personRole(certain[0])));
            verifiedPerson = true;
        } else {
            matches.slice(0, 4).forEach(person => {
                if (entry.role) people.push(personChip(person, entry.role));
                else for (const role of ['actor', 'director']) people.push(personChip(person, role));
            });
        }
    }
    let keywordFound = false;
    if (parsed.rest === normalizeSearch(query) && !found.length && !verifiedPerson && !people.length && !parsed.unsupported) {
        try {
            const data = await tmdbGet('search/keyword', { query, language: 'en-US' }, signal);
            const matches = (data.results || []).filter(keyword => titleText(keyword.name) === normalized);
            if (matches.length === 1) {
                found.push(makeChip('keyword', matches[0].id, matches[0].name));
                keywordFound = true;
            }
        } catch (error) {
            if (signal.aborted) throw error;
        }
    }
    return { found, people, titleResult: result, verifiedPerson, incomplete,
        unsupported: parsed.unsupported, unresolved: Boolean(parsed.rest && !verifiedPerson && !keywordFound && found.length)
    };
}

function filtersFor(view) {
    const joined = new Map(view.found.filter(chip => !view.removed.has(chipKey(chip))).map(chip => [chipKey(chip), chip]));
    view.manual.forEach(chip => joined.set(chipKey(chip), chip));
    return [...joined.values()];
}

async function collectSearchFilters(chips, signal) {
    const genres = chips.filter(chip => chip.kind === 'genre').map(chip => searchGenres.find(genre => genre[0] === chip.id));
    const topics = chips.filter(chip => chip.kind === 'topic').map(chip => tagById(chip.id));
    const names = [...new Set(topics.flatMap(tag => tag.keywords || []))];
    const ids = names.length ? await resolveKeywords(names, signal) : {};
    const terms = topics.map(tag => (tag.keywords || []).map(name => ids[name]).filter(Boolean));
    if (names.some(name => !Object.hasOwn(ids, name))) throw new Error('Не удалось уточнить тематику');
    genres.push(...topics.flatMap(tag => (tag.genres || []).map(value => {
        const known = searchGenres.find(genre => genre[2] === value);
        return known || [String(value), '', value, null];
    })));
    return {
        genres, topics, terms: [...terms.filter(term => term.length), ...chips.filter(chip => chip.kind === 'keyword').map(chip => [Number(chip.id)])],
        unmatchedTopic: topics.some((tag, index) => tag.keywords?.length && !terms[index].length),
        countries: chips.filter(chip => chip.kind === 'country').map(chip => chip.id),
        years: chips.filter(chip => chip.kind === 'year').map(chip => Number(chip.id)),
        people: chips.filter(chip => ['actor', 'director', 'creator'].includes(chip.kind)),
        runtime: Math.min(Infinity, ...chips.filter(chip => chip.kind === 'duration').map(chip => Number(chip.id)))
    };
}

function allowedSearchMedia(type, filters) {
    return (type === 'movie' || type === 'tv' ? [type] : ['movie', 'tv'])
        .filter(mt => (mt === 'movie' || !Number.isFinite(filters.runtime))
            && filters.genres.every(genre => genre[mt === 'movie' ? 2 : 3])
            && filters.topics.every(tag => !tag.mt || tag.mt.includes(mt)));
}

function discoverSearchParams(mt, view, filters, page) {
    const values = { language: 'ru-RU', include_adult: false, page, sort_by: 'popularity.desc' };
    const genres = filters.genres.map(genre => genre[mt === 'movie' ? 2 : 3]);
    if (view.type === 'animation') genres.push(16);
    if (genres.length) values.with_genres = [...new Set(genres)].join(',');
    if (['movie', 'tv'].includes(view.type)) values.without_genres = 16;
    if (filters.countries.length) values.with_origin_country = filters.countries.join('|');
    if (filters.terms.length) values.with_keywords = filters.terms[0].join('|');
    if (Number.isFinite(filters.runtime)) values['with_runtime.lte'] = filters.runtime;
    if (filters.years.length) {
        const date = mt === 'tv' ? 'first_air_date' : 'primary_release_date';
        values[`${date}.gte`] = `${Math.min(...filters.years)}-01-01`;
        values[`${date}.lte`] = `${Math.max(...filters.years) + 9}-12-31`;
    }
    return values;
}

async function creditsFor(chip, signal) {
    if (personCredits.has(chip.id)) return personCredits.get(chip.id);
    const data = await tmdbGet(`person/${chip.id}/combined_credits`, { language: 'ru-RU' }, signal);
    if (personCredits.size >= 35) personCredits.delete(personCredits.keys().next().value);
    personCredits.set(chip.id, data);
    return data;
}

function castOrCrew(credits, role) {
    if (role === 'actor') return credits.cast || [];
    return (credits.crew || []).filter(entry => role === 'creator' ? /^(Creator|Series Creator)$/i.test(entry.job || '')
        : entry.job === 'Director');
}

async function exactSearchPeople(raw, filters, signal) {
    const checked = await Promise.all(filters.people.map(async chip => {
        const credits = await creditsFor(chip, signal);
        return new Set(castOrCrew(credits, chip.kind).map(entry => `${entry.media_type}:${entry.id}`));
    }));
    return raw.filter(item => checked.every(group => group.has(`${item.media_type}:${item.id}`)));
}

async function filmographySearch(filters, page, signal) {
    const credits = await Promise.all(filters.people.map(chip => creditsFor(chip, signal)));
    const filmographies = credits.map((entry, index) => castOrCrew(entry, filters.people[index].kind));
    const keys = filmographies.slice(1).map(entries => new Set(entries.map(item => `${item.media_type}:${item.id}`)));
    const matches = dedupeSearch(filmographies[0]).filter(item => keys.every(group => group.has(`${item.media_type}:${item.id}`)));
    matches.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
    return { raw: matches.slice((page - 1) * 24, page * 24), more: matches.length > page * 24 };
}

function filterResultFields(item, filters, media) {
    if (!media.includes(item.media_type)) return false;
    const index = item.media_type === 'movie' ? 2 : 3;
    if (!filters.genres.every(genre => (item.genre_ids || []).includes(genre[index]))) return false;
    if (filters.years.length) {
        const year = Number((item.release_date || item.first_air_date || '').slice(0, 4));
        if (!filters.years.some(from => year >= from && year < from + 10)) return false;
    }
    return true;
}

async function verifyResults(raw, filters, signal) {
    const needsDetails = filters.countries.length || filters.terms.length || Number.isFinite(filters.runtime);
    if (!needsDetails || !raw.length) return { items: raw, incomplete: false };
    const response = await batchSearch(raw.map(item => ({
        path: `${item.media_type}/${item.id}`, params: { language: 'ru-RU', ...(filters.terms.length ? { append_to_response: 'keywords' } : {}) }
    })), signal);
    let missingDetails = false;
    const items = raw.filter((item, index) => {
        const data = response.results[index];
        if (!data || data.error) return false;
        if (filters.countries.length) {
            const countries = data.origin_country?.length ? data.origin_country : (data.production_countries || []).map(country => country.iso_3166_1);
            if (!countries.length) missingDetails = true;
            if (!filters.countries.some(country => countries.includes(country))) return false;
        }
        if (Number.isFinite(filters.runtime)) {
            if (!(data.runtime > 0)) { missingDetails = true; return false; }
            if (data.runtime > filters.runtime) return false;
        }
        if (filters.terms.length && !data.keywords) missingDetails = true;
        const keywords = new Set((data.keywords?.keywords || data.keywords?.results || []).map(keyword => keyword.id));
        return filters.terms.every(group => group.some(id => keywords.has(id)));
    });
    return { items, incomplete: response.incomplete, missingDetails };
}

async function requestSearchPage(view, page, signal) {
    const intent = view.intent;
    const chips = filtersFor(view);
    const filters = await collectSearchFilters(chips, signal);
    const media = allowedSearchMedia(view.type, filters);
    if (!media.length || filters.unmatchedTopic) return { items: [], more: false };
    let raw, more, incomplete = false;
    if (intent?.exact?.length) {
        raw = intent.exact;
        if (filters.people.length) raw = await exactSearchPeople(raw, filters, signal);
        more = false;
        incomplete = intent.incomplete;
    } else if (filters.people.length && !intent?.unresolved && !intent?.unsupported) {
        ({ raw, more } = await filmographySearch(filters, page, signal));
    } else if (view.submitted && (!chips.length || intent?.unresolved || intent?.unsupported)) {
        const source = page === 1 && intent?.titleResult ? intent.titleResult : await multiSearch(view.submitted, page, signal);
        raw = source.items;
        more = source.more;
        incomplete = source.incomplete || intent?.incomplete;
    } else {
        const response = await batchSearch(media.map(mt => ({
            path: `discover/${mt}`, params: discoverSearchParams(mt, view, filters, page)
        })), signal);
        raw = response.results.flatMap((data, index) => (data?.results || []).map(item => ({ ...item, media_type: media[index] })));
        more = response.results.some(data => data?.total_pages > page);
        incomplete = response.incomplete;
    }
    raw = dedupeSearch(raw.filter(item => searchResultType(item, view.type) && filterResultFields(item, filters, media)));
    const verified = await verifyResults(raw, filters, signal);
    return { items: verified.items.map(item => tmdbItem(item, item.media_type)), more, incomplete: incomplete || verified.incomplete, missingDetails: verified.missingDetails };
}

function searchRegionCurrent(view, region) {
    return region.isConnected && state.view === 'discover' && view.key === catalogSearchView().key;
}

async function executeCatalogSearch(view, region, { append = false, retry = false } = {}) {
    view.controller?.abort();
    const controller = new AbortController();
    view.controller = controller;
    const current = () => view.controller === controller && searchRegionCurrent(view, region);
    const page = append ? view.nextPage : 1;
    if (!append && !retry) {
        view.results = [];
        view.nextPage = 1;
        view.more = false;
    }
    view.loading = true;
    view.error = false;
    paintSearchResults(view, region);
    try {
        if ((!view.intent || retry && view.intent.incomplete) && view.submitted) {
            const intent = await resolveSearchIntent(view, controller.signal);
            if (!current()) return;
            view.intent = intent;
            view.found = intent.found;
        }
        const result = await requestSearchPage(view, page, controller.signal);
        if (!current()) return;
        const seen = new Map((append ? view.results : []).map(item => [item.key, item]));
        result.items.forEach(item => seen.set(item.key, item));
        view.results = [...seen.values()];
        view.nextPage = result.incomplete ? page : page + 1;
        view.more = result.more;
        view.completed = true;
        view.partial = result.incomplete;
        view.missingDetails = result.missingDetails;
        view.lastAppend = append;
    } catch (error) {
        if (!current() || controller.signal.aborted) return;
        view.error = true;
        view.lastAppend = append;
    } finally {
        if (current()) {
            view.loading = false;
            paintSearchResults(view, region);
            requestAnimationFrame(restoreViewport);
        }
    }
}

function clearQueryIntent(view) {
    view.intent = null;
    view.completed = false;
    view.found = [];
    view.removed.clear();
    view.partial = false;
    view.missingDetails = false;
    view.error = false;
}

function searchOption(attributes, name, detail = '') {
    return `<button type="button" class="search-option" ${attributes}>
        <span>${escapeHtml(name)}</span>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}
    </button>`;
}

function searchChoice(chip) {
    return searchOption(`data-search-choice="${escapeHtml(chipKey(chip))}"`, chip.label);
}

function renderCatalogSearch() {
    const grid = $('contentGrid');
    const view = catalogSearchView();
    if (state.q && state.q !== view.submitted) {
        view.q = view.submitted = state.q;
        clearQueryIntent(view);
        view.results = [];
        view.nextPage = 1;
    }
    grid.className = 'catalog-search';
    grid.innerHTML = `<form class="catalog-search-form" role="search">
        <label class="sr-only" for="catalogQuery">Поиск по каталогу</label>
        <input id="catalogQuery" class="select" type="search" value="${escapeHtml(view.q)}" placeholder="Название, актёр, жанр, тема…" autocomplete="off">
        <button type="submit" class="btn-pill btn-pill-primary">Найти</button>
    </form>
    <div class="catalog-suggestions" hidden></div>
    <div class="search-nav">
        <div class="search-media" role="group" aria-label="Тип произведения">${[['all','Все'], ...Object.entries(DISCOVER_TYPES).map(([id, entry]) => [id, entry.label])]
            .map(([id, name]) => `<button type="button" data-search-type="${id}" class="search-type" aria-pressed="${view.type === id}">${name}</button>`).join('')}</div>
        <button type="button" class="search-filter-toggle" data-search-filters aria-expanded="false"
            aria-controls="catalogFilters">Фильтры <span data-filter-count hidden></span></button>
    </div>
    <section class="catalog-filter-panel" id="catalogFilters" aria-label="Фильтры каталога" hidden></section>
    <div class="search-results-status" id="catalogResultStatus" role="status" aria-atomic="true" tabindex="-1"></div>
    <div id="catalogResults"></div>`;
    const form = grid.querySelector('form');
    const input = $('catalogQuery');
    const region = $('catalogResults');
    const menu = $('catalogFilters');
    const filterToggle = grid.querySelector('[data-search-filters]');
    const suggestions = grid.querySelector('.catalog-suggestions');
    let timer;
    let suggestController;
    const closeFilters = () => {
        menu.hidden = true;
        view.personSuggestion?.abort();
        menu.replaceChildren();
        filterToggle.setAttribute('aria-expanded', 'false');
    };
    const submit = (query, manual) => {
        clearTimeout(timer);
        suggestController?.abort();
        suggestions.hidden = true;
        closeFilters();
        const newQuery = query.trim() !== view.submitted;
        if (manual) { view.manual = manual; clearQueryIntent(view); }
        view.q = view.submitted = query.trim();
        input.value = view.q;
        if (state.q !== view.submitted) {
            state = { ...state, q: view.submitted };
            history.replaceState(history.state, '', urlFor(state));
        }
        if (newQuery) clearQueryIntent(view);
        if (view.submitted) rememberSearch(view);
        if (view.submitted || filtersFor(view).length) executeCatalogSearch(view, region);
        else {
            view.controller?.abort();
            view.loading = false;
            view.results = [];
            paintSearchResults(view, region);
        }
    };
    form.onsubmit = event => { event.preventDefault(); submit(input.value); };
    input.oninput = () => {
        view.q = input.value;
        clearTimeout(timer);
        suggestController?.abort();
        if (view.loading) {
            view.controller?.abort();
            view.loading = false;
            paintSearchResults(view, region);
        }
        suggestions.hidden = true;
        if (!view.q.trim()) { submit(''); return; }
        if (view.q.trim().length >= 3) timer = setTimeout(async () => {
            const controller = new AbortController();
            view.suggestion = suggestController = controller;
            try {
                const data = await tmdbGet('search/multi', { query: view.q.trim(), language: 'ru-RU', include_adult: false }, controller.signal);
                if (controller.signal.aborted || !searchRegionCurrent(view, region)) return;
                const rows = (data.results || []).filter(item => !item.adult && ['movie','tv','person'].includes(item.media_type)).slice(0, 6);
                const labels = { movie: 'Фильм', tv: 'Сериал', person: 'Персона' };
                suggestions.innerHTML = rows.map(item => searchOption(
                    `data-suggestion="${escapeHtml(`${item.media_type}:${item.id}`)}"`,
                    item.title || item.name, labels[item.media_type]
                )).join('');
                suggestions.hidden = !rows.length;
                suggestions.onclick = event => {
                    const selected = event.target.closest('[data-suggestion]');
                    const item = rows.find(item => `${item.media_type}:${item.id}` === selected?.dataset.suggestion);
                    if (item) submit(item.title || item.name);
                };
            } catch { /* автодополнение не заменяет запущенный поиск */ }
        }, 350);
    };
    const add = chip => {
        const key = chipKey(chip);
        view.removed.delete(key);
        view.manual = [...view.manual.filter(entry => chipKey(entry) !== key), chip];
        if (view.intent?.unresolved) view.intent.unresolved = false;
        if (view.intent?.people?.length) view.intent.people = [];
        if (view.submitted) rememberSearch(view);
        closeFilters();
        clearTimeout(timer);
        suggestController?.abort();
        suggestions.hidden = true;
        input.blur();
        executeCatalogSearch(view, region);
        const status = $('catalogResultStatus');
        status.focus({ preventScroll: true });
        const position = status.getBoundingClientRect();
        if (position.top < $('header').getBoundingClientRect().bottom
                || position.bottom > (window.visualViewport?.height || innerHeight) * .55) {
            status.scrollIntoView({ block: 'start' });
        }
    };
    const selectCategory = key => {
        view.category = key;
        filterToggle.setAttribute('aria-expanded', 'true');
        menu.hidden = false;
        populateCategory(view, menu, add);
        paintSearchResults(view, region);
        menu.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    };
    filterToggle.onclick = () => {
        if (menu.hidden) selectCategory(view.category || 'genre');
        else {
            closeFilters();
            paintSearchResults(view, region);
        }
    };
    grid.querySelectorAll('[data-search-type]').forEach(button => {
        button.onclick = () => {
            if (button.dataset.searchType === view.type) return;
            view.type = button.dataset.searchType;
            grid.querySelectorAll('[data-search-type]').forEach(choice => choice.setAttribute('aria-pressed', String(choice === button)));
            if (view.submitted || filtersFor(view).length) executeCatalogSearch(view, region);
        };
    });
    region.onclick = event => {
        const action = event.target.closest('button');
        if (!action) return;
        const { searchPopular, searchHistory: historyIndex, searchRemove, searchCategory, searchPerson } = action.dataset;
        if (searchPopular !== undefined) return submit(popularSearches[Number(searchPopular)]);
        if (historyIndex !== undefined) {
            const entry = searchHistory(view)[Number(historyIndex)];
            if (entry) submit(entry.q, entry.filters);
            return;
        }
        if (action.hasAttribute('data-search-clear-history')) {
            try { localStorage.removeItem(`catalog-history:${view.context}`); } catch { /* недоступно */ }
            paintSearchResults(view, region);
        }
        if (searchCategory !== undefined) selectCategory(searchCategory);
        if (searchRemove !== undefined) {
            view.manual = view.manual.filter(chip => chipKey(chip) !== searchRemove);
            view.removed.add(searchRemove);
            if (!view.submitted && !filtersFor(view).length) submit(''); else executeCatalogSearch(view, region);
        }
        if (searchPerson !== undefined) {
            const chip = view.intent?.people.find(entry => chipKey(entry) === searchPerson);
            if (chip) add(chip);
        }
        if (action.hasAttribute('data-search-more')) executeCatalogSearch(view, region, { append: true });
        if (action.hasAttribute('data-search-retry')) executeCatalogSearch(view, region, { append: view.lastAppend, retry: true });
        if (action.hasAttribute('data-search-clear')) submit('', []);
    };
    if ((view.submitted || filtersFor(view).length) && !view.results.length && !view.error && !view.more && !view.completed) executeCatalogSearch(view, region);
    else { paintSearchResults(view, region); requestAnimationFrame(restoreViewport); }
}

function populateCategory(view, menu, onChoice) {
    const kind = view.category;
    const allTags = TASTE_TAGS.filter(tag => tag.group === 'themes' && (tag.keywords || tag.genres));
    const options = kind === 'genre' ? searchGenres.map(([id, name]) => makeChip(kind, id, name))
        : kind === 'country' ? searchCountries.map(([id, name]) => makeChip(kind, id, name))
        : kind === 'topic' ? allTags.map(topicChip)
        : kind === 'year' ? Array.from({ length: (Math.floor(new Date().getFullYear() / 10) * 10 - 1920) / 10 + 1 }, (_, index) => {
            const year = Math.floor(new Date().getFullYear() / 10) * 10 - index * 10;
            return makeChip(kind, year, `${year}-е`);
        }) : [];
    const person = kind === 'actor' || kind === 'director';
    view.personSuggestion?.abort();
    const categoryName = searchCategories.find(([key]) => key === kind)[1];
    menu.innerHTML = `<h2>Категории фильтров</h2>
        <nav class="search-category-nav" aria-label="Категории фильтров">${searchCategories.map(([key,name]) =>
        `<button type="button" data-search-category="${key}" aria-pressed="${key === kind}">${name}</button>`).join('')}</nav>
        <h3>${categoryName}</h3>
        ${person ? '<input class="select search-person-input" type="search" aria-label="Имя человека" placeholder="Имя или фамилия">' : ''}
        <div class="search-choices${person ? ' search-choices-people' : ''}" data-search-choices>${options.map(searchChoice).join('')}</div>`;
    menu.onclick = event => {
        const category = event.target.closest('[data-search-category]');
        if (category) {
            view.category = category.dataset.searchCategory;
            populateCategory(view, menu, onChoice);
            menu.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
            return;
        }
        const button = event.target.closest('[data-search-choice]');
        const chip = options.find(chip => chipKey(chip) === button?.dataset.searchChoice);
        if (chip) onChoice(chip);
    };
    if (!person) return;
    const input = menu.querySelector('input');
    const results = menu.querySelector('[data-search-choices]');
    let timer, controller;
    input.oninput = () => {
        clearTimeout(timer);
        controller?.abort();
        const q = input.value.trim();
        if (q.length < 2) { results.innerHTML = ''; return; }
        timer = setTimeout(async () => {
            if (!input.isConnected || menu.hidden) return;
            view.personSuggestion = controller = new AbortController();
            const signal = controller.signal;
            try {
                const matches = await findSearchPeople(q, signal);
                if (signal.aborted || !results.isConnected) return;
                options.splice(0, options.length, ...matches.map(match => personChip(match, kind)));
                results.innerHTML = options.map(searchChoice).join('') || '<p class="muted">Никого не нашли.</p>';
            } catch {
                if (!signal.aborted && results.isConnected) results.textContent = 'Не удалось найти людей. Измените запрос и попробуйте ещё раз.';
            }
        }, 350);
    };
}

function paintSearchResults(view, region) {
    const filters = filtersFor(view);
    const searchStatus = $('catalogResultStatus');
    const filterCount = document.querySelector('[data-filter-count]');
    filterCount.hidden = !filters.length;
    filterCount.textContent = filters.length;
    if (!view.submitted && !filters.length) {
        searchStatus.textContent = '';
        if (!$('catalogFilters').hidden) {
            region.replaceChildren();
            return;
        }
        const history = searchHistory(view);
        region.innerHTML = `
            ${history.length ? `<section class="search-history">
                <div class="search-history-heading"><h2>Недавние запросы</h2>
                    <button type="button" data-search-clear-history>Очистить</button></div>
                <div class="search-history-list">${history.map((item, i) =>
                    searchOption(`data-search-history="${i}"`, item.q)).join('')}</div>
            </section>` : ''}
            <div class="search-discovery">
                <section>
                    <h2>Исследуй кино</h2>
                    <div class="search-directory">${searchCategories.map(([key, name]) =>
                        searchOption(`data-search-category="${key}"`, name)).join('')}</div>
                </section>
                <section>
                    <h2>Популярные запросы</h2>
                    <div class="search-query-list">${popularSearches.map((name, index) =>
                        searchOption(`data-search-popular="${index}"`, name)).join('')}</div>
                </section>
            </div>`;
        return;
    }
    const intent = view.intent;
    const amount = view.results.length;
    const status = view.loading ? (amount ? 'Загружаем ещё…' : 'Ищем по каталогу…')
        : view.error ? (navigator.onLine ? 'Не удалось загрузить результаты.' : 'Нет подключения.')
        : amount ? `Показано ${amount} ${plural(amount, 'результат', 'результата', 'результатов')}`
        : view.more ? 'На этой странице совпадений нет.' : 'Ничего не найдено. Попробуйте изменить запрос или снять фильтр.';
    if (searchStatus.textContent !== status) searchStatus.textContent = status;
    const retry = view.error || view.partial ? '<button type="button" class="btn-ghost" data-search-retry>Повторить</button>' : '';
    const notice = intent?.unsupported ? '<p class="muted">Исключения по словам пока не поддерживаются. Показаны совпадения по названию.</p>'
        : intent?.unresolved ? '<p class="muted">Уточните остаток запроса или выберите подходящего человека.</p>'
        : view.missingDetails ? '<p class="muted">У части записей каталога недостаёт данных для выбранных фильтров.</p>' : '';
    region.innerHTML = `<div class="collection-tools">
        ${filters.map(chip => `<button type="button" class="btn-ghost" data-search-remove="${escapeHtml(chipKey(chip))}"
            aria-label="Снять фильтр ${escapeHtml(chip.label)}">${escapeHtml(chip.label)} ×</button>`).join('')}
        <button type="button" class="btn-ghost" data-search-clear>Очистить</button></div>
        ${notice}
        ${intent?.people?.length ? `<div class="search-choices search-choices-people">${intent.people.map(chip =>
            searchOption(`data-search-person="${escapeHtml(chipKey(chip))}"`, chip.label, chip.kind === 'director' ? 'Режиссёр' : 'Актёр')
        ).join('')}</div>` : ''}
        ${view.partial && !view.error && !view.loading ? '<p class="muted">Часть каталога не ответила.</p>' : ''}
        ${!view.loading ? retry : ''}
        <div class="grid">${view.results.map(item => { dcSeen.set(item.key, item); return tcard(item); }).join('')}
        ${view.loading ? dcSkeleton(view.results.length ? 3 : 8) : ''}</div>
        ${view.more && !view.loading && !view.error && !view.partial ? '<button type="button" class="btn-pill" data-search-more>Показать ещё</button>' : ''}`;
}

document.addEventListener('click', event => {
    const person = event.target.closest('[data-film-person]');
    if (!person) return;
    const { personRole, filmPerson, personName } = person.dataset;
    go({ ...stateFromUrl(''), view: 'discover', u: state.u, personFilter: `${personRole}:${filmPerson}`, personName });
});
