export const PHOTO_CAPTION_LIMIT = 1024;
export const TEXT_MESSAGE_LIMIT = 4096;
export const FILM_TYPES = ['movies', 'series', 'cartoons'];
export const FILM_LINK_LABEL = 'Подробнее в MyCollection';

export function validFilmId(id) {
    return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id)
        && (id.length < 19 || id <= '9223372036854775807');
}

export function filmShareUrl(base, type, id) {
    if (!FILM_TYPES.includes(type) || !validFilmId(String(id))) throw new Error('Не указан фильм');
    const url = new URL(base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Неверный адрес MyCollection');
    url.hash = '';
    url.search = '';
    url.searchParams.set('film', String(id));
    url.searchParams.set('film_type', type);
    return url.href;
}

export function sharePosterUrl(raw) {
    try {
        const url = new URL(String(raw ?? '').trim());
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
        url.hash = '';
        if (url.hostname === 'drive.google.com') {
            const id = url.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1] || url.searchParams.get('id');
            return /^[\w-]+$/.test(id || '') ? `https://lh3.googleusercontent.com/d/${id}` : '';
        }
        if (url.hostname === 'image.tmdb.org') {
            url.pathname = url.pathname.replace(/^\/t\/p\/[^/]+\//, '/t/p/w500/');
        }
        if (url.hostname === 'avatars.mds.yandex.net' && url.pathname.startsWith('/get-kinopoisk-image/')) {
            url.pathname = url.pathname.replace(/\/[^/]+$/, '/600x900');
        }
        return url.href;
    } catch {
        return '';
    }
}

export function telegramPosterUrl(url) {
    if (!url) return '';
    const { hostname, pathname, protocol, port, username, password } = new URL(url);
    if (protocol !== 'https:' || port || username || password) return '';
    const allowed = (hostname === 'image.tmdb.org' && /^\/t\/p\/w500\/[\w-]+\.jpe?g$/i.test(pathname))
        || (hostname === 'avatars.mds.yandex.net' && (/^\/get-kinopoisk-image\/[\w/-]+\/600x900$/.test(pathname)
            || /^\/get-ott\/\d+\/[\w-]+\/600x900$/.test(pathname)))
        || (hostname === 'lh3.googleusercontent.com' && /^\/d\/[\w-]+$/.test(pathname));
    return allowed ? url : '';
}

export async function resolveTelegramPoster(poster, fetchPoster = fetch) {
    const signal = AbortSignal.timeout(4000);
    try {
        let url = telegramPosterUrl(poster);
        for (let redirects = 0; url && redirects <= 2; redirects++) {
            const response = await fetchPoster(url, {
                redirect: 'manual', signal, headers: { accept: 'image/jpeg', range: 'bytes=0-2' }
            });
            try {
                if ([301, 302, 303, 307, 308].includes(response.status)) {
                    const location = response.headers.get('location');
                    url = location ? telegramPosterUrl(new URL(location, url).href) : '';
                    continue;
                }
                const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
                if (![200, 206].includes(response.status) || mime !== 'image/jpeg' || !response.body) return '';
                const length = response.status === 206
                    ? response.headers.get('content-range')?.match(/^bytes 0-\d+\/(\d+)$/)?.[1]
                    : response.headers.get('content-length');
                if ((response.status === 206 && !length) || (length && (Number(length) < 3 || Number(length) > 5_000_000))) return '';
                const reader = response.body.getReader();
                const signature = [0xff, 0xd8, 0xff];
                try {
                    let read = 0;
                    while (read < signature.length) {
                        const { value, done } = await reader.read();
                        if (done) return '';
                        for (const byte of value) {
                            if (byte !== signature[read++]) return '';
                            if (read === signature.length) return url;
                        }
                    }
                } finally {
                    reader.releaseLock();
                }
            } finally {
                await response.body?.cancel().catch(() => {});
            }
        }
    } catch {
        // Недоступный или неподдерживаемый постер обрабатывается вызывающим кодом.
    }
    return '';
}

function shareText(value) {
    return String(value ?? '').replace(/\[img\]https?:\/\/[^\s<>]+?\[\/img\]/gi, '').trim();
}

export function getReview(film) {
    return shareText(film.review);
}

export function hasRating(film) {
    return film.rating != null && String(film.rating).trim() !== '';
}

function descriptionParts(raw) {
    const description = shareText(raw);
    // «Быстрое заполнение» хранит продолжительность последней характеристикой строки 🌍.
    const facts = description.match(/^🌍[ \t]+([^\r\n]+)$/mu);
    if (!facts) return { description, runtime: '' };
    const parts = facts[1].split('·').map(part => part.trim());
    const runtime = parts.at(-1);
    if (!/^(?:\d+ ч(?: \d+ мин)?|\d+ мин)$/.test(runtime)) return { description, runtime: '' };
    parts.pop();
    const line = parts.length ? `🌍 ${parts.join(' · ')}` : '';
    return { description: description.replace(facts[0], line).trim(), runtime };
}

function shorten(text, limit) {
    if (text.length <= limit || limit == null) return text;
    let end = limit - 1;
    if (end <= 0) return '…';
    // Не разрезаем составные эмодзи и символы с диакритикой.
    if (typeof Intl.Segmenter === 'function') {
        const segment = new Intl.Segmenter().segment(text).containing(end - 1);
        if (segment.index + segment.segment.length > end) end = segment.index;
    } else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    return text.slice(0, end).trimEnd() + '…';
}

export function filmRecommendation(film, options, url, { formatted = false, photo = false, mode } = {}) {
    const title = [String(film.title ?? '').trim(), film.year ? `(${film.year})` : ''].filter(Boolean).join(' ');
    const { description, runtime } = descriptionParts(film.description);
    const series = film.type === 'series' || film.tmdb_type === 'tv';
    const genres = String(film.genres ?? '').split(',').map(genre => genre.trim()).filter(Boolean);
    if (runtime) genres.push(series ? `${runtime} / серия` : runtime);
    const meta = genres.join(' · ');
    const rating = options.rating && hasRating(film) ? `⭐ Моя оценка: ${film.rating}/10` : '';
    const recommended = options.recommend ? '✅ Рекомендую к просмотру' : '';
    const review = options.review ? getReview(film) : '';
    const fullText = review || description;
    const heading = fullText ? (review ? 'Моя рецензия' : 'Описание фильма') : '';
    const text = shorten(fullText, options.textLimit);
    const spoiler = Boolean(review && options.spoiler);
    const parts = [];
    const entities = [];
    let offset = 0;

    function add(value, type, extra = {}, separator = '\n\n') {
        if (!value) return;
        if (parts.length) {
            parts.push(separator);
            offset += separator.length;
        }
        if (type) entities.push({ type, offset, length: value.length, ...extra });
        parts.push(value);
        offset += value.length;
    }

    add(title, 'bold');
    add(meta, null, {}, '\n');
    add(rating);
    add(recommended);
    add(heading, 'bold');
    add(text, spoiler ? 'spoiler' : null, {}, '\n\n');
    add(formatted ? FILM_LINK_LABEL : `${FILM_LINK_LABEL}: ${url}`, formatted ? 'text_link' : null, { url });

    const linkShareText = `${FILM_LINK_LABEL}\n\n${parts.slice(0, -2).join('')}`.trimEnd();
    // t.me/share/url вставляет переданный URL перед дополнительным текстом.
    const message = mode === 'link' ? `${url}\n${linkShareText}` : parts.join('');
    const limit = photo ? PHOTO_CAPTION_LIMIT : TEXT_MESSAGE_LIMIT;
    const maxText = limit - (message.length - text.length);
    return {
        title, meta, rating, recommended, heading, text, fullText, spoiler, message, entities, url,
        poster: sharePosterUrl(film.poster),
        length: message.length, limit, maxText,
        linkShareText
    };
}

export async function shareFingerprint(recommendation) {
    const data = JSON.stringify([recommendation.message, recommendation.entities, recommendation.poster]);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function telegramShareLink(recommendation) {
    // Telegram получает %20 для пробелов и %2B для буквальных плюсов.
    return `https://t.me/share/url?url=${encodeURIComponent(recommendation.url)}&text=${encodeURIComponent(recommendation.linkShareText)}`;
}

export function telegramInlineResult(recommendation, id, photo) {
    if (photo) return {
        type: 'photo', id, photo_url: photo, thumbnail_url: photo,
        caption: recommendation.message, caption_entities: recommendation.entities
    };
    return {
        type: 'article', id, title: recommendation.title,
        input_message_content: {
            message_text: recommendation.message, entities: recommendation.entities,
            link_preview_options: { is_disabled: true }
        }
    };
}
