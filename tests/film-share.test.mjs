import assert from 'node:assert/strict';
import test from 'node:test';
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
