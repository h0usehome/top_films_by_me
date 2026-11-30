import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import * as format from '../supabase/functions/telegram/film-share.mjs';
import {
    FILM_LINK_LABEL, filmRecommendation, filmShareUrl, shareFingerprint, sharePosterUrl, telegramPosterUrl,
    telegramShareLink, validFilmId
} from '../supabase/functions/telegram/film-share.mjs';

const url = filmShareUrl('https://example.com/MyCollection/', 'movies', '42');
const film = {
    title: 'Престиж', year: 2006, type: 'movies', genres: 'Триллер, Драма, , Детектив',
    rating: 9, review: 'Вторая строка 👨‍👩‍👧 & <b>текст</b>\nПосле финала',
    description: 'Два иллюзиониста в Лондоне.\n\n🌍 Великобритания · 2 ч 10 мин',
    poster: 'https://image.tmdb.org/t/p/w154/Prestige.jpg'
};
const defaults = { rating: true, review: true, recommend: false, spoiler: false };

test('собирает фото и подпись по порядку, используя личную оценку и рецензию', () => {
    const post = filmRecommendation(film, { ...defaults, recommend: true }, url, { photo: true, formatted: true });
    assert.equal(post.message, [
        'Престиж (2006)\nТриллер · Драма · Детектив · 2 ч 10 мин',
        '⭐ Моя оценка: 9/10', '✅ Рекомендую к просмотру', 'Моя рецензия', film.review, FILM_LINK_LABEL
    ].join('\n\n'));
    assert.equal(post.poster, 'https://image.tmdb.org/t/p/w500/Prestige.jpg');
    assert.equal(post.entities.at(-1).url, url);
    assert.equal(post.message.slice(post.entities[0].offset, post.entities[0].length), 'Престиж (2006)');
    assert.equal(post.limit, 1024);
});

test('использует описание при выключенной, отсутствующей или пустой рецензии', () => {
    for (const post of [
        filmRecommendation(film, { ...defaults, review: false }, url),
        filmRecommendation({ ...film, review: null }, defaults, url),
        filmRecommendation({ ...film, review: '  \n\t ' }, defaults, url)
    ]) {
        assert.equal(post.heading, 'Описание фильма');
        assert.equal(post.text, 'Два иллюзиониста в Лондоне.\n\n🌍 Великобритания');
        assert.ok(!post.message.includes('Моя рецензия'));
    }
});

test('пропускает пустые поля, сохраняет 0 и не использует внешний рейтинг', () => {
    const bare = { title: 'Фильм', vote_average: 10 };
    const post = filmRecommendation(bare, defaults, url);
    assert.equal(post.message, `Фильм\n\n${FILM_LINK_LABEL}: ${url}`);
    assert.equal(post.poster, '');
    assert.equal(post.limit, 4096);
    assert.equal(filmRecommendation({ ...bare, rating: 0 }, defaults, url).rating, '⭐ Моя оценка: 0/10');
    assert.equal(filmRecommendation(film, { ...defaults, rating: false }, url).rating, '');
    assert.equal(filmRecommendation(film, defaults, url).recommended, '');
});

test('форматирует длительность серии и различает типы в ссылках', () => {
    for (const type of ['series', 'cartoons']) {
        const link = filmShareUrl('https://example.com/MyCollection/?u=other#tgWebAppData=secret', type, '42');
        assert.equal(link, `https://example.com/MyCollection/?film=42&film_type=${type}`);
        const post = filmRecommendation({ ...film, genres: '', type, tmdb_type: 'tv' }, defaults, link);
        assert.equal(post.meta, '2 ч 10 мин / серия');
    }
    assert.throws(() => filmShareUrl(url, 'tv', '42'));
    assert.equal(validFilmId('9223372036854775807'), true);
    for (const id of ['0', '42&owner_id=42', '-1', '9223372036854775808']) assert.equal(validFilmId(id), false);
});

test('оставляет введённый текст буквальным и закрывает спойлером только тело рецензии', () => {
    const post = filmRecommendation(film, { ...defaults, spoiler: true }, url, { formatted: true });
    const spoiler = post.entities.find(entity => entity.type === 'spoiler');
    assert.equal(post.message.slice(spoiler.offset, spoiler.offset + spoiler.length), film.review);
    assert.equal(post.entities.find(entity => entity.type === 'text_link').url, url);
    const description = filmRecommendation(film, { ...defaults, review: false, spoiler: true }, url);
    assert.ok(!description.spoiler);
});

test('сокращает только по команде, сохраняя поля, оригинал и целые эмодзи', () => {
    const review = '👨‍👩‍👧'.repeat(800);
    const input = { ...film, review };
    const original = filmRecommendation(input, defaults, url, { formatted: true, photo: true });
    assert.ok(original.length > 1024);
    assert.equal(original.text, review);
    const cut = filmRecommendation(input, { ...defaults, textLimit: original.maxText }, url, { formatted: true, photo: true });
    assert.ok(cut.length <= 1024);
    assert.match(cut.text, /^(?:👨‍👩‍👧)+…$/u);
    assert.ok(cut.message.startsWith(original.title) && cut.message.includes(original.rating) && cut.message.endsWith(FILM_LINK_LABEL));
    assert.equal(input.review, review);
});

test('ссылка для резервной отправки содержит адрес карточки ровно один раз', () => {
    const post = filmRecommendation(film, defaults, url, { mode: 'link' });
    const route = new URL(telegramShareLink(post));
    assert.equal(route.origin + route.pathname, 'https://t.me/share/url');
    assert.equal(route.searchParams.get('url'), url);
    assert.equal(post.message, `${url}\n${route.searchParams.get('text')}`);
    assert.equal(post.message.split(url).length, 2);
});

test('сервер принимает адреса JPG только из разрешённых источников', () => {
    for (const raw of ['javascript:alert(10)', 'https://user:pass@image.tmdb.org/t/p/w500/p.jpg', 'http://image.tmdb.org/t/p/w500/p.jpg']) {
        assert.equal(sharePosterUrl(raw), '');
    }
    for (const raw of ['https://image.tmdb.org.example.org/t/p/w500/p.jpg', 'https://image.tmdb.org/t/p/w500/p.png', 'https://127.0.0.1/p.jpg']) {
        assert.equal(telegramPosterUrl(sharePosterUrl(raw)), '');
    }
    assert.equal(telegramPosterUrl(sharePosterUrl(film.poster)), 'https://image.tmdb.org/t/p/w500/Prestige.jpg');
});

test('сервер и предпросмотр сверяют одинаковые подписи и обнаруживают изменения', async () => {
    const post = filmRecommendation(film, defaults, url, { formatted: true, photo: true });
    assert.equal(await shareFingerprint(post), await shareFingerprint(structuredClone(post)));
    const changed = filmRecommendation({ ...film, review: 'Изменённый отзыв' }, defaults, url, { formatted: true, photo: true });
    assert.notEqual(await shareFingerprint(post), await shareFingerprint(changed));
});

const cases = JSON.parse(readFileSync(new URL('../mycollection-share-fix/share-fix-cases.json', import.meta.url), 'utf8'));

for (const { id, raw } of cases.encoding_cases) {
    test(`fallback сохраняет исходный текст: ${id}`, () => {
        const link = telegramShareLink({ url, linkShareText: raw });
        const encoded = link.split('&text=')[1];
        assert.equal(decodeURIComponent(encoded), raw);
        const params = new URL(link).searchParams;
        assert.deepEqual(params.getAll('url'), [url]);
        assert.deepEqual(params.getAll('text'), [raw]);
    });
}

const jpeg = [0xff, 0xd8, 0xff];
const ottUrl = 'https://avatars.mds.yandex.net/get-ott/1234/abc-def/600x900';
function mockJpeg(status = 206, size = 5000) {
    return new Response(Uint8Array.from(jpeg), {
        status, headers: { 'content-type': 'image/jpeg', ...(status === 206
            ? { 'content-range': `bytes 0-2/${size}` } : { 'content-length': String(size) }) }
    });
}

for (const { id, input, expect } of cases.message_cases) {
    test(`подготовка рекомендации: ${id}`, async () => {
        const target = input.film_url || url;
        // Синтетическим постерам из ТЗ соответствует доверенный CDN в сетевом mock.
        const source = input.poster_url ? ottUrl : '';
        const data = { ...film, ...input, poster: source, review: input.review?.repeat(input.repeat_review || 1) };
        const media = await format.resolveTelegramPoster(source, async (request, options) => {
            assert.equal(request, ottUrl);
            assert.equal(options.redirect, 'manual');
            assert.equal(options.headers.range, 'bytes=0-2');
            return input.mock_poster_status ? new Response(null, { status: input.mock_poster_status }) : mockJpeg();
        });
        if (expect.explicit_fallback_or_retryable_error) {
            assert.equal(media, '');
            return; // Сетевой отказ не даёт создать photo result.
        }
        const transport = { formatted: true, photo: Boolean(media) };
        let recommendation = filmRecommendation(data, defaults, target, transport);
        if (recommendation.length > recommendation.limit) {
            recommendation = filmRecommendation(data, { ...defaults, textLimit: recommendation.maxText }, target, transport);
        }
        const result = format.telegramInlineResult(recommendation, id, media);
        if (expect.type) assert.equal(result.type, expect.type);
        if (expect.text_fallback) assert.equal(result.type, 'article');
        if (expect.has_input_message_content === false) assert.ok(!('input_message_content' in result));
        const text = result.caption || result.input_message_content.message_text;
        for (const part of expect.contains || []) {
            if (part === target) assert.equal(result.caption_entities.at(-1).url, target);
            else assert.ok(text.includes(part));
        }
        for (const part of expect.excludes || []) assert.ok(!text.includes(part));
        if (expect.url_at_end) {
            const entity = result.caption_entities.at(-1);
            assert.equal(entity.url, target);
            assert.equal(entity.offset + entity.length, text.length);
        }
        if (expect.max_caption_characters) assert.ok(text.length <= expect.max_caption_characters);
        if (expect.valid_unicode) assert.ok(text.isWellFormed());
    });
}

test('проверка постера различает JPEG, слишком большой файл и недоверенный редирект', async () => {
    assert.equal(await format.resolveTelegramPoster(ottUrl, async () => mockJpeg(200)), ottUrl);
    assert.equal(await format.resolveTelegramPoster(ottUrl, async () => mockJpeg(206, 5_000_001)), '');
    assert.equal(await format.resolveTelegramPoster(ottUrl, async () =>
        new Response('html', { headers: { 'content-type': 'image/jpeg' } })), '');
    const lookedUp = [];
    const approved = 'https://image.tmdb.org/t/p/w500/Poster.jpg';
    assert.equal(await format.resolveTelegramPoster(ottUrl, async address => {
        lookedUp.push(address);
        return address === ottUrl ? new Response(null, { status: 302, headers: { location: approved } }) : mockJpeg();
    }), approved);
    assert.deepEqual(lookedUp, [ottUrl, approved]);
    lookedUp.length = 0;
    assert.equal(await format.resolveTelegramPoster(ottUrl, async address => {
        lookedUp.push(address);
        return new Response(null, { status: 302, headers: { location: 'https://example.invalid/poster.jpg' } });
    }), '');
    assert.deepEqual(lookedUp, [ottUrl]);
});

const dialogSource = readFileSync(new URL('../share-dialog.js', import.meta.url), 'utf8');

function shareUI({ failed = false, fallback = false } = {}) {
    const controls = new Map(), callbacks = [], listeners = new Map(), notices = [], requests = [];
    const openedLinks = [], control = id => {
        if (!controls.has(id)) controls.set(id, {
            open: true, disabled: false, calls: 0, events: {}, elements: { spoiler: {} },
            addEventListener(event, run) { this.events[event] = run; },
            close() { this.calls++; this.open = false; }, getAttribute() { return null; }
        });
        return controls.get(id);
    };
    let notifyNative;
    const nativeStarted = new Promise(resolve => { notifyNative = resolve; });
    const tg = {
        isVersionAtLeast: () => !fallback,
        shareMessage(id, callback) { callbacks.push(callback); notifyNative(); },
        onEvent(name, listener) { listeners.set(name, listener); },
        offEvent(name, listener) { if (listeners.get(name) === listener) listeners.delete(name); },
        openTelegramLink(link) { openedLinks.push(link); },
        close() { assert.fail('Не закрывать Mini App'); }
    };
    const context = createContext({
        shareFormat: Promise.resolve(format), AbortController, queueMicrotask,
        document: { getElementById: control, addEventListener() {} },
        window: { tgApp: tg, async tgPrepareShare(body) {
            requests.push(body);
            if (failed) throw Error('mock rejection');
            return { id: 'test', expiration_date: Math.ceil(Date.now() / 1000) + 60 };
        } },
        $: control, escapeHtml: String, sheetOpen: () => false, trailerOpen: () => false,
        unlockScroll() {}, notifyChange() {}, toast: message => notices.push(message)
    });
    // Подставляем настоящий модуль форматирования без экспериментального загрузчика ES-модулей vm.
    assert.match(dialogSource, /^const shareFormat = import\(/m);
    runInContext(dialogSource.replace(/^const shareFormat = import\([^\n]+\);\n/m, ''), context);
    function open() {
        const currentFilm = { ...film, id: 1 };
        context.state = { controller: new AbortController(), format, item: currentFilm, film: currentFilm,
            poster: format.sharePosterUrl(currentFilm.poster), link: url, options: { ...defaults }, busy: false };
        control('shareDialog').open = true;
        runInContext('sharing = state; renderShareDialog()', context);
    }
    open();
    return { open, control, callbacks, listeners, requests, openedLinks, notices, nativeStarted,
        send: () => runInContext('sendFilmRecommendation()', context),
        close: () => runInContext('closeShareDialog()', context) };
}

for (const { id, expect } of cases.ui_cases) {
    test(`состояние окна: ${id}`, async () => {
        const ui = shareUI({ failed: id === 'api_error', fallback: id === 'legacy_fallback' });
        const initial = ui.send();
        if (id === 'double_click') await ui.send();
        if (!['api_error', 'legacy_fallback'].includes(id)) {
            await Promise.race([ui.nativeStarted, initial.then(() => assert.fail('Telegram не открыл отправку'))]);
        }
        const dialog = ui.control('shareDialog');
        if (id === 'prepared_only') {
            assert.equal(dialog.open, expect.dialog_open);
            assert.equal(Boolean(ui.notices.length), expect.success_notice);
            assert.equal(ui.control('shareSend').disabled, true);
        }
        if (id === 'double_click') assert.equal(ui.requests.length, expect.active_share_operations);
        if (id === 'stale_callback') { ui.close(); ui.open(); }
        const sent = ['sent', 'duplicate_callback', 'stale_callback'].includes(id);
        ui.callbacks[0]?.(sent);
        if (id === 'duplicate_callback') ui.callbacks[0](true);
        await initial;
        if (id === 'prepared_only') return;
        assert.equal(ui.listeners.size, 0);
        if (expect.dialog_open !== undefined) assert.equal(dialog.open, expect.dialog_open);
        if (expect.new_dialog_open) assert.equal(dialog.open, true);
        if (expect.success_notice !== undefined) assert.equal(Boolean(ui.notices.length), expect.success_notice);
        if (expect.success_notices) assert.equal(ui.notices.length, expect.success_notices);
        if (expect.close_calls) assert.equal(dialog.calls, expect.close_calls);
        if (expect.retry_enabled) assert.equal(ui.control('shareSend').disabled, false);
        if (expect.error_notice) assert.match(ui.control('shareStatus').textContent, /Попробуйте ещё раз/);
        if (expect.manual_close_available) {
            assert.equal(ui.openedLinks.length, 1);
            ui.control('shareClose').events.click();
            assert.equal(dialog.open, false);
        }
    });
}

test('ошибка картинки в предпросмотре оставляет отправку фото в Mini App', async () => {
    const ui = shareUI({ failed: true });
    ui.control('sharePoster').events.error();
    assert.equal(ui.control('sharePoster').hidden, true);
    await ui.send();
    assert.equal(ui.requests[0].media, 'photo');
});

test('Telegram сообщает об ошибке и оставляет окно открытым для повтора', async () => {
    const ui = shareUI();
    const pending = ui.send();
    await Promise.race([ui.nativeStarted, pending.then(() => assert.fail('Telegram не открыл отправку'))]);
    ui.callbacks[0](false);
    ui.listeners.get('shareMessageFailed')({ error: 'MESSAGE_SEND_FAILED' });
    await pending;
    assert.equal(ui.listeners.size, 0);
    assert.equal(ui.control('shareDialog').open, true);
    assert.equal(ui.control('shareSend').disabled, false);
    assert.match(ui.control('shareStatus').textContent, /Попробуйте ещё раз/);
});
