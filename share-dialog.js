// Предпросмотр и выбор способа отправки. Правила подписи общие с Edge Function.
const shareFormat = import('./supabase/functions/telegram/film-share.mjs?v=2');
const shareControl = id => document.getElementById(id);
const shareDialog = shareControl('shareDialog');
let sharing = null;

const shareDialogOpen = () => shareDialog.open;
const shareFilmLink = async (film) => (await shareFormat).filmShareUrl(new URL('./', location.href), film.type, film.id);

function telegramSupportsShare() {
    const tg = window.tgApp;
    return Boolean(tg?.isVersionAtLeast('8.0') && typeof tg.shareMessage === 'function' && window.tgPrepareShare);
}

function setShareStatus(message) {
    shareControl('shareStatus').textContent = message;
}

async function openShareDialog(item, fresh = false) {
    if (sharing) return;
    const current = {
        item, loading: true, poster: '', file: null, fileUrl: '', busy: false,
        controller: new AbortController()
    };
    sharing = current;
    shareControl('shareScroll').scrollTop = 0;
    shareControl('shareOptions').disabled = true;
    shareControl('shareOptions').hidden = true;
    shareControl('shareText').replaceChildren();
    shareControl('sharePoster').hidden = true;
    shareControl('sharePoster').removeAttribute('src');
    shareControl('shareNotice').textContent = '';
    shareControl('shareRetry').hidden = true;
    shareControl('shareRetry').textContent = 'Обновить предпросмотр';
    shareControl('shareShorten').hidden = true;
    shareControl('shareFallback').hidden = true;
    shareControl('shareSend').disabled = true;
    shareControl('shareCopy').disabled = true;
    setShareStatus('Загрузка данных…');
    shareDialog.showModal();
    lockScroll();
    notifyChange();

    try {
        current.format = await shareFormat;
        current.link = await shareFilmLink(item);
        if (sharing !== current) return;
        shareControl('shareCopy').disabled = false;
        const mine = !item.publicCard && isMine() && findItem(item.id) === item;
        const details = fresh ? await refreshShareFilm(item, mine) : await loadDetails(item);
        if (sharing !== current) return;
        const film = { ...item, ...details, review: mine ? details.review : '', rating: mine ? (fresh ? details.rating : item.rating) : null };
        const mediaType = film.tmdb_type || (film.type === 'series' ? 'tv' : 'movie');
        current.film = film;
        current.hiddenRecommendation = Boolean(film.tmdb_id) && hiddenRecommendations().has(`${mediaType}:${film.tmdb_id}`);
        current.options = {
            rating: current.format.hasRating(film),
            review: Boolean(current.format.getReview(film)),
            recommend: false,
            spoiler: false,
            textLimit: undefined
        };
        for (const name of ['rating', 'review', 'recommend', 'spoiler']) {
            const input = shareControl('shareOptions').querySelector(`[name="${name}"]`);
            input.checked = current.options[name];
            input.closest('label').hidden = name === 'rating' ? !current.options.rating
                : (name === 'review' || name === 'spoiler') && !current.options.review;
        }
        current.loading = false;
        current.poster = current.format.sharePosterUrl(film.poster);
        shareControl('shareOptions').hidden = false;
        setShareStatus('');
        prepareShareFile(current);
        renderShareDialog();
    } catch {
        if (sharing !== current) return;
        current.changed = fresh;
        shareControl('shareRetry').hidden = false;
        setShareStatus('Не удалось загрузить данные для рекомендации.');
    }
}

async function refreshShareFilm(item, mine) {
    const id = encodeURIComponent(item.id);
    const [row] = mine
        ? await loadOwnFilm(item.id, `${PUBLIC_FILM_FIELDS},rating,review`, me.id)
        : await api(`collection?select=${PUBLIC_FILM_FIELDS}&id=eq.${id}&type=eq.${item.type}`);
    if (!row || row.type !== item.type) throw new Error('Фильм не найден');
    return row;
}

function prepareShareFile(current) {
    if (isTg() || !current.poster || !navigator.share || !navigator.canShare) return;
    current.fileLoading = true;
    const timeout = setTimeout(() => current.controller.abort(), 8000);
    fetch(current.poster, { credentials: 'omit', signal: current.controller.signal })
        .then(async response => {
            const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
            const type = response.headers.get('content-type')?.split(';')[0];
            if (!response.ok || !ext[type] || Number(response.headers.get('content-length')) > 10_000_000) {
                throw new Error('Постер недоступен');
            }
            const blob = await response.blob();
            if (!blob.size || blob.size > 10_000_000) throw new Error('Постер недоступен');
            if (sharing === current) {
                current.file = new File([blob], `poster.${ext[type]}`, { type });
                current.fileUrl = URL.createObjectURL(blob);
            }
        })
        .catch(() => { current.posterFailed = true; })
        .finally(() => {
            clearTimeout(timeout);
            current.fileLoading = false;
            if (sharing === current) renderShareDialog();
        });
}

function shareTransport(current) {
    if (current.forceLink) return { mode: 'link', formatted: false, photo: false };
    if (telegramSupportsShare()) {
        return {
            mode: 'telegram', formatted: true,
            photo: !current.posterFailed && Boolean(current.format.telegramPosterUrl(current.poster))
        };
    }
    if (current.file && !current.posterFailed) return { mode: 'web', formatted: false, photo: true };
    return { mode: 'link', formatted: false, photo: false };
}

function renderShareDialog() {
    const current = sharing;
    if (!current || current.loading) return;
    const { format, options, film, link } = current;
    let transport = shareTransport(current);
    let preview = format.filmRecommendation(film, options, link, transport);
    if (transport.mode === 'web') {
        let supported = false;
        try {
            supported = navigator.canShare({ files: [current.file], text: preview.message });
        } catch { /* браузер не принимает этот файл */ }
        if (!supported) {
            transport = { mode: 'link', formatted: false, photo: false };
            preview = format.filmRecommendation(film, options, link, transport);
        }
    }
    current.transport = transport;
    current.preview = preview;
    const { formatted, photo, mode } = transport;
    const over = preview.length > preview.limit;
    const spoilerUnavailable = preview.spoiler && !formatted;
    const poster = shareControl('sharePoster');
    const source = photo && !current.previewPosterFailed ? (mode === 'web' ? current.fileUrl : preview.poster) : '';
    poster.hidden = !source;
    if (source && poster.getAttribute('src') !== source) poster.src = source;

    const heading = preview.heading ? `<strong>${escapeHtml(preview.heading)}</strong>` : '';
    const review = preview.spoiler && formatted
        ? `<button type="button" class="share-spoiler" aria-expanded="false" aria-label="Показать рецензию со спойлерами">${escapeHtml(preview.text)}</button>`
        : escapeHtml(preview.text);
    const linkText = mode === 'link' ? link : formatted ? format.FILM_LINK_LABEL : `${format.FILM_LINK_LABEL}: ${link}`;
    const cardLink = `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(linkText)}</a>`;
    shareControl('shareText').innerHTML = `
        ${mode === 'link' ? `<div>${cardLink}<p>${format.FILM_LINK_LABEL}</p></div>` : ''}
        <div><strong>${escapeHtml(preview.title)}</strong>${preview.meta ? `<p class="share-meta">${escapeHtml(preview.meta)}</p>` : ''}</div>
        ${preview.rating ? `<p>${escapeHtml(preview.rating)}</p>` : ''}
        ${preview.recommended ? `<p>${escapeHtml(preview.recommended)}</p>` : ''}
        ${heading ? `<div>${heading}<div class="share-review">${review}</div></div>` : ''}
        ${mode === 'link' ? '' : cardLink}`;

    const notices = [];
    if (current.fileLoading) notices.push('Загружаем файл постера…');
    else if (!photo) notices.push(current.posterFailed ? 'Постер недоступен. Telegram откроет текстовое сообщение.'
        : 'Постер не прикрепится. Telegram откроет текстовое сообщение.');
    if (photo && current.previewPosterFailed) notices.push('Постер не загрузился в предпросмотре. При отправке Telegram проверит изображение.');
    if (mode === 'web') notices.push('Выберите Telegram в меню устройства. Передача фото и подписи зависит от приложения.');
    if (spoilerUnavailable) notices.push('Этот способ не скрывает спойлеры. Отключите рецензию, чтобы отправить описание.');
    if (over) notices.push(`Длина ${preview.length} из ${preview.limit}. Сократите текст для отправки.`);
    if (current.hiddenRecommendation && !options.recommend) notices.push('У фильма есть отметка «Не советовать». Включите рекомендацию, если передумали.');
    shareControl('shareNotice').textContent = notices.join(' ');
    const shorten = shareControl('shareShorten');
    shorten.hidden = !(over && preview.maxText > 0 && preview.fullText) && options.textLimit === undefined;
    shorten.textContent = over || options.textLimit === undefined ? 'Сократить для отправки' : 'Вернуть полный текст';
    shorten.disabled = current.busy;
    shareControl('shareOptions').disabled = current.busy;
    shareControl('shareOptions').elements.spoiler.disabled = !options.review;
    shareControl('shareSend').disabled = current.busy || current.changed || current.fileLoading || over || spoilerUnavailable;
    shareControl('shareFallback').hidden = !current.offerLink || current.forceLink || current.busy;
}

function closeShareDialog() {
    if (!sharing) return;
    const current = sharing;
    sharing = null;
    current.controller.abort();
    current.request?.abort();
    if (current.fileUrl) URL.revokeObjectURL(current.fileUrl);
    shareDialog.close();
    if ($('modalOverlay').hidden && !sheetOpen() && !trailerOpen()) unlockScroll();
    notifyChange();
}

function sharePreparedMessage(id, onOpen, signal) {
    const tg = window.tgApp;
    return new Promise((resolve, reject) => {
        let settled = false;
        function finish(error, sent = false) {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            tg.offEvent('shareMessageFailed', onFailure);
            if (error && error !== 'USER_DECLINED') reject(Object.assign(new Error('Telegram не смог отправить сообщение'), { code: error }));
            else resolve(sent);
        }
        function onFailure(event) {
            finish(event?.error || 'MESSAGE_SEND_FAILED');
        }
        function onAbort() { finish(null); }
        if (signal.aborted) { resolve(false); return; }
        signal.addEventListener('abort', onAbort, { once: true });
        tg.onEvent('shareMessageFailed', onFailure);
        try {
            tg.shareMessage(id, sent => {
                if (sent) finish(null, true);
                // Актуальный SDK синхронно передаёт причину отдельным событием.
                else queueMicrotask(() => finish(null));
            });
            onOpen();
        } catch (error) {
            finish(error?.code || 'MESSAGE_SEND_FAILED');
        }
    });
}

async function sendFilmRecommendation() {
    const current = sharing;
    if (!current || shareControl('shareSend').disabled) return;
    const { preview, transport, item } = current;
    current.busy = true;
    renderShareDialog();
    try {
        if (transport.mode === 'web') {
            const result = navigator.share({ files: [current.file], text: preview.message });
            setShareStatus('Открыто меню отправки.');
            await result;
        } else if (transport.mode === 'link') {
            const url = current.format.telegramShareLink(preview);
            if (window.tgApp) window.tgApp.openTelegramLink(url);
            else window.open(url, '_blank', 'noopener,noreferrer');
            setShareStatus('Открываем Telegram…');
        } else {
            setShareStatus('Подготавливаем сообщение…');
            current.request = new AbortController();
            const fingerprint = await current.format.shareFingerprint(preview);
            const prepared = await window.tgPrepareShare({
                filmId: String(item.id), filmType: item.type, options: current.options,
                media: transport.photo ? 'photo' : 'text', fingerprint
            }, current.request.signal);
            if (sharing !== current) return;
            if (!prepared.id || !Number.isFinite(prepared.expiration_date)) throw new Error('Не удалось подготовить сообщение');
            if (prepared.expiration_date * 1000 <= Date.now()) throw Object.assign(new Error(), { code: 'ID_EXPIRED' });
            const sent = await sharePreparedMessage(prepared.id,
                () => setShareStatus('Открыт выбор получателя в Telegram.'), current.controller.signal);
            if (sharing !== current) return;
            if (sent) {
                closeShareDialog();
                toast('Сообщение отправлено.');
            } else setShareStatus('Отправка отменена.');
        }
    } catch (error) {
        if (sharing !== current) return;
        if (error.name === 'AbortError') setShareStatus('Отправка отменена.');
        else if (error.code === 'share_api_unavailable') {
            current.forceLink = true;
            setShareStatus('Отправка фото пока недоступна. Нажмите ещё раз, чтобы открыть текстовую отправку.');
        } else if (error.code === 'poster_unavailable') {
            current.posterFailed = true;
            setShareStatus('Не удалось прикрепить постер. Нажмите ещё раз, чтобы отправить текст.');
        } else if (['ID_EXPIRED', 'ID_INVALID', 'MESSAGE_EXPIRED', 'PREPARED_MESSAGE_EXPIRED'].includes(error.code)) {
            setShareStatus('Срок действия сообщения истёк. Нажмите ещё раз, чтобы подготовить новое.');
        } else if (error.code === 'share_changed') {
            current.changed = true;
            shareControl('shareRetry').hidden = false;
            setShareStatus('Данные карточки изменились. Обновите предпросмотр.');
        } else {
            current.offerLink = transport.mode !== 'link';
            setShareStatus(error.code === 'rate_limited' ? 'Слишком много запросов. Попробуйте через минуту.'
                : 'Не удалось открыть отправку. Попробуйте ещё раз.');
        }
    } finally {
        current.busy = false;
        if (sharing === current) renderShareDialog();
    }
}

shareControl('shareOptions').addEventListener('change', event => {
    const current = sharing;
    if (!current?.options) return;
    const { name, checked } = event.target;
    if (!Object.hasOwn(current.options, name)) return;
    current.options[name] = checked;
    current.options.textLimit = undefined;
    setShareStatus('');
    renderShareDialog();
});
shareControl('shareShorten').addEventListener('click', () => {
    const { options, preview } = sharing;
    options.textLimit = preview.length > preview.limit ? preview.maxText : undefined;
    setShareStatus('');
    renderShareDialog();
});
shareControl('shareRetry').addEventListener('click', () => {
    const { item, changed } = sharing;
    closeShareDialog();
    openShareDialog(item, changed);
});
shareControl('shareSend').addEventListener('click', sendFilmRecommendation);
shareControl('shareCopy').addEventListener('click', async () => {
    const current = sharing;
    const copied = await copyText(current.link, false);
    if (sharing === current) setShareStatus(copied ? 'Ссылка скопирована.' : 'Не удалось скопировать ссылку.');
});
shareControl('shareFallback').addEventListener('click', () => {
    sharing.forceLink = true;
    setShareStatus('');
    renderShareDialog();
});
shareControl('shareClose').addEventListener('click', closeShareDialog);
shareControl('sharePoster').addEventListener('error', () => {
    if (!sharing?.transport?.photo) return;
    if (sharing.transport.mode === 'telegram') sharing.previewPosterFailed = true;
    else sharing.posterFailed = true;
    renderShareDialog();
});
shareControl('shareText').addEventListener('click', event => {
    const button = event.target.closest('.share-spoiler');
    if (!button) return;
    const reveal = button.getAttribute('aria-expanded') === 'false';
    button.setAttribute('aria-expanded', String(reveal));
    button.setAttribute('aria-label', reveal ? 'Скрыть рецензию со спойлерами' : 'Показать рецензию со спойлерами');
});
shareDialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeShareDialog();
});
shareDialog.addEventListener('click', event => {
    if (event.target === shareDialog) closeShareDialog();
});
document.addEventListener('tg:ready', renderShareDialog);
