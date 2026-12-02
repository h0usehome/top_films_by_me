const RECS_TTL_MS = 6 * 60 * 60 * 1000;
const RECS_CACHE_VERSION = 2;
const REC_ROW_MIN = 10;
const REC_ROW_LIMIT = 16;
const REC_DEFAULTS = { hide_watched: true, hide_watchlist: true, trend_period: 'week' };
const recPreferences = new Map();
const recViews = new Map();
const recRequests = new Map();
let recVersion = 0;
let recRender = 0;

function invalidateRecommendations() {
    recVersion++;
    recRequests.clear();
}

function recommendationType() {
    return recViews.get(me.id) || 'movie';
}

async function loadRecPreferences(account) {
    if (!recPreferences.has(account)) {
        const promise = collectionRequest('recommendation_settings?select=hide_watched,hide_watchlist,trend_period')
            .then(rows => rows[0] || REC_DEFAULTS)
            .catch(error => {
                recPreferences.delete(account);
                if (error.code === 'PGRST205' || error.code === '42P01') return REC_DEFAULTS;
                throw error;
            });
        recPreferences.set(account, promise);
    }
    return recPreferences.get(account);
}

function matchesRecType(item, type) {
    return DISCOVER_TYPES[type].media.includes(item.mt) && item.cartoon === (type === 'animation');
}

function recEligible(item, settings) {
    const owned = findOwned(item);
    return !hiddenRecommendations().has(item.key)
        && (!settings.hide_watched || owned?.rating == null)
        && (!settings.hide_watchlist || !inWantList(owned));
}

function recommendationCandidates(results, media, type, strict = false) {
    return results.flatMap((response, index) => {
        const mt = media[index];
        return (response?.results || [])
            .filter(raw => !raw.adult && !(raw.genre_ids || []).includes(TV_MOVIE_GENRE) && (!strict || goodEnough(raw, mt)))
            .map(raw => tmdbItem(raw, mt)).filter(item => matchesRecType(item, type));
    });
}

async function recommendationBatch(plans, pages = 1) {
    const results = [];
    for (let i = 0; i < plans.length; i += 12) results.push(...await tmdbPages(plans.slice(i, i + 12), pages));
    if (results.some(item => !item || item.error) || results.length !== plans.length) throw new Error('Неполная выдача');
    return results;
}

const recCache = (key) => {
    try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
};
function storeRecCache(key, value) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* кэш необязателен */ }
}

async function resolveRecSeeds(seeds) {
    const missing = seeds.filter(seed => !seed.tmdb_id && seed.year);
    if (!missing.length) return seeds;
    const results = await recommendationBatch(missing.map(seed => ({
        path: 'search/multi', params: { query: seed.title, language: 'ru-RU', include_adult: false }
    })));
    return seeds.map(seed => {
        const index = missing.indexOf(seed);
        if (index < 0) return seed;
        const matches = (results[index]?.results || []).filter(raw => {
            const type = (raw.genre_ids || []).includes(16) ? 'cartoons' : raw.media_type === 'tv' ? 'series' : 'movies';
            return ['movie', 'tv'].includes(raw.media_type) && type === seed.type
                && [raw.title, raw.name, raw.original_title, raw.original_name].filter(Boolean)
                    .some(title => titleKey(title, (raw.release_date || raw.first_air_date || '').slice(0, 4)) === titleKey(seed.title, seed.year));
        });
        return matches.length === 1 ? { ...seed, tmdb_id: matches[0].id, tmdb_type: matches[0].media_type } : seed;
    });
}

async function buildRecommendationRows(type, settings, account) {
    const regional = { language: 'ru-RU' };
    const media = DISCOVER_TYPES[type].media;
    const typeName = { movie: 'movies', tv: 'series', animation: 'cartoons' }[type];
    const collection = items.filter(item => item.type === typeName);
    const rated = collection.filter(film => film.rating != null).length;
    const tags = tastes.tags.join(',');
    const rows = [];
    function row(key, title, promise, limit = REC_ROW_LIMIT) {
        rows.push({ key, title, promise, limit });
    }
    const catalog = (params, strict, pages = 4) => recommendationBatch(catalogRequests(type, params), pages)
        .then(results => recommendationCandidates(results, media, type, strict));
    const trendKey = `trends:${RECS_CACHE_VERSION}:${account}:${type}:${settings.trend_period}`;
    row('trend', 'Сейчас в тренде', recommendationBatch(media.map(mt => ({
        path: `trending/${mt}/${settings.trend_period}`, params: regional
    })), 4).then(results => {
        const entries = recommendationCandidates(results, media, type);
        storeRecCache(trendKey, { items: entries });
        return entries;
    }).catch(error => {
        const entries = recCache(trendKey)?.items;
        if (entries?.length) return { items: entries, stale: true };
        throw error;
    }));

    const groups = loadTasteRows(6, type, true, {}, 3);
    const from = new Date();
    from.setMonth(from.getMonth() - 9);
    const date = today();
    const since = from.toISOString().slice(0, 10);
    const freshFilters = {
        movie: { 'primary_release_date.gte': since, 'primary_release_date.lte': date },
        tv: { 'first_air_date.gte': since, 'first_air_date.lte': date }
    };
    const fresh = tags ? loadTasteRows(5, type, true, freshFilters, 3).then(results => mixTasteRows(results, 60))
        : Promise.resolve([]);
    const popularNew = () => recommendationBatch(media.map(mt => {
        const [plan] = catalogRequests(mt, {});
        return { ...plan, params: { ...plan.params, ...(type === 'animation' ? { without_genres: undefined, with_genres: 16 } : {}),
            ...freshFilters[mt], sort_by: 'popularity.desc' } };
    }), 5).then(results => recommendationCandidates(results, media, type));

    const affinity = (async () => {
        const lists = await loadPersonalCollections().catch(() => []);
        const members = new Set(lists.flatMap(list => list.entries.map(entry => String(entry.film_id))));
        for (const film of collection) {
            if (splitList(film.customlists).some(name => name !== WANT_LIST)) members.add(String(film.id));
        }
        const source = collection
            .map(film => ({ film, weight: film.rating >= 9 ? 2.3 : film.rating >= 7 ? 1.2
                : film.rating != null && film.rating <= 4 ? -1.1
                : film.rating == null && (inWantList(film) || members.has(String(film.id))) ? .35 : 0 }))
            .filter(seed => seed.weight !== 0);
        const positive = source.filter(seed => seed.weight > 0)
            .sort((a, b) => b.weight - a.weight || dailyRandom(b.film.id) - dailyRandom(a.film.id)).slice(0, Math.min(9, 3 + Math.ceil(rated / 5)));
        const chosen = [...positive, ...source.filter(seed => seed.weight < 0).slice(0, 3)];
        const ready = (await resolveRecSeeds(chosen.map(seed => seed.film)))
            .map((film, index) => ({ film, weight: chosen[index].weight }))
            .filter(seed => seed.film.tmdb_id);
        const result = await recommendationBatch(ready.map(seed => {
            const [mt, id] = catalogKeyFor(seed.film).split(':');
            return { path: `${mt}/${id}/recommendations`, params: regional };
        }), 2);
        const scores = new Map();
        const because = [];
        const weights = genreWeights(collection, members);
        ready.forEach(({film, weight}, index) => {
            const [mt] = catalogKeyFor(film).split(':');
            const entries = recommendationCandidates([result[index]], [mt], type, true);
            if (film.rating >= 7) because.push({ tagId: String(film.id), title: `Потому что вам понравилось «${film.title}»`, items: entries });
            entries.forEach((item, rank) => {
                const entry = scores.get(item.key) || { item, score: 0, positive: false };
                entry.score += weight * 25 / (25 + rank);
                if (weight > 0) {
                    entry.positive = true;
                    if (film.rating >= 7 && !entry.item.reason) entry.item = { ...entry.item, reason: `Похоже на «${film.title}»` };
                }
                scores.set(item.key, entry);
            });
        });
        const sorted = [...scores.values()].filter(entry => entry.positive && entry.score > 0)
            .sort((a, b) => (b.score + .2 * genreAffinity(b.item.genres, weights)) - (a.score + .2 * genreAffinity(a.item.genres, weights)));
        return { items: sorted.map(entry => entry.item), because: because.slice(0, 2) };
    })();

    row('personal', 'Специально для вас', Promise.allSettled([affinity, groups]).then(([scored, themes]) => {
        if (scored.status === 'rejected' && themes.status === 'rejected') throw scored.reason;
        const personal = scored.value?.items || [];
        const interests = mixTasteRows(themes.value || [], 60);
        const step = Math.min(6, 2 + Math.floor(rated / 8));
        const mixed = [];
        for (let p = 0, i = 0; p < personal.length || i < interests.length;) {
            mixed.push((mixed.length % step === step - 1 || p >= personal.length) && i < interests.length ? interests[i++] : personal[p++]);
        }
        return mixed;
    }));
    row('fresh', tags ? 'Новинки по вашим интересам' : 'Популярные новинки', tags ? fresh.then(async entries => {
        const unique = new Set(entries.filter(item => recEligible(item, settings)).map(item => item.key));
        return unique.size >= REC_ROW_MIN ? { items: entries } : { title: 'Популярные новинки', items: await popularNew() };
    }) : popularNew());
    row('because', 'Потому что вам понравилось', affinity.then(result => ({ groups: result.because })));
    row('themes', 'По вашим интересам', groups.then(result => ({ groups: result.slice(0, 4) })));
    row('gems', 'Скрытые жемчужины', catalog({ sort_by: 'vote_average.desc', 'vote_count.gte': 80,
        'vote_count.lte': 1200, 'vote_average.gte': 7.2 }, true, 5));
    row('cult', 'Культовое кино', catalog({ sort_by: 'vote_count.desc' }, true, 8), 20);
    return Promise.all(rows.map(async ({ key, title, promise, limit }) => {
        try {
            const result = await promise;
            return { key, title, limit, ...(Array.isArray(result) ? { items: result } : result) };
        } catch { return { key, title, limit, error: true }; }
    }));
}

async function recData(type, settings, account, force) {
    const key = `${account}:${type}:${settings.trend_period}:${Number(settings.hide_watched)}:${Number(settings.hide_watchlist)}`;
    const signature = JSON.stringify([RECS_CACHE_VERSION, today(), recVersion, tastes.tags,
        items.map(item => [item.id, item.rating, item.customlists]).sort(), [...hiddenRecommendations()].sort()]);
    const requestKey = `${key}:${signature}`;
    if (force || !recRequests.has(requestKey)) {
        const cached = recCache(`recommendations:${key}`);
        const fresh = cached?.signature === signature && Date.now() - cached.at < RECS_TTL_MS && !cached.rows.some(row => row.error || row.stale);
        const promise = !force && fresh ? Promise.resolve(cached.rows) : buildRecommendationRows(type, settings, account)
            .then(rows => {
                if (!rows.every(row => row.error)) storeRecCache(`recommendations:${key}`, { at: Date.now(), signature, rows });
                return rows;
            });
        recRequests.set(requestKey, { promise, at: Date.now(), snapshot: cached?.signature === signature ? cached.rows : null });
    } else if (Date.now() - recRequests.get(requestKey).at >= RECS_TTL_MS) {
        return recData(type, settings, account, true);
    }
    return recRequests.get(requestKey);
}

function recRowMarkup(rows, settings) {
    const seen = new Set();
    const section = ({ key, title, items = [], error, stale, limit }) => {
        const eligible = new Map();
        for (const item of items) {
            if (seen.has(item.key) || eligible.has(item.key) || !recEligible(item, settings)) continue;
            eligible.set(item.key, item);
            if (eligible.size >= limit) break;
        }
        if (eligible.size < REC_ROW_MIN && !error && !stale) return '';
        const selected = eligible.size >= REC_ROW_MIN ? [...eligible.values()] : [];
        for (const item of selected) {
            seen.add(item.key);
            dcSeen.set(item.key, item);
        }
        const retry = error || stale ? `<button type="button" class="btn-ghost" data-rec-retry>Повторить</button>` : '';
        const status = error || stale ? `<p role="status">${error ? (navigator.onLine ? 'Ряд не загрузился.' : 'Нет подключения.') : 'Показаны ранее загруженные тренды.'} ${retry}</p>` : '';
        return `<section class="home-section" data-rec-row="${escapeHtml(key)}">${status}
            ${discoverShelf(title, selected.map(item => tcard(item, item.reason)).join(''))}</section>`;
    };
    return rows.map(row => row.groups ? row.groups.map(group =>
        section({ ...row, ...group, key: `${row.key}:${group.tagId}` })).join('') : section(row)).join('');
}

const displayedRecommendations = new WeakMap();

async function retryRecommendationRow(button) {
    const region = button.closest('#recRows');
    const section = button.closest('[data-rec-row]');
    const displayed = region && displayedRecommendations.get(region);
    if (!section || !displayed) { renderRecs(true); return; }
    const key = section.dataset.recRow.split(':')[0];
    button.disabled = true;
    try {
        const { type, settings, account, rows } = displayed;
        const result = await recData(type, settings, account, true);
        const replacement = (await result.promise).find(row => row.key === key);
        if (!region.isConnected || !isMine() || me.id !== account || recommendationType() !== type || !replacement) return;
        const refreshed = rows.map(row => row.key === key ? replacement : row);
        const vertical = window.scrollY;
        const horizontal = new Map([...region.querySelectorAll('[data-rec-row]')].map(row => [
            row.dataset.recRow, row.querySelector('.home-row')?.scrollLeft || 0
        ]));
        const hint = region.querySelector('[data-rec-hint]')?.outerHTML || '';
        region.innerHTML = hint + recRowMarkup(refreshed, settings);
        displayedRecommendations.set(region, { ...displayed, rows: refreshed });
        for (const row of region.querySelectorAll('[data-rec-row]')) {
            const rail = row.querySelector('.home-row');
            if (rail) rail.scrollLeft = horizontal.get(row.dataset.recRow) || 0;
        }
        window.scrollTo(0, vertical);
        region.querySelector(`[data-rec-row="${CSS.escape(key)}"] [data-rec-retry]`)?.focus({ preventScroll: true });
        markScrollableRows();
    } catch {
        if (button.isConnected) toast('Не удалось обновить ряд.');
    } finally { button.disabled = false; }
}

async function renderRecs(force = false) {
    const grid = $('contentGrid');
    grid.className = 'recs';
    if (!isMine()) { grid.innerHTML = needOwnCollectionHtml(); return; }
    const account = me.id;
    const type = recommendationType();
    const oldRegion = $('recRows');
    const displayed = oldRegion && displayedRecommendations.get(oldRegion);
    if (displayed?.account === account && displayed.type === type && !pendingViewport) {
        rememberViewport(state);
        pendingViewport = viewportKey(state);
    }
    const token = ++recRender;
    const current = () => token === recRender && state.view === 'recs' && me?.id === account && isMine();
    grid.innerHTML = `<div class="collection-tools">
        <div class="library-segments" role="group" aria-label="Тип контента">
            ${Object.entries(DISCOVER_TYPES).map(([id, entry]) => `<button type="button" class="btn-ghost" data-rec-type="${id}"
                aria-pressed="${type === id}">${entry.label}</button>`).join('')}
        </div>
        </div>${tasteSummaryHtml()}<div id="recRows"><div class="grid">${dcSkeleton(8)}</div></div>`;
    const region = $('recRows');
    try {
        const settings = await loadRecPreferences(account);
        if (!current()) return;
        const data = await recData(type, settings, account, force);
        if (!current()) return;
        if (data.snapshot) region.innerHTML = recRowMarkup(data.snapshot, settings);
        const rows = await data.promise;
        if (!current()) return;
        const positions = new Map([...region.querySelectorAll('[data-rec-row]')].map(row => [row.dataset.recRow, row.querySelector('.home-row')?.scrollLeft || 0]));
        const hint = items.some(film => film.rating != null && film.type === { movie:'movies', tv:'series', animation:'cartoons' }[type]) ? ''
            : '<p class="muted" data-rec-hint>Знакомимся с вашим вкусом. <a href="?view=discover" data-nav>Оценить фильмы</a> или <a href="?view=tastes" data-nav>указать интересы</a>.</p>';
        displayedRecommendations.set(region, { type, settings, account, rows });
        region.innerHTML = hint + (recRowMarkup(rows, settings) || '<p class="empty-state">Подходящих рекомендаций пока нет.</p>');
        region.querySelectorAll('[data-rec-row]').forEach(row => {
            const rail = row.querySelector('.home-row');
            if (rail) rail.scrollLeft = positions.get(row.dataset.recRow) || 0;
        });
        markScrollableRows();
        requestAnimationFrame(restoreViewport);
    } catch {
        if (current()) region.innerHTML = '<p class="empty-state error">Не удалось загрузить рекомендации. <button type="button" class="btn-ghost" data-rec-retry>Повторить</button></p>';
    }
}

async function openRecSettings(trigger) {
    const account = me.id;
    const dialog = setupCollectionDialog('Настройки рекомендаций', trigger);
    const body = $('collectionDialogBody');
    try {
        const settings = await loadRecPreferences(account);
        if (!dialog.open || me?.id !== account) return;
        body.innerHTML = `<form class="collection-editor">
            <label><span><input type="checkbox" name="hide_watched"${settings.hide_watched ? ' checked' : ''}> Скрывать просмотренное</span></label>
            <label><span><input type="checkbox" name="hide_watchlist"${settings.hide_watchlist ? ' checked' : ''}> Скрывать «Хочу посмотреть»</span></label>
            <label>Период трендов<select name="trend_period" class="select"><option value="day">День</option><option value="week">Неделя</option></select></label>
            <p role="status" class="collection-feedback"></p>
            <button type="button" class="btn-ghost" data-rec-reset>Сбросить настройки</button>
            <button type="submit" class="btn-pill btn-pill-primary">Сохранить</button>
        </form>`;
        const form = body.querySelector('form');
        form.elements.trend_period.value = settings.trend_period;
        form.querySelector('[data-rec-reset]').onclick = () => {
            form.elements.hide_watched.checked = REC_DEFAULTS.hide_watched;
            form.elements.hide_watchlist.checked = REC_DEFAULTS.hide_watchlist;
            form.elements.trend_period.value = REC_DEFAULTS.trend_period;
        };
        form.onsubmit = async event => {
            event.preventDefault();
            if (!isMine() || me.id !== account || event.submitter.disabled) return;
            event.submitter.disabled = true;
            const next = {
                hide_watched: form.elements.hide_watched.checked,
                hide_watchlist: form.elements.hide_watchlist.checked,
                trend_period: form.elements.trend_period.value
            };
            try {
                const token = await myToken();
                await collectionRpc('save_recommendation_settings', next, token);
                recPreferences.set(account, Promise.resolve(next));
                if (form.isConnected && dialog.open) dialog.close();
                if (state.view === 'recs' && isMine() && me.id === account) renderRecs();
            } catch {
                form.querySelector('[role="status"]').textContent = 'Не удалось сохранить настройки. Попробуйте ещё раз.';
            } finally {
                event.submitter.disabled = false;
            }
        };
    } catch (error) {
        if (dialog.open) showCollectionError(body, error, () => openRecSettings(trigger));
    }
}

document.addEventListener('click', event => {
    if (!isMine()) return;
    const settings = event.target.closest('[data-rec-settings]');
    if (settings) { openRecSettings(settings); return; }
    if (state.view !== 'recs') return;
    const type = event.target.closest('[data-rec-type]');
    if (type && type.dataset.recType !== recommendationType()) {
        rememberViewport(state);
        recViews.set(me.id, type.dataset.recType);
        pendingViewport = viewportKey(state);
        renderRecs();
        $('contentGrid').querySelector('[aria-pressed="true"]')?.focus();
    }
    const retry = event.target.closest('[data-rec-retry]');
    if (retry) retryRecommendationRow(retry);
});
