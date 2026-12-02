// Быстрое добавление фильмов и рекомендации — только для своей коллекции.
//
// «Найти» (?view=discover):
//   подборки и поиск фильмов, сериалов и мультфильмов; нажал на постер —
//   поставил оценку 1–10 или отложил в список «Хочу посмотреть».
// «Рекомендации» (?view=recs):
//   пока коллекция пуста — тренды и самое известное; дальше — похожие на то,
//   что оценено на 7+, и лучшее в любимом жанре.
//
// Данные TMDB идут через Edge Function «tmdb» (tmdb-helper.js), запись —
// напрямую в Supabase с токеном пользователя (RLS: только своё).

const WANT_LIST = 'Хочу посмотреть';
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500';

const TV_DISCOVER_GENRES = new Set([16, 18, 35, 37, 80, 99, 9648, 10751, 10759, 10762, 10765, 10768]);

// Жанры коллекции → id жанров фильмов TMDB (для «Лучшее в жанре…»)
const GENRE_IDS = {
    'Комедия': 35, 'Боевик': 28, 'Драма': 18, 'Фантастика': 878, 'Триллер': 53, 'Ужасы': 27, 'Мелодрама': 10749,
    'Детектив': 9648, 'Приключения': 12, 'Фэнтези': 14, 'Криминал': 80, 'Семейный': 10751, 'Мюзикл': 10402,
    'Военный': 10752, 'История': 36, 'Вестерн': 37, 'Мультфильм': 16
};
const DISCOVER_TYPES = {
    movie: { label: 'Фильмы', cult: 'Культовые фильмы', media: ['movie'] },
    tv: { label: 'Сериалы', cult: 'Культовые сериалы', media: ['tv'] },
    animation: { label: 'Мультфильмы', cult: 'Культовые мультфильмы', media: ['movie', 'tv'] }
};
const dcSeen = new Map();      // key → данные TMDB карточки на экране
const dcPending = new Map();   // key → { rating, want } пока запись сохраняется
let dcSheet = null;            // карточка, открытая в меню оценки

// ---------- Данные ----------

async function tmdbBatch(requests, signal) {
    const { results } = await tmdbProxy({ action: 'batch', requests }, signal);
    return results || [];
}

async function tmdbPages(requests, pages) {
    const first = await tmdbBatch(requests);
    const extra = requests.flatMap((request, index) => {
        const count = Math.min(pages, first[index]?.total_pages || 1);
        return Array.from({ length: count - 1 }, (_, offset) => ({
            index, request: { ...request, params: { ...request.params, page: offset + 2 } }
        }));
    });
    for (let offset = 0; offset < extra.length; offset += 12) {
        const chunk = extra.slice(offset, offset + 12);
        const responses = await tmdbBatch(chunk.map(entry => entry.request)).catch(() => []);
        chunk.forEach(({ index }, i) => {
            if (responses[i]?.results && first[index]?.results) first[index].results.push(...responses[i].results);
        });
    }
    return first;
}

function tmdbItem(raw, mt) {
    const date = raw.release_date || raw.first_air_date || '';
    const item = {
        key: `${mt}:${raw.id}`,
        id: raw.id,
        mt,
        title: raw.title || raw.name || '',
        year: date.slice(0, 4),
        poster: raw.poster_path ? TMDB_IMG + raw.poster_path : '',
        overview: raw.overview || '',
        vote: raw.vote_average ? Math.round(raw.vote_average * 10) / 10 : null,
        votes: raw.vote_count || 0,
        genres: raw.genre_ids || [],
        lang: raw.original_language || '',
        cartoon: (raw.genre_ids || []).includes(16)
    };
    dcSeen.set(item.key, item);
    return item;
}

// Только фильмы и сериалы с постером, которых ещё нет в коллекции
const TV_MOVIE_GENRE = 10770;

// Отсекаем телефильмы и малоизвестное с низким рейтингом — TMDB любит их подмешивать
function goodEnough(raw, mt, minVotes) {
    if (!raw.poster_path || raw.adult || (raw.genre_ids || []).includes(TV_MOVIE_GENRE)) return false;
    return (raw.vote_count || 0) >= (minVotes ?? (mt === 'tv' ? 80 : 150)) && (raw.vote_average || 0) >= 6.2;
}

function cleanResults(data, mt, limit = 20, strict = true, minVotes, allowOwned = false) {
    return (data?.results || [])
        .map(raw => ({ raw, mt: raw.media_type || mt }))
        .filter(({ raw, mt }) => (mt === 'movie' || mt === 'tv') && raw.poster_path && !raw.adult
            && !(raw.genre_ids || []).includes(TV_MOVIE_GENRE) && (!strict || goodEnough(raw, mt, minVotes)))
        .map(({ raw, mt }) => tmdbItem(raw, mt))
        .filter(r => (allowOwned || !findOwned(r)) && !hiddenRecommendations().has(r.key))
        .slice(0, limit);
}

const dcTypeName = (r) => r.cartoon ? 'Мультфильм' : r.mt === 'tv' ? 'Сериал' : 'Фильм';
const titleKey = (title, year) => `${normalizeSearch(title).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}|${year || ''}`;

// Есть ли фильм в коллекции: по id TMDB, а у старых записей — по названию и году
function findOwned(r) {
    const pending = dcPending.get(r.key);
    if (pending) return { pending: true, rating: pending.rating, customlists: pending.want ? WANT_LIST : '' };
    const exact = items.find(i => catalogKeyFor(i) === r.key);
    if (exact || !r.year) return exact || null;
    const byTitle = titleKey(r.title, r.year);
    const type = r.cartoon ? 'cartoons' : r.mt === 'tv' ? 'series' : 'movies';
    const legacy = items.filter(i => !i.tmdb_id && i.type === type && titleKey(i.title, i.year) === byTitle);
    return legacy.length === 1 ? legacy[0] : null;
}

const inWantList = (item) => splitList(item?.customlists).includes(WANT_LIST);

async function dbWrite(method, path, body) {
    const token = await myToken();
    if (!token) throw new Error('нужно войти через Telegram');
    if (method !== 'DELETE') return collectionItemRequest(path, COLLECTION_RETURN_FIELDS, {
        method, token, body: JSON.stringify(body)
    });
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        method,
        headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${token}`,
            Prefer: 'return=minimal'
        }
    });
    if (!res.ok) throw new Error(`ошибка сервера ${res.status}`);

}

// ---------- Добавление и оценка ----------

async function addFromTmdb(r, { rating = null, want = false, review = '' }) {
    if (dcPending.has(r.key)) return;
    dcPending.set(r.key, { rating, want });
    refreshCards(r.key);
    try {
        let d = null;
        try { d = await filmMetadata(r.key); } catch { /* сохраним то, что уже известно */ }
        const payload = catalogPayload(r, d);
        const token = await myToken();
        if (!token) throw new Error('Нужно войти заново');
        const ownerId = owner?.id;
        let row;
        try {
            row = await collectionRpc('save_catalog_entry', {
                entry: payload, new_rating: rating, watched_later: want, new_review: review || null
            }, token);
        } catch (error) {
            if (error.code !== 'PGRST202') throw error;
            [row] = await dbWrite('POST', 'collection', {
                ...payload, rating, customlists: want ? WANT_LIST : '', review, rewatch: false
            });
        }
        if (owner?.id !== ownerId || !isMine()) return false;
        mergeCollectionItem(row);
        onItemsChanged();
        if (want) toast('Добавлено в «Хочу посмотреть»', true);
        window.tgApp?.HapticFeedback?.notificationOccurred?.('success');
        return true;
    } catch (err) {
        console.error(err);
        toast(`Не получилось добавить «${r.title}»: ${err.message}`);
    } finally {
        dcPending.delete(r.key);
        refreshCards(r.key);
    }
}

async function updateOwned(item, patch, r) {
    if (filmWrites.has(item.id)) return false;
    filmWrites.add(item.id);
    const before = { ...item };
    try {
        const [row] = await dbWrite('PATCH', `collection?id=eq.${encodeURIComponent(item.id)}`, patch);
        if (!row) throw new Error('Запись не найдена');
        Object.assign(item, row);
        if (Object.hasOwn(patch, 'review')) {
            item.details = { description: row.description || '', review: patch.review };
        }
        onItemsChanged();
        if (!inWantList(before) && inWantList(item)) toast('Добавлено в «Хочу посмотреть»', true);
        return true;
    } catch (err) {
        toast(`Не получилось сохранить: ${err.message}`);
        return false;
    } finally {
        filmWrites.delete(item.id);
        if (r) refreshCards(r.key);
    }
}

async function removeOwned(item, r) {
    try {
        await dbWrite('DELETE', `collection?id=eq.${encodeURIComponent(item.id)}`);
        items = items.filter(i => i !== item);
        onItemsChanged();
        toast(`«${item.title}» удалён из коллекции`);
    } catch (err) {
        toast(`Не получилось удалить: ${err.message}`);
    }
    if (r) refreshCards(r.key);
}

function rate(r, rating) {
    const owned = findOwned(r);
    if (owned?.pending) return;
    // Посмотрел то, что откладывал, — убираем из «Хочу посмотреть»
    return owned ? updateOwned(owned, watchedPatch(owned, rating), r) : addFromTmdb(r, { rating });
}

function watchedPatch(item, rating) {
    return { rating, customlists: splitList(item.customlists).filter(name => name !== WANT_LIST).join(', ') };
}

function toggleWant(r) {
    const owned = findOwned(r);
    if (owned?.pending) return;
    if (!owned) return addFromTmdb(r, { want: true });
    const lists = splitList(owned.customlists);
    const next = inWantList(owned) ? lists.filter(n => n !== WANT_LIST) : [...lists, WANT_LIST];
    return updateOwned(owned, { customlists: next.join(', ') }, r);
}

function onItemsChanged() {
    renderSidebarLists();
    renderGenreOptions();
    invalidateRecommendations();
}

// ---------- Карточка TMDB ----------

function tcard(r, reason = '') {
    const owned = findOwned(r);
    const mark = owned?.pending ? '<span class="tcard-mark is-busy" aria-hidden="true"></span>'
        : owned?.rating != null ? `<span class="tcard-mark is-rated">★ ${escapeHtml(owned.rating)}</span>`
        : '';
    const saved = inWantList(owned);
    const label = [r.title, r.year, owned?.rating != null ? `ваша оценка ${owned.rating}` : ''].filter(Boolean).join(', ');
    return `
    <article class="tcard${owned ? ' is-owned' : ''}" data-tkey="${escapeHtml(r.key)}" data-reason="${escapeHtml(reason)}">
        <button type="button" class="tcard-btn" data-dc-pick="${escapeHtml(r.key)}" aria-label="${escapeHtml(label)}">
            ${posterImg(r.poster, { alt: '' })}
            <span class="tcard-caption">
                <span class="tcard-title">${escapeHtml(r.title)}</span>
                <span class="tcard-meta">${escapeHtml([r.year, dcTypeName(r)].filter(Boolean).join(' • '))}</span>
                ${reason ? `<span class="tcard-reason">${escapeHtml(reason)}</span>` : ''}
            </span>
            ${mark}
        </button>
        <button type="button" class="card-more" data-dc-menu="${escapeHtml(r.key)}" aria-label="Действия: ${escapeHtml(r.title)}">⋯</button>
        ${!mark && isMine() ? `<button class="tcard-mark tcard-save film-bookmark${saved ? ' is-saved' : ''}" type="button"
            data-quick-watch="${escapeHtml(r.key)}" aria-pressed="${saved}" aria-label="${saved ? 'Убрать из списка' : 'Хочу посмотреть'}">${BOOKMARK_ICON}</button>` : ''}
    </article>`;
}

function refreshCards(key) {
    const r = dcSeen.get(key);
    if (!r) return;
    document.querySelectorAll(`.tcard[data-tkey="${CSS.escape(key)}"]`).forEach(el => {
        el.outerHTML = tcard(r, el.dataset.reason || '');
    });
}

// ---------- Меню оценки ----------

function openPickSheet(r, recommendation = state.view === 'recs') {
    if (!r) return;
    if (!$('sheetOverlay').hidden) closeSheet(true);
    dcSheet = r;
    const owned = findOwned(r);
    const meta = [r.year, dcTypeName(r), r.vote ? `TMDB ★ ${r.vote}` : ''].filter(Boolean).join(' • ');
    const rated = owned?.rating != null;
    const hidden = hiddenRecommendations().has(r.key);
    showSheet(`
        <div class="sheet-head">
            ${posterImg(r.poster, { size: 'small', lazy: false, cls: 'sheet-poster' })}
            <div class="sheet-head-text">
                <div class="sheet-title">${escapeHtml(r.title)}</div>
                <div class="sheet-meta">${escapeHtml(meta)}</div>
            </div>
        </div>
        ${r.overview ? `<p class="pick-overview">${escapeHtml(r.overview)}</p>` : ''}
        ${isMine() ? `<div class="pick-label">${rated ? 'Ваша оценка' : 'Смотрели? Поставьте оценку'}</div>
        <div class="rate-row" role="group" aria-label="Оценка от 1 до 10">
            ${Array.from({ length: 10 }, (_, i) => i + 1).map(n =>
                `<button type="button" class="rate-btn${owned?.rating === n ? ' active' : ''}" data-dc-rate="${n}">${n}</button>`).join('')}
        </div>` : ''}
        <div class="sheet-actions">
            ${rated || !isMine() ? '' : `<button type="button" class="sheet-btn${inWantList(owned) ? ' is-on' : ''}" data-dc-want>
                🔖 ${inWantList(owned) ? 'В списке «Хочу посмотреть»' : 'Хочу посмотреть'}</button>`}
            <button type="button" class="sheet-btn" data-dc-trailer>▶ Трейлер</button>
            ${isMine() && !owned?.pending ? '<button type="button" class="sheet-btn" data-dc-review aria-expanded="false" aria-controls="dcReviewForm">Написать рецензию</button>' : ''}
            ${isMine() && !owned?.pending ? '<button type="button" class="sheet-btn" data-collection-add>Добавить в подборку</button>' : ''}
            ${owned?.id && !owned.personal_only ? `<button type="button" class="sheet-btn" data-share="${escapeHtml(owned.id)}">Поделиться</button>` : ''}
            <button type="button" class="sheet-btn" data-dc-open="${owned?.id ? escapeHtml(owned.id) : ''}">Открыть карточку</button>
            ${owned?.id ? `${isMine() ? '<button type="button" class="sheet-btn sheet-btn-danger" data-dc-remove>Удалить из коллекции</button>' : ''}` : ''}
        </div>
        ${isMine() && !owned?.pending ? `
            <form class="film-review" id="dcReviewForm" hidden>
                <textarea name="review" rows="4" aria-label="Рецензия" placeholder="Ваше мнение о просмотренном" required></textarea>
                <select class="select" name="rating" aria-label="Оценка для рецензии" required>
                    <option value="">Поставьте оценку</option>
                    ${Array.from({ length: 10 }, (_, index) => index + 1).map(n =>
                        `<option${Number(owned?.rating) === n ? ' selected' : ''}>${n}</option>`).join('')}
                </select>
                <button type="submit" class="btn-pill btn-pill-primary">Сохранить рецензию</button>
            </form>` : ''}
        ${recommendation && isMine() ? `<button type="button" class="sheet-cancel" data-dc-recommend>${hidden ? 'Снова советовать' : 'Не советовать'}</button>` : ''}
        <button type="button" class="sheet-cancel" data-sheet-action="close">Закрыть</button>`, 'Оценка фильма');
}

async function togglePickReview(button) {
    const form = $('dcReviewForm');
    const owned = findOwned(dcSheet);
    const review = form.elements.review;
    form.hidden = !form.hidden;
    button.setAttribute('aria-expanded', String(!form.hidden));
    if (form.hidden) return;
    if (owned && !form.dataset.loaded && !review.disabled) {
        review.disabled = true;
        form.querySelector('[type="submit"]').disabled = true;
        try {
            review.value = (await loadDetails(owned)).review;
            form.dataset.loaded = '1';
        } catch {
            form.hidden = true;
            button.setAttribute('aria-expanded', 'false');
            toast('Не удалось загрузить рецензию. Попробуйте ещё раз.');
        } finally {
            review.disabled = false;
            form.querySelector('[type="submit"]').disabled = false;
        }
    }
    if (form.isConnected && !form.hidden && !review.disabled) review.focus();
}

async function savePickReview(form, button) {
    const r = dcSheet;
    if (!r || !isMine() || button.disabled) return;
    const owned = findOwned(r);
    if (owned?.pending) return;
    const review = form.elements.review.value.trim();
    if (!review) { toast('Введите текст рецензии'); return; }
    const rating = Number(form.elements.rating.value);
    if (!Number.isInteger(rating) || rating < 1 || rating > 10) return;
    button.disabled = true;
    try {
        const saved = owned
            ? await updateOwned(owned, { ...watchedPatch(owned, rating), review }, r)
            : await addFromTmdb(r, { rating, review });
        if (!saved) return;
        if (form.isConnected && dcSheet === r) {
            closeSheet(true);
            if (state.catalog === r.key) showCatalogFilm(r.key, filmModalToken, '[data-catalog-review]');
        }
        toast('Рецензия сохранена');
    } finally {
        button.disabled = false;
    }
}

// То же нижнее меню, что и у карточек коллекции (кнопка «Назад» и Esc его закрывают)
function showSheet(html, label) {
    const overlay = $('sheetOverlay');
    if (!overlay.hidden) closeSheet(true);
    sheetItem = null;
    sheetTrigger = document.activeElement;
    $('sheetBody').innerHTML = html;
    overlay.querySelector('.sheet').setAttribute('aria-label', label);
    overlay.hidden = false;
    lockScroll();
    window.tgApp?.HapticFeedback?.impactOccurred('light');
    requestAnimationFrame(() => { overlay.classList.add('active'); notifyChange(); });
    overlay.querySelector('.sheet').focus({ preventScroll: true });
}

async function playTrailer(r) {
    toast('Ищу трейлер…');
    try {
        const trailer = await findTrailerForTmdbItem(r.id, r.mt);
        if (trailer) openTrailer(`https://www.youtube.com/watch?v=${trailer.key}`);
        else toast('Трейлер не найден');
    } catch {
        toast('Не удалось загрузить трейлер');
    }
}

// ---------- «Добавить фильмы» ----------

function needOwnCollectionHtml() {
    return me
        ? `<div class="empty-state">Добавлять и получать рекомендации можно в своей коллекции.<br>
            <a class="btn-pill btn-pill-primary" href="./" data-nav data-mine>Моя коллекция</a></div>`
        : `<div class="empty-state welcome">
            <div class="welcome-emoji">🎬</div>
            <h2>Своя коллекция фильмов</h2>
            <p>Откройте приложение в Telegram — аккаунт создастся сам, регистрироваться не нужно.</p>
            ${TG_BOT_URL ? `<a class="btn-pill btn-pill-primary" href="${escapeHtml(TG_BOT_URL)}" target="_blank" rel="noopener">Открыть в Telegram</a>` : ''}
        </div>`;
}

// Карточки TMDB без телефильмов и без постера (уже добавленные — с отметкой)
function browseItems(data, mt) {
    return (data?.results || [])
        .filter(raw => raw.poster_path && !raw.adult && !(raw.genre_ids || []).includes(TV_MOVIE_GENRE))
        .map(raw => tmdbItem(raw, raw.media_type || mt));
}

function dcSkeleton(n = 12) {
    return '<div class="skeleton"></div>'.repeat(n);
}

function discoverGenreId(genre, mt) {
    if (mt !== 'tv' || TV_DISCOVER_GENRES.has(genre)) return genre;
    const equivalent = Object.keys(TV_GENRE_MAP).find(id => TV_GENRE_MAP[id].includes(genre));
    return equivalent ? Number(equivalent) : genre;
}

function catalogRequests(type, params) {
    return DISCOVER_TYPES[type].media.map(mt => {
        const { with_genres: genre, ...filters } = params;
        const genreId = discoverGenreId(genre, mt);
        const genres = [...new Set([type === 'animation' ? 16 : null, genreId].filter(Boolean))];
        return {
            path: `discover/${mt}`,
            params: {
                language: 'ru-RU', include_adult: 'false', ...filters,
                ...(genres.length ? { with_genres: genres.join(',') } : {}),
                ...(type === 'animation' ? {} : { without_genres: 16 })
            }
        };
    });
}

function discoverShelf(title, content, action = '') {
    return `
        <div class="home-section-header"><h2>${escapeHtml(title)}</h2>${action}</div>
        <div class="home-row">${content}</div>`;
}

// ---------- Рекомендации ----------

let hiddenRecsKey;
let hiddenRecs = new Set();

function hiddenRecommendations() {
    const key = `hidden-recs:${me?.id || ''}`;
    if (key !== hiddenRecsKey) {
        hiddenRecsKey = key;
        hiddenRecs = new Set();
        try {
            const saved = JSON.parse(localStorage.getItem(key));
            if (Array.isArray(saved)) hiddenRecs = new Set(saved);
        } catch { /* локальное хранилище недоступно */ }
    }
    return hiddenRecs;
}

function toggleRecommendation(r) {
    const hidden = hiddenRecommendations();
    const restored = hidden.delete(r.key);
    if (!restored) hidden.add(r.key);
    try { localStorage.setItem(hiddenRecsKey, JSON.stringify([...hidden])); } catch { /* действует до перезагрузки */ }
    closeSheet(true);
    toast(restored ? `«${r.title}» снова может появляться в рекомендациях` : `«${r.title}» скрыто из рекомендаций`);
    if (state.film) {
        const item = findItem(state.film);
        if (item) fillSimilar(item);
    }
    if (state.view === 'recs') renderRecs();
}

const today = () => new Date().toISOString().slice(0, 10);

// «Случайность», одинаковая в течение дня: подборка не прыгает при каждом открытии,
// но назавтра основа другая
function dailyRandom(salt) {
    const str = `${today()}:${me?.id || ''}:${salt}`;
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) / 4294967296;
}

// Сериальные жанры TMDB → жанры фильмов, чтобы сравнивать с предпочтениями
const TV_GENRE_MAP = { 10759: [28, 12], 10765: [878, 14], 10768: [10752], 10762: [10751] };

// Вес жанров по оценкам: понравившееся — плюс, разочаровавшее — минус (от −1 до 1)
function genreWeights(source, members) {
    const raw = new Map();
    source.forEach(i => {
        const weight = i.rating >= 9 ? 3 : i.rating >= 7 ? 1.5 : i.rating != null && i.rating <= 4 ? -1.5
            : i.rating == null && (inWantList(i) || members.has(String(i.id))) ? .35 : 0;
        if (!weight) return;
        const names = splitList(i.genres);
        if (i.type === 'cartoons') names.push('Мультфильм');
        names.forEach(n => { const id = GENRE_IDS[n]; if (id) raw.set(id, (raw.get(id) || 0) + weight); });
    });
    const max = Math.max(1, ...[...raw.values()].map(Math.abs));
    return new Map([...raw].map(([id, w]) => [id, w / max]));
}

function genreAffinity(genres, weights) {
    const ids = genres.flatMap(g => TV_GENRE_MAP[g] || [g]).filter(g => weights.has(g));
    return ids.length ? ids.reduce((sum, g) => sum + weights.get(g), 0) / ids.length : 0;
}

function filmCatalogMatches(item) {
    item.catalogMatchesRequest ||= tmdbSearchMulti(item.title, 'ru-RU').then(candidates => {
        const title = normalizeSearch(item.title);
        return candidates.filter(result => {
            const year = (result.release_date || result.first_air_date || '').slice(0, 4);
            return (!item.year || year === String(item.year))
                && [result.title, result.name, result.original_title, result.original_name].some(name => normalizeSearch(name) === title);
        });
    }).catch(error => { delete item.catalogMatchesRequest; throw error; });
    return item.catalogMatchesRequest;
}

async function filmCatalogKey(item) {
    const key = catalogKeyFor(item);
    if (key) return key;
    if (!item.year) return null;
    const candidates = await filmCatalogMatches(item);
    const matches = candidates.filter(result => {
        const type = (result.genre_ids || []).includes(16) ? 'cartoons' : result.media_type === 'tv' ? 'series' : 'movies';
        return type === item.type;
    });
    return matches.length === 1 ? `${matches[0].media_type}:${matches[0].id}` : null;
}

async function fillSimilar(item) {
    const section = $('filmSimilar');
    if (!section) return;
    item.similarRequest ||= (async () => {
        let key = await filmCatalogKey(item);
        if (!key) {
            const type = item.type === 'series' ? 'tv' : 'movie';
            const candidates = await filmCatalogMatches(item);
            const match = rankTmdbResults(candidates, type, item.year).find(result => result.media_type === type);
            if (!match) return [];
            key = `${match.media_type}:${match.id}`;
        }
        const [mediaType, id] = key.split(':');
        const results = await tmdbGet(`${mediaType}/${id}/recommendations`, { language: 'ru-RU' });
        return browseItems(results, mediaType).filter(result => result.mt === mediaType && result.id !== Number(id));
    })();
    try {
        const similar = (await item.similarRequest).filter(result => !hiddenRecommendations().has(result.key)).slice(0, 10);
        if (!section.isConnected || String(state.film) !== String(item.id)) return;
        section.hidden = !similar.length;
        if (!similar.length) return;
        section.innerHTML = `<h3>Похожее</h3><div class="home-row">${similar.map(result => {
            const owned = findOwned(result);
            return owned && !owned.pending ? card(owned) : tcard(result);
        }).join('')}</div>`;
        markScrollableRows();
    } catch {
        delete item.similarRequest;
    }
}

async function savePickAction(button, action) {
    if (button.disabled) return;
    const title = state.catalog;
    button.disabled = true;
    try {
        if (!await action() || !button.isConnected) return;
        closeSheet(true);
        if (title && title === state.catalog) showCatalogFilm(title, filmModalToken);
    } finally { button.disabled = false; }
}

// ---------- События ----------

document.addEventListener('click', (e) => {
    const quickWatch = e.target.closest('[data-quick-watch]');
    if (quickWatch && isMine()) {
        const result = dcSeen.get(quickWatch.dataset.quickWatch);
        if (result) {
            const item = findOwned(result);
            if (item && !item.pending) toggleFilmWatch(item, quickWatch);
            else if (!item) addFromTmdb(result, { want: true });
        }
        return;
    }
    const pick = e.target.closest('[data-dc-pick]');
    if (pick) { openCatalogFilm(pick.dataset.dcPick, pick); return; }

    const review = e.target.closest('[data-dc-review]');
    if (review && dcSheet) { togglePickReview(review); return; }
    if (e.target.closest('[data-dc-recommend]') && dcSheet && isMine()) { toggleRecommendation(dcSheet); return; }

    const rateBtn = e.target.closest('[data-dc-rate]');
    if (rateBtn && dcSheet) {
        const form = $('dcReviewForm');
        if (form && !form.hidden) {
            form.elements.rating.value = rateBtn.dataset.dcRate;
            return;
        }
        const r = dcSheet;
        savePickAction(rateBtn, () => rate(r, Number(rateBtn.dataset.dcRate)));
        return;
    }
    const watch = e.target.closest('[data-dc-want]');
    if (watch && dcSheet) { const r = dcSheet; savePickAction(watch, () => toggleWant(r)); return; }
    if (e.target.closest('[data-dc-trailer]') && dcSheet) { const r = dcSheet; closeSheet(); playTrailer(r); return; }
    const openBtn = e.target.closest('[data-dc-open]');
    if (openBtn) {
        closeSheet(true);
        if (openBtn.dataset.dcOpen) openFilm(openBtn.dataset.dcOpen);
        else if (dcSheet && state.catalog !== dcSheet.key) openCatalogFilm(dcSheet.key);
        return;
    }
    const removeBtn = e.target.closest('[data-dc-remove]');
    if (removeBtn && dcSheet) {
        // Второе нажатие подтверждает удаление
        if (!removeBtn.dataset.confirm) { removeBtn.dataset.confirm = '1'; removeBtn.textContent = 'Нажмите ещё раз, чтобы удалить'; return; }
        const r = dcSheet, owned = findOwned(r);
        closeSheet();
        if (owned && !owned.pending) removeOwned(owned, r);
        return;
    }

});

document.addEventListener('submit', (e) => {
    if (e.target.id === 'dcReviewForm') {
        e.preventDefault();
        savePickReview(e.target, e.submitter || e.target.querySelector('[type="submit"]'));
        return;
    }
    if (e.target.id !== 'dcSearchForm') return;
    e.preventDefault();
    e.target.querySelector('input').blur();
});
