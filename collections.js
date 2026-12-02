const personalCollections = new Map();

async function collectionRpc(name, payload, token) {
    return api(`rpc/${name}`, { method: 'POST', token, body: JSON.stringify(payload) });
}

function mergeCollectionItem(row) {
    const current = findItem(row.id);
    const details = { description: row.description || '', review: row.review || '' };
    if (current) Object.assign(current, row, { details });
    else items.unshift({ ...row, details });
    return current || items[0];
}

function collectionDialogOpen() {
    return Boolean($('collectionDialog')?.open);
}

function closeCollectionDialog() {
    const dialog = $('collectionDialog');
    if (dialog?.open) dialog.close();
}

async function collectionRequest(path, options = {}) {
    const token = await myToken();
    if (!token) throw new Error('Нужно войти заново');
    if (options.method === 'DELETE') {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
            method: 'DELETE', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` }
        });
        if (!res.ok) throw new Error('Не удалось удалить подборку');
        return;
    }
    return api(path, { ...options, token });
}

function loadPersonalCollections(force = false) {
    if (!isMine()) return Promise.resolve([]);
    const id = me.id;
    if (force || !personalCollections.has(id)) {
        const request = collectionRequest('personal_collections?select=id,name,description,entries:personal_collection_entries(film_id,position,added_at)&order=name')
            .catch(error => {
                if (personalCollections.get(id) === request) personalCollections.delete(id);
                throw error;
            });
        personalCollections.set(id, request);
    }
    return personalCollections.get(id);
}

function collectionRows(list) {
    return [...list.entries].sort((a, b) => a.position - b.position || a.film_id - b.film_id)
        .map(entry => ({ ...entry, film: findItem(entry.film_id) })).filter(entry => entry.film);
}

function collectionName(value, existing) {
    const name = value.trim();
    if (!name || name.length > 80) throw new Error('Введите название длиной от 1 до 80 символов.');
    if ([WANT_LIST, ...existing].some(item => item.toLowerCase() === name.toLowerCase())) {
        throw new Error('Подборка с таким названием уже есть.');
    }
    return name;
}

function setupCollectionDialog(title, trigger) {
    const dialog = $('collectionDialog');
    if (dialog.open) dialog.close();
    $('collectionDialogTitle').textContent = title;
    $('collectionDialogBody').innerHTML = '<div class="skeleton"></div>';
    dialog.showModal();
    notifyChange();
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        notifyChange();
        if (trigger?.isConnected && !trigger.closest('[hidden]')) trigger.focus({ preventScroll: true });
        else if (state.film || state.catalog) $('modalBody').querySelector('[data-collection-add]')?.focus({ preventScroll: true });
        else $('contentGrid').querySelector('[data-personal-create], [data-personal-edit], button, a')?.focus({ preventScroll: true });
    }, { once: true });
    return dialog;
}

function showCollectionError(body, error, retry) {
    body.innerHTML = '<p role="status"></p><button type="button" class="btn-ghost">Повторить</button>';
    body.querySelector('p').textContent = error.code === 'PGRST205' || error.code === '42P01'
        ? 'Хранилище личных подборок пока недоступно.'
        : navigator.onLine ? 'Не удалось загрузить подборки.' : 'Нет подключения.';
    body.querySelector('button').addEventListener('click', retry);
}

async function openCollectionSelection(reference, item, trigger, selectedId) {
    const account = me?.id;
    if (!isMine() || (!reference && !item)) return;
    const dialog = setupCollectionDialog('В подборку', trigger);
    const body = $('collectionDialogBody');
    const title = item?.title || reference.title;
    const render = async () => {
        try {
            const lists = await loadPersonalCollections();
            if (!dialog.open || account !== me?.id || !isMine()) return;
            const legacy = new Set([...await existingListNames(), ...customLists()].filter(name => name !== WANT_LIST));
            if (!dialog.open || account !== me?.id || !isMine()) return;
            const selectedLegacy = new Set(splitList(item?.customlists));
            const drafts = new Map();
            body.innerHTML = `<p class="muted">${escapeHtml(title)}</p>
                <form id="collectionSelectionForm">
                    <div class="collection-checks"></div>
                    <p role="status" class="collection-count"></p>
                    <button type="button" class="btn-ghost" data-new-draft>Создать подборку</button>
                    <div class="collection-draft" hidden>
                        <input class="select" type="text" maxlength="80" aria-label="Название подборки">
                        <button type="button" class="btn-ghost" data-confirm-draft>Добавить в выбор</button>
                    </div>
                    <p class="collection-feedback" role="status"></p>
                    <button type="submit" class="btn-pill btn-pill-primary">Готово</button>
                </form>`;
            const form = body.querySelector('form');
            const choices = form.querySelector('.collection-checks');
            const count = form.querySelector('.collection-count');
            const feedback = form.querySelector('.collection-feedback');
            const draft = form.querySelector('.collection-draft');
            const input = draft.querySelector('input');
            const append = (kind, value, checked, label, initially = checked) => {
                choices.insertAdjacentHTML('beforeend', `<label><input type="checkbox" data-kind="${kind}"
                    data-initial="${initially}" value="${escapeHtml(value)}"${checked ? ' checked' : ''}> ${escapeHtml(label)}</label>`);
            };
            for (const list of lists) {
                const member = list.entries.some(entry => String(entry.film_id) === String(item?.id));
                append('private', list.id, member || list.id === selectedId, list.name, member);
            }
            for (const name of [...legacy].sort((a, b) => a.localeCompare(b, 'ru'))) {
                append('legacy', name, selectedLegacy.has(name), `${name} · публичная`);
            }
            const updateCount = () => {
                count.textContent = `Выбрано: ${choices.querySelectorAll(':checked').length}`;
            };
            updateCount();
            choices.addEventListener('change', updateCount);
            form.querySelector('[data-new-draft]').onclick = () => {
                draft.hidden = false;
                input.focus();
            };
            const addDraft = () => {
                try {
                    const name = collectionName(input.value, [...legacy, ...lists.map(list => list.name), ...drafts.values()]);
                    const id = crypto.randomUUID();
                    drafts.set(id, name);
                    append('draft', id, true, name);
                    updateCount();
                    input.value = '';
                    draft.hidden = true;
                    feedback.textContent = '';
                    choices.lastElementChild.querySelector('input').focus();
                    return true;
                } catch (error) { feedback.textContent = error.message; return false; }
            };
            form.querySelector('[data-confirm-draft]').onclick = addDraft;
            input.onkeydown = event => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    addDraft();
                }
            };
            form.onsubmit = async event => {
                event.preventDefault();
                if (!isMine() || account !== me?.id || event.submitter.disabled) return;
                if (!draft.hidden && input.value.trim() && !addDraft()) return;
                const checks = [...choices.querySelectorAll('input')];
                const changed = (kind, selected) => checks.filter(choice => choice.dataset.kind === kind
                    && choice.checked === selected && (choice.dataset.initial === 'true') !== selected).map(choice => choice.value);
                const changes = {
                    existing_film: item?.id || null, entry: reference ? catalogPayload(reference) : null,
                    include_ids: changed('private', true), exclude_ids: changed('private', false),
                    draft_lists: checks.filter(choice => choice.dataset.kind === 'draft' && choice.checked)
                        .map(choice => ({ id: choice.value, name: drafts.get(choice.value) })),
                    include_legacy: changed('legacy', true), exclude_legacy: changed('legacy', false)
                };
                if (!Object.values(changes).some(value => Array.isArray(value) && value.length)) {
                    closeCollectionDialog();
                    return;
                }
                const controls = [...form.elements].filter(control => !control.disabled);
                controls.forEach(control => { control.disabled = true; });
                feedback.textContent = 'Сохраняем…';
                try {
                    const token = await myToken();
                    if (!token || account !== me?.id || !isMine()) throw new Error('Нужно войти заново');
                    const row = await collectionRpc('save_collection_selection', changes, token);
                    personalCollections.delete(account);
                    if (!isMine() || account !== me?.id) return;
                    mergeCollectionItem(row);
                    onItemsChanged();
                    if (reference) refreshCards(reference.key);
                    if (['collections', 'personal-list', 'list'].includes(state.view)) renderView();
                    if (dialog.open && form.isConnected) closeCollectionDialog();
                    toast('Подборки обновлены');
                } catch (error) {
                    feedback.textContent = error.code === '23505'
                        ? 'Подборка с таким названием уже есть. Измените выбор и повторите.'
                        : 'Не удалось сохранить выбор. Попробуйте ещё раз.';
                } finally {
                    controls.forEach(control => { control.disabled = false; });
                }
            };
        } catch (error) {
            if (dialog.open && account === me?.id) showCollectionError(body, error, render);
        }
    };
    await render();
}

async function legacyList(name) {
    const ownerId = owner.id;
    const token = isMine() ? await myToken() : null;
    const path = `lists?name=eq.${encodeURIComponent(name)}&owner_id=eq.${encodeURIComponent(ownerId)}`;
    try {
        const [row] = await api(path + '&select=description,manual_order', { token });
        return row || {};
    } catch (error) {
        if (error.code === '42703') return {};
        throw error;
    }
}

async function existingListNames() {
    const user = me;
    if (!isMine()) return [];
    const rows = await collectionRequest(`lists?select=name&owner_id=eq.${encodeURIComponent(user.id)}`);
    return rows.map(row => row.name);
}

function editPersonalCollection(list, trigger, legacy = false) {
    const account = me?.id;
    setupCollectionDialog(list ? 'Редактировать подборку' : 'Создать подборку', trigger);
    const body = $('collectionDialogBody');
    body.innerHTML = `<form class="collection-editor">
        <label>Название<input name="name" class="select" maxlength="80" required value="${escapeHtml(list?.name || '')}"></label>
        <label>Описание<textarea name="description" rows="3" maxlength="500">${escapeHtml(list?.description || '')}</textarea></label>
        <p role="status" class="collection-feedback"></p>
        <button type="submit" class="btn-pill btn-pill-primary">Сохранить</button>
    </form>`;
    const form = body.querySelector('form');
    form.elements.name.focus();
    const id = list?.id || crypto.randomUUID();
    form.onsubmit = async event => {
        event.preventDefault();
        if (!isMine() || account !== me?.id) return;
        event.submitter.disabled = true;
        const feedback = form.querySelector('[role="status"]');
        try {
            const [others, legacyNames] = await Promise.all([loadPersonalCollections(), existingListNames()]);
            const name = collectionName(form.elements.name.value, [
                ...legacyNames.filter(name => name !== list?.name), ...customLists().filter(name => name !== list?.name), ...others.filter(other => other.id !== id).map(other => other.name)
            ]);
            const payload = { name, description: form.elements.description.value.trim() };
            if (legacy && name.includes(',')) throw new Error('В названии публичной подборки нельзя использовать запятую.');
            if (legacy) {
                await collectionRpc('edit_legacy_collection', {
                    old_name: list.name, new_name: name, new_description: payload.description
                }, await myToken());
                if (!isMine() || me?.id !== account) return;
                items.forEach(item => {
                    const names = splitList(item.customlists);
                    if (names.includes(list.name)) item.customlists = names.map(value => value === list.name ? name : value).join(', ');
                });
                onItemsChanged();
                closeCollectionDialog();
                if (state.view === 'list' && state.list === list.name) go({ ...state, list: name }, 'replace');
                renderView();
                return;
            }
            try {
                const rows = await collectionRequest(list ? `personal_collections?id=eq.${id}` : 'personal_collections', {
                    method: list ? 'PATCH' : 'POST', body: JSON.stringify(list ? payload : { ...payload, id })
                });
                if (!rows?.length) throw new Error('Подборка недоступна. Обновите список и попробуйте ещё раз.');
            } catch (error) {
                if (error.code !== '23505' || list) throw error;
                const [saved] = await collectionRequest(`personal_collections?id=eq.${id}&select=name,description`);
                if (saved?.name !== payload.name || saved.description !== payload.description) throw error;
            }
            personalCollections.delete(account);
            if (!isMine() || account !== me?.id) return;
            if (form.isConnected) closeCollectionDialog();
            if (!list) go({ ...stateFromUrl(''), view: 'personal-list', collection: id, u: state.u });
            else if (state.collection === id) renderView();
        } catch (error) {
            feedback.textContent = error.code === '23505' ? 'Подборка с таким названием уже есть.' : error.message;
        } finally {
            event.submitter.disabled = false;
        }
    };
}

function personalCollectionLink(id) {
    return urlFor({ ...stateFromUrl(''), view: 'personal-list', collection: id, u: state.u });
}

async function renderPersonalCollections(region, legacy = []) {
    try {
        const [lists, registered] = await Promise.all([loadPersonalCollections(), existingListNames()]);
        if (!region.isConnected || !isMine()) return;
        const older = [...new Set([...legacy, ...registered])].filter(name => name !== WANT_LIST);
        const tiles = older.map(name => collectionTile(
            urlFor({ ...stateFromUrl(''), view: 'list', list: name, u: state.u }), '', name, 'Публичная', itemsForView('list', name)));
        region.innerHTML = [
            ...lists.map(list => collectionTile(personalCollectionLink(list.id), '', list.name, 'Приватная', collectionRows(list).map(entry => entry.film))),
            ...tiles
        ].join('') || '<p class="empty-state">Пока нет подборок.</p>';
    } catch (error) {
        if (region.isConnected) {
            if (legacy.length) region.innerHTML = legacy.map(name => collectionTile(
                urlFor({ ...stateFromUrl(''), view: 'list', list: name, u: state.u }), '', name, 'Публичная', itemsForView('list', name))).join('');
            const status = document.createElement('div');
            region.append(status);
            showCollectionError(status, error, () => { status.remove(); renderPersonalCollections(region, legacy); });
        }
    }
}

const collectionSorting = new Map();

async function renderPersonalCollection(region) {
    const id = state.collection;
    const account = me?.id;
    region.innerHTML = '<div class="skeleton"></div>'.repeat(4);
    if (!isMine()) {
        region.innerHTML = '<p class="empty-state">Подборка недоступна.</p>';
        return;
    }
    try {
        const list = (await loadPersonalCollections()).find(list => list.id === id);
        if (!isMine() || account !== me?.id || state.collection !== id || !region.isConnected) return;
        if (!list) {
            region.innerHTML = '<p class="empty-state">Подборка недоступна.</p>';
            return;
        }
        const sorting = collectionSorting.get(id) || 'manual';
        const manual = collectionRows(list);
        const rows = [...manual];
        if (sorting === 'title') rows.sort((a, b) => a.film.title.localeCompare(b.film.title, 'ru'));
        if (sorting === 'year') rows.sort((a, b) => (b.film.year || 0) - (a.film.year || 0));
        if (sorting === 'added') rows.sort((a, b) => b.added_at.localeCompare(a.added_at));
        $('pageTitle').textContent = list.name;
        document.title = `${list.name} — MyCollection`;
        region.className = 'collections';
        region.innerHTML = `<div class="collection-tools">
            <button type="button" class="btn-ghost" data-personal-edit>Редактировать</button>
            <button type="button" class="btn-ghost" data-personal-add>Добавить фильм</button>
            <button type="button" class="btn-ghost" data-personal-delete>Удалить подборку</button>
            <select class="select" aria-label="Порядок" data-personal-sort>
                <option value="manual">Ручной порядок</option><option value="title">По названию</option>
                <option value="year">По году</option><option value="added">По дате добавления</option>
            </select>
        </div>
        ${list.description ? `<p class="collection-description">${escapeHtml(list.description)}</p>` : ''}
        <p role="status" id="collectionStatus"></p>
        <div class="grid">${rows.map(({film}, index) => `<div>${card(film)}
            <div class="collection-entry-controls">
                ${sorting === 'manual' ? `<button type="button" class="btn-ghost" aria-label="Выше: ${escapeHtml(film.title)}" data-move="-1" data-index="${index}" ${index === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="btn-ghost" aria-label="Ниже: ${escapeHtml(film.title)}" data-move="1" data-index="${index}" ${index === rows.length - 1 ? 'disabled' : ''}>↓</button>` : ''}
                <button type="button" class="btn-ghost" data-personal-remove="${escapeHtml(film.id)}">Убрать</button>
            </div></div>`).join('') || '<p class="empty-state">В подборке пока пусто.</p>'}</div>`;
        requestAnimationFrame(restoreViewport);
        const sort = region.querySelector('[data-personal-sort]');
        sort.value = sorting;
        sort.onchange = () => { collectionSorting.set(id, sort.value); renderPersonalCollection(region); };
        region.querySelector('[data-personal-edit]').onclick = event => editPersonalCollection(list, event.currentTarget);
        region.querySelector('[data-personal-add]').onclick = event => chooseCollectionFilm(list, event.currentTarget);
        region.querySelector('[data-personal-delete]').onclick = async event => {
            if (!confirm(`Удалить подборку «${list.name}»?`)) return;
            await listAction(event.currentTarget, account, () => collectionRequest(`personal_collections?id=eq.${id}`, { method: 'DELETE' }),
                () => go({ ...stateFromUrl(''), view: 'collections', u: state.u }), id);
        };
        region.querySelectorAll('[data-personal-remove]').forEach(button => {
            button.onclick = () => listAction(button, account, () => collectionRequest(
                `personal_collection_entries?collection_id=eq.${id}&film_id=eq.${encodeURIComponent(button.dataset.personalRemove)}`, { method: 'DELETE' }),
                () => renderPersonalCollection(region), id);
        });
        region.querySelectorAll('[data-move]').forEach(button => {
            button.onclick = () => {
                const index = Number(button.dataset.index);
                const destination = index + Number(button.dataset.move);
                const ids = manual.map(row => row.film_id);
                [ids[index], ids[destination]] = [ids[destination], ids[index]];
                return listAction(button, account, async () => collectionRpc('order_personal_collection',
                    { list_id: id, film_ids: ids }, await myToken()), () => renderPersonalCollection(region), id);
            };
        });
    } catch (error) {
        if (state.collection === id && region.isConnected) showCollectionError(region, error, () => renderPersonalCollection(region));
    }
}

async function listAction(button, account, write, after, listId) {
    if (!isMine() || account !== me?.id) return;
    const controls = [...$('contentGrid').querySelectorAll('[data-move], [data-personal-remove], [data-personal-delete]')]
        .filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    try {
        await write();
        personalCollections.delete(account);
        if (isMine() && account === me?.id && state.collection === listId && button.isConnected) after();
    } catch {
        if (button.isConnected) $('collectionStatus').textContent = 'Не удалось сохранить. Попробуйте ещё раз.';
    } finally {
        controls.forEach(control => { control.disabled = false; });
    }
}

async function renderLegacyCollection(region, name) {
    const user = owner?.id;
    const key = `legacy:${user}:${name}`;
    const current = () => region.isConnected && owner?.id === user && state.view === 'list' && state.list === name && !state.q;
    const source = itemsForView('list', name);
    let metadata = {};
    let metadataError = false;
    try { metadata = await legacyList(name); }
    catch { metadataError = true; }
    if (!current()) return;
    const manualOrder = new Map((metadata.manual_order || []).map((value, index) => [String(value), index]));
    const addedOrder = (a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || b.id - a.id;
    const ordered = [...source].sort((a, b) =>
        (manualOrder.get(String(a.id)) ?? Infinity) - (manualOrder.get(String(b.id)) ?? Infinity) || addedOrder(a, b));
    const sorting = collectionSorting.get(key) || 'manual';
    const shown = ordered.filter(film => state.genre === 'all' || splitList(film.genres).includes(state.genre));
    if (state.sort !== 'default') shown.splice(0, shown.length, ...sortItems(shown, state.sort));
    else if (sorting === 'title') shown.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
    else if (sorting === 'year') shown.sort((a, b) => (b.year || 0) - (a.year || 0));
    else if (sorting === 'added') shown.sort(addedOrder);
    const writable = isMine();
    const canMove = writable && !metadataError && sorting === 'manual' && state.sort === 'default' && state.genre === 'all';
    region.className = 'collections';
    region.innerHTML = `<div class="collection-tools">
        <select class="select" aria-label="Порядок" data-legacy-sort>
            <option value="manual">Ручной порядок</option><option value="title">По названию</option>
            <option value="year">По году</option><option value="added">По дате записи</option>
        </select>
        ${writable ? '<button type="button" class="btn-ghost" data-legacy-edit>Редактировать</button><button type="button" class="btn-ghost" data-legacy-delete>Удалить подборку</button><a class="btn-ghost" href="?view=discover" data-nav>Добавить из каталога</a>' : ''}
    </div>
    ${metadata.description ? `<p class="collection-description">${escapeHtml(metadata.description)}</p>` : ''}
    <p id="legacyStatus" role="status">${metadataError
        ? 'Не удалось загрузить порядок. <button type="button" class="btn-ghost" data-action="retry-view">Повторить</button>' : ''}</p>
    <div class="grid">${shown.map((film, index) => `<div>${card(film)}
        ${writable ? `<div class="collection-entry-controls">
            ${canMove ? `<button type="button" class="btn-ghost" aria-label="Выше: ${escapeHtml(film.title)}" data-legacy-move="-1" data-index="${index}" ${index === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn-ghost" aria-label="Ниже: ${escapeHtml(film.title)}" data-legacy-move="1" data-index="${index}" ${index === shown.length - 1 ? 'disabled' : ''}>↓</button>` : ''}
            <button type="button" class="btn-ghost" data-legacy-remove="${escapeHtml(film.id)}">Убрать</button>
        </div>` : ''}</div>`).join('') || '<p class="empty-state">В подборке пока пусто.</p>'}</div>`;
    const sort = region.querySelector('[data-legacy-sort]');
    sort.value = sorting;
    sort.onchange = () => {
        collectionSorting.set(key, sort.value);
        if (state.sort !== 'default') go({ ...state, sort: 'default' }, 'replace');
        else renderLegacyCollection(region, name);
    };
    $('resultCount').textContent = `${shown.length} ${plural(shown.length, 'запись', 'записи', 'записей')}`;
    requestAnimationFrame(restoreViewport);
    if (!writable) return;
    const edit = region.querySelector('[data-legacy-edit]');
    edit.onclick = () => editPersonalCollection({ name, description: metadata.description }, edit, true);
    const write = async (button, request, success) => {
        if (!isMine() || owner?.id !== user || button.disabled) return;
        const controls = [...region.querySelectorAll('button')].filter(control => !control.disabled);
        controls.forEach(control => { control.disabled = true; });
        try {
            await request();
            if (current() && isMine()) success();
        } catch {
            if (current()) $('legacyStatus').textContent = 'Не удалось сохранить. Попробуйте ещё раз.';
        } finally {
            controls.forEach(control => { control.disabled = false; });
        }
    };
    const remove = region.querySelector('[data-legacy-delete]');
    remove.onclick = () => {
        if (!confirm(`Удалить подборку «${name}»?`)) return;
        return write(remove, async () => collectionRpc('delete_list', { list_name: name }, await myToken()), () => {
            for (const film of source) film.customlists = splitList(film.customlists).filter(value => value !== name).join(', ');
            onItemsChanged();
            go({ ...stateFromUrl(''), view: 'collections', u: state.u });
        });
    };
    region.querySelectorAll('[data-legacy-remove]').forEach(button => {
        const film = findItem(button.dataset.legacyRemove);
        button.onclick = () => write(button, async () => {
            const row = await collectionRpc('save_collection_selection', {
                existing_film: film.id, entry: null, include_ids: [], exclude_ids: [], draft_lists: [],
                include_legacy: [], exclude_legacy: [name]
            }, await myToken());
            if (isMine() && owner?.id === user) mergeCollectionItem(row);
        }, () => { onItemsChanged(); renderLegacyCollection(region, name); });
    });
    region.querySelectorAll('[data-legacy-move]').forEach(button => {
        button.onclick = () => {
            const index = Number(button.dataset.index), next = index + Number(button.dataset.legacyMove);
            const values = ordered.map(film => film.id);
            [values[index], values[next]] = [values[next], values[index]];
            return write(button, async () => collectionRpc('order_legacy_collection', {
                list_name: name, film_ids: values
            }, await myToken()), () => renderLegacyCollection(region, name));
        };
    });
}

function chooseCollectionFilm(list, trigger) {
    setupCollectionDialog('Добавить фильм', trigger);
    const body = $('collectionDialogBody');
    body.innerHTML = `<label>Название<input class="select" type="search" autocomplete="off"></label>
        <div class="collection-checks"></div>
        <a class="btn-ghost" href="?view=discover" data-nav>Найти в каталоге</a>`;
    const input = body.querySelector('input');
    const matches = body.querySelector('.collection-checks');
    const present = new Set(list.entries.map(row => String(row.film_id)));
    const update = () => {
        const q = normalizeSearch(input.value);
        const candidates = items.filter(item => !present.has(String(item.id)) && (!q || normalizeSearch(item.title).includes(q))).slice(0, 10);
        matches.innerHTML = candidates.map(item => `<button type="button" class="btn-ghost" data-select-film="${escapeHtml(item.id)}">${escapeHtml(item.title)}</button>`).join('')
            || '<p class="muted">Подходящих записей в коллекции пока нет.</p>';
    };
    input.addEventListener('input', update);
    input.focus();
    update();
    matches.onclick = event => {
        const button = event.target.closest('[data-select-film]');
        if (button) openCollectionSelection(null, findItem(button.dataset.selectFilm), trigger, list.id);
    };
    body.querySelector('a').onclick = closeCollectionDialog;
}

document.addEventListener('click', event => {
    if (event.target.closest('[data-collection-close]')) { closeCollectionDialog(); return; }
    if (!isMine()) return;
    const create = event.target.closest('[data-personal-create]');
    if (create) { editPersonalCollection(null, create); return; }
    const action = event.target.closest('[data-collection-add]');
    if (!action) return;
    const inSheet = Boolean(action.closest('#sheetOverlay'));
    const reference = inSheet && !sheetItem ? dcSheet : state.catalog ? dcSeen.get(state.catalog) : null;
    const match = reference && findOwned(reference);
    const item = (inSheet && sheetItem) || (match?.id && match) || findItem(state.film);
    if (match?.pending) return;
    if (inSheet) closeSheet(true);
    openCollectionSelection(reference, item, action);
});
