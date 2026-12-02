const catalogDetails = new Map();

function catalogKeyFor(item) {
    if (!item.tmdb_id) return null;
    return `${item.tmdb_type || (item.type === 'series' ? 'tv' : 'movie')}:${item.tmdb_id}`;
}

function filmMetadata(key) {
    if (!catalogDetails.has(key)) {
        const [type, id] = key.split(':');
        const request = tmdbDetails(id, type).catch(error => {
            catalogDetails.delete(key);
            throw error;
        });
        if (catalogDetails.size >= 80) catalogDetails.delete(catalogDetails.keys().next().value);
        catalogDetails.set(key, request);
    }
    return catalogDetails.get(key);
}

function catalogPayload(item, details) {
    return {
        tmdb_id: Number(item.id), tmdb_type: item.mt,
        type: details?.type || (item.cartoon ? 'cartoons' : item.mt === 'tv' ? 'series' : 'movies'),
        title: details?.title || item.title, poster: details?.poster || item.poster || '',
        year: parseInt(details?.year || item.year, 10) || null, genres: (details?.genres || []).join(', '),
        description: details ? detailsDescription(details) : item.overview || '',
        trailer: details?.trailer || ''
    };
}

function openCatalogFilm(key, trigger = document.activeElement) {
    lastFocus = trigger;
    go({ ...state, catalog: key, film: null, filmType: null }, 'push', { film: true });
}

function restoreFilmFocus() {
    // An action may have replaced the source tile after a successful write.
    if (lastFocus?.isConnected) return lastFocus.focus({ preventScroll: true });
    const tile = lastFocus?.closest('[data-tkey], [data-item]');
    const key = tile?.dataset.tkey;
    const id = tile?.dataset.item;
    const replacement = key ? document.querySelector(`[data-dc-pick="${CSS.escape(key)}"]`)
        : id ? document.querySelector(`[data-film="${CSS.escape(id)}"]`) : null;
    const fallback = $('contentGrid').querySelector('[data-dc-pick], [data-film], a, button') || $('pageTitle');
    if (!replacement && fallback.id === 'pageTitle') fallback.tabIndex = -1;
    (replacement || fallback).focus({ preventScroll: true });
}

function openTileMenu(tile) {
    if (tile.dataset.tkey) openPickSheet(dcSeen.get(tile.dataset.tkey));
    else openSheet(tile.dataset.item);
    sheetTrigger = tile.querySelector('[data-dc-pick], [data-film]') || sheetTrigger;
}

function catalogReference(key, details) {
    if (!details) return dcSeen.get(key);
    const [mt, id] = key.split(':');
    const preview = dcSeen.get(key);
    return {
        ...preview, mt, id: Number(id), key, title: details.title || preview?.title || '',
        year: details.year || preview?.year || '', poster: details.poster || preview?.poster || '',
        vote: details.vote, overview: details.overview || preview?.overview || '',
        cartoon: details.type === 'cartoons'
    };
}

function renderCatalogFilm(reference, details) {
    const ownerFilm = findOwned(reference);
    const own = ownerFilm?.id ? ownerFilm : null;
    const item = { ...catalogPayload(reference, details), ...own, id: own?.id || '', details: own?.details || {
        description: details?.overview || reference.overview, review: ''
    } };
    $('modalBody').innerHTML = filmHtml(item, reference);
    document.title = `${item.title} — MyCollection`;
    loadFilmBackdrop(item);
    if (details) renderFilmMetadata(details);
}

async function showCatalogFilm(key, token, focus) {
    const body = $('modalBody');
    const known = catalogReference(key);
    if (known) renderCatalogFilm(known);
    else body.innerHTML = '<p id="filmTitle" class="film-empty muted" role="status">Загрузка карточки…</p>';
    try {
        const details = await filmMetadata(key);
        if (token !== filmModalToken) return;
        const reference = catalogReference(key, details);
        dcSeen.set(key, reference);
        if (!known) renderCatalogFilm(reference, details);
        else {
            renderFilmMetadata(details);
            const filmText = $('filmText');
            const owned = findOwned(reference);
            if (filmText && !owned?.details && details.overview) {
                filmText.innerHTML = filmTextHtml({ description: details.overview, review: '' });
            }
        }
        const owned = findOwned(reference);
        if (isMine() && owned?.id && !owned.details) {
            loadDetails(owned).then(result => {
                if (token === filmModalToken) $('filmText').innerHTML = filmTextHtml(result);
            }).catch(() => {
                if (token === filmModalToken) $('filmText').insertAdjacentHTML('beforeend', filmLoadError());
            });
        }
        if (focus) body.querySelector(focus)?.focus({ preventScroll: true });
    } catch {
        if (token !== filmModalToken) return;
        if (!known) body.innerHTML = '<h2 id="filmTitle" class="film-empty">Карточка недоступна</h2>';
        (body.querySelector('#filmMetadata') || body).insertAdjacentHTML('beforeend', filmLoadError());
    }
}

function filmLoadError() {
    return `<p role="status">${navigator.onLine ? 'Не удалось загрузить детали.' : 'Нет подключения.'}
        <button type="button" class="btn-ghost" data-action="retry-film">Повторить</button></p>`;
}

function renderFilmMetadata(details) {
    const region = $('filmMetadata');
    if (!region) return;
    const title = normalizeSearch($('filmTitle')?.textContent);
    const visibleTags = [...$('modalBody').querySelectorAll('.film-tags .tag')];
    const visibleValues = new Set(visibleTags.map(tag => normalizeSearch(tag.textContent)));
    const genres = details.genres.filter(name => !visibleValues.has(normalizeSearch(name)));
    const originalTitle = normalizeSearch(details.originalTitle) === title ? '' : details.originalTitle;
    const facts = [originalTitle, visibleValues.has(String(details.year)) ? '' : details.year,
        genres.join(', '), details.countries.join(', '), details.runtime, details.seasons].filter(Boolean);
    const crew = (label, people) => {
        const credits = people.filter(person => person.id && person.name);
        return credits.length ? `<div class="film-credit-line"><dt>${label}</dt><dd>${credits.map(person =>
            `<button type="button" class="film-credit-name" ${filmPersonAttributes(person)}>${escapeHtml(person.name)}</button>`).join('')}</dd></div>` : '';
    };
    const crewLines = crew('Режиссура', details.directorCredits) + crew('Авторы сериала', details.creators);
    region.innerHTML = `
        ${facts.length ? `<p class="film-facts">${escapeHtml(facts.join(' · '))}</p>` : ''}
        ${details.vote == null ? '' : `<p>TMDB ★ ${escapeHtml(details.vote)} из 10</p>`}
        ${crewLines ? `<dl class="film-credit-lines">${crewLines}</dl>` : ''}`;
    renderFilmCast(details.actorCredits);
    const trailer = $('modalBody').querySelector('[data-catalog-trailer]');
    if (trailer && details.trailer) {
        trailer.hidden = false;
        trailer.dataset.trailer = details.trailer;
    }
}

function filmPersonAttributes(person) {
    return `data-film-person="${escapeHtml(person.id)}" data-person-role="${escapeHtml(person.role)}"
        data-person-name="${escapeHtml(person.name)}"`;
}

function renderFilmCast(people) {
    const section = $('filmCast');
    const cast = people.filter(person => person.id && person.name);
    section.hidden = !cast.length;
    if (!cast.length) { section.innerHTML = ''; return; }
    section.innerHTML = `<h3>В ролях</h3>
        <ul class="film-cast-list">${cast.map(person => {
            const initials = person.name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('');
            const portrait = /^\/[\w-]+\.(?:jpg|jpeg|png|webp)$/i.test(person.portrait || '') ? person.portrait : '';
            return `<li><button type="button" class="film-cast-person" ${filmPersonAttributes(person)}>
                <span class="film-cast-portrait" aria-hidden="true">
                    <span>${escapeHtml(initials)}</span>
                    ${portrait ? `<img src="https://image.tmdb.org/t/p/w185${escapeHtml(portrait)}" alt="" decoding="async" data-cast-photo>` : ''}
                </span>
                <strong>${escapeHtml(person.name)}</strong>
                ${person.character ? `<span class="film-cast-character">${escapeHtml(person.character)}</span>` : ''}
            </button></li>`;
        }).join('')}</ul>`;
}

document.addEventListener('error', event => {
    const portrait = event.target;
    if (!(portrait instanceof HTMLImageElement) || !portrait.hasAttribute('data-cast-photo')) return;
    if (portrait.dataset.retried) {
        portrait.hidden = true;
        return;
    }
    portrait.dataset.retried = '1';
    portrait.src = imageProxySrc(portrait.src);
}, true);

async function fillFilmMetadata(item, token) {
    try {
        const key = await filmCatalogKey(item);
        if (!key || token !== filmModalToken) return;
        const details = await filmMetadata(key);
        if (token === filmModalToken) renderFilmMetadata(details);
    } catch {
        if (token === filmModalToken) $('filmMetadata')?.insertAdjacentHTML('beforeend', filmLoadError());
    }
}

document.addEventListener('click', async event => {
    if (event.defaultPrevented) return;
    const more = event.target.closest('[data-dc-menu]');
    if (more) {
        openPickSheet(dcSeen.get(more.dataset.dcMenu));
        return;
    }
    const control = event.target.closest('[data-catalog-watch], [data-catalog-rating], [data-catalog-review]');
    const key = state.catalog;
    const reference = key && dcSeen.get(key);
    if (!control || !reference || !isMine()) return;
    if (control.hasAttribute('data-catalog-review')) {
        openPickSheet(reference);
        const button = $('sheetBody').querySelector('[data-dc-review]');
        if (button) togglePickReview(button);
        return;
    }
    const token = filmModalToken;
    const watch = control.hasAttribute('data-catalog-watch');
    control.disabled = true;
    try {
        const saved = watch ? await toggleWant(reference) : await rate(reference, Number(control.dataset.catalogRating));
        if (saved && token === filmModalToken) {
            const scroll = $('modalContent').scrollTop;
            await showCatalogFilm(key, token, watch ? '[data-catalog-watch]' : '[data-toggle-rating]');
            if (token === filmModalToken) $('modalContent').scrollTop = scroll;
        }
    } finally {
        control.disabled = false;
    }
});
