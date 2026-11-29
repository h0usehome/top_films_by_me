// Edge Function «telegram»: вход из Telegram Mini App и карточки для «Поделиться».
//
// POST { action: 'auth',  initData }          → сессия Supabase + профиль
// POST { action: 'prepare-film-share', initData, filmId, filmType, options, media, fingerprint } → подготовленное сообщение
//
// Подлинность пользователя проверяется подписью initData (HMAC токеном бота),
// поэтому проверка JWT у функции выключена.
//
// Секреты (Supabase → Edge Functions → Secrets):
//   TELEGRAM_BOT_TOKEN  — токен от @BotFather (обязательно)
//   TELEGRAM_APP_URL    — прямая ссылка на Mini App вида https://t.me/<бот>/<app> (необязательно;
//                         без неё кнопки ведут на https://t.me/<бот>?start=…)
//   APP_SITE_URL        — публичный адрес сайта (по умолчанию GitHub Pages проекта)
// SUPABASE_URL, SUPABASE_ANON_KEY и SUPABASE_SERVICE_ROLE_KEY Supabase задаёт сам.

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import {
    FILM_TYPES, TEXT_MESSAGE_LIMIT, filmRecommendation, filmShareUrl, shareFingerprint,
    telegramPosterUrl, validFilmId
} from './film-share.mjs';

const BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
const APP_URL = (Deno.env.get('TELEGRAM_APP_URL') ?? '').replace(/\/+$/, '');
const SITE_URL = Deno.env.get('APP_SITE_URL') ?? 'https://h0usehome.github.io/top_films_by_me/';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const INIT_DATA_TTL = 24 * 60 * 60; // initData старше суток не принимаем

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });

class HttpError extends Error {
    constructor(public status: number, message: string, public code?: string) { super(message); }
}

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    try {
        if (!BOT_TOKEN) throw new HttpError(500, 'TELEGRAM_BOT_TOKEN не задан в секретах функции');
        const body = await req.json().catch(() => ({}));
        const tgUser = await verifyInitData(String(body.initData ?? ''));

        if (body.action === 'auth') return json(await auth(tgUser));
        if (body.action === 'prepare-film-share') return json(await prepareShare(tgUser, body));
        throw new HttpError(400, 'Неизвестное действие');
    } catch (err) {
        if (err instanceof HttpError) return json({ error: err.message, code: err.code }, err.status);
        return json({ error: 'Не удалось выполнить запрос' }, 500);
    }
});

// ---------- Проверка initData ----------
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

type TgUser = { id: number; first_name?: string; last_name?: string; username?: string; photo_url?: string };

async function hmac(key: BufferSource, data: string) {
    const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data));
}

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function verifyInitData(initData: string): Promise<TgUser> {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) throw new HttpError(401, 'Нет подписи Telegram');
    params.delete('hash');

    const checkString = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    const secret = await hmac(new TextEncoder().encode('WebAppData'), BOT_TOKEN);
    if (toHex(await hmac(secret, checkString)) !== hash) throw new HttpError(401, 'Неверная подпись Telegram');

    const authDate = Number(params.get('auth_date'));
    const age = Date.now() / 1000 - authDate;
    if (!Number.isInteger(authDate) || age < -60 || age > INIT_DATA_TTL) throw new HttpError(401, 'Сессия Telegram устарела, перезапустите приложение');

    const user = JSON.parse(params.get('user') || 'null');
    if (!Number.isSafeInteger(user?.id) || user.id <= 0) throw new HttpError(401, 'Нет данных пользователя');
    return user;
}

// ---------- Вход ----------

const PROFILE_FIELDS = 'id, handle, display_name, title, avatar_url';

async function auth(tg: TgUser) {
    const name = [tg.first_name, tg.last_name].filter(Boolean).join(' ').slice(0, 64) || null;
    let { data: profile } = await admin.from('profiles').select(PROFILE_FIELDS).eq('tg_id', tg.id).maybeSingle();

    let email: string;
    if (profile) {
        const { data, error } = await admin.auth.admin.getUserById(profile.id);
        if (error || !data.user?.email) throw new HttpError(500, 'Аккаунт не найден');
        email = data.user.email;
        // Аватар и имя подтягиваем из Telegram, если человек не задал своё
        const patch: Record<string, string> = {};
        if (tg.photo_url && tg.photo_url !== profile.avatar_url) patch.avatar_url = tg.photo_url;
        if (!profile.display_name && name) patch.display_name = name;
        if (Object.keys(patch).length) {
            await admin.from('profiles').update(patch).eq('id', profile.id);
            profile = { ...profile, ...patch };
        }
    } else {
        email = `tg${tg.id}@telegram.user`;
        const { data, error } = await admin.auth.admin.createUser({
            email, email_confirm: true, user_metadata: { tg_id: tg.id, name }
        });
        if (error || !data.user) throw new HttpError(500, `Не удалось создать аккаунт: ${error?.message}`);
        const handle = await freeHandle(tg.username);
        const row = { id: data.user.id, tg_id: tg.id, handle, display_name: name, avatar_url: tg.photo_url ?? null };
        const { error: insertError } = await admin.from('profiles').insert(row);
        if (insertError) throw new HttpError(500, `Не удалось создать профиль: ${insertError.message}`);
        profile = { id: row.id, handle, display_name: name, title: null, avatar_url: row.avatar_url };
    }

    // Сессию выдаём через одноразовую ссылку входа: письмо при этом не отправляется
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
    if (linkError) throw new HttpError(500, linkError.message);
    const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: otp, error: otpError } = await anon.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' });
    if (otpError || !otp.session) throw new HttpError(500, otpError?.message ?? 'Не удалось выдать сессию');

    const { access_token, refresh_token, expires_at } = otp.session;
    return { access_token, refresh_token, expires_at, profile, app_link: await appLink() };
}

// Адрес коллекции: ник в Telegram, если свободен, иначе случайный
async function freeHandle(username?: string) {
    const nick = (username || '').toLowerCase();
    if (/^[a-z0-9_]{3,32}$/.test(nick)) {
        const { data } = await admin.from('profiles').select('id').eq('handle', nick).maybeSingle();
        if (!data) return nick;
    }
    for (;;) {
        const candidate = 'id' + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
        const { data } = await admin.from('profiles').select('id').eq('handle', candidate).maybeSingle();
        if (!data) return candidate;
    }
}

// ---------- Ссылки на приложение ----------

let botUsername: string | null = null;

async function appLink() {
    if (APP_URL) return { base: APP_URL, param: 'startapp' };
    if (!botUsername) botUsername = (await tgApi('getMe', {})).username;
    return { base: `https://t.me/${botUsername}`, param: 'start' };
}

// ---------- Поделиться ----------

type ShareOptions = { rating: boolean; review: boolean; recommend: boolean; spoiler: boolean; textLimit?: number };

function shareOptions(raw: unknown): ShareOptions {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Не указаны параметры рекомендации');
    const { rating, review, recommend, spoiler, textLimit } = raw as ShareOptions;
    if (typeof rating !== 'boolean' || typeof review !== 'boolean'
        || typeof recommend !== 'boolean' || typeof spoiler !== 'boolean'
        || (textLimit !== undefined && (!Number.isInteger(textLimit) || textLimit < 1 || textLimit > TEXT_MESSAGE_LIMIT))) {
        throw new HttpError(400, 'Неверные параметры рекомендации');
    }
    return { rating, review, recommend, spoiler, textLimit };
}

async function reachablePhoto(poster: string) {
    const url = telegramPosterUrl(poster);
    if (!url) return '';
    try {
        const res = await fetch(url, {
            method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(4000),
            headers: { accept: 'image/jpeg' }
        });
        const size = Number(res.headers.get('content-length'));
        return res.ok && res.headers.get('content-type')?.split(';')[0] === 'image/jpeg' && size <= 5_000_000 ? url : '';
    } catch {
        return '';
    }
}

async function prepareShare(tg: TgUser, body: Record<string, unknown>) {
    const { filmId, filmType, media, fingerprint } = body;
    if (typeof filmId !== 'string' || !validFilmId(filmId) || typeof filmType !== 'string' || !FILM_TYPES.includes(filmType)) {
        throw new HttpError(400, 'Не указан фильм');
    }
    if ((media !== 'photo' && media !== 'text') || typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) {
        throw new HttpError(400, 'Откройте предпросмотр рекомендации заново');
    }
    const options = shareOptions(body.options);

    const { data: profile, error: profileError } = await admin.from('profiles').select('id').eq('tg_id', tg.id).maybeSingle();
    if (profileError) throw new HttpError(500, 'Не удалось проверить аккаунт');
    if (!profile) throw new HttpError(401, 'Войдите в MyCollection через Telegram');

    const { data: allowed, error: limitError } = await admin.rpc('claim_telegram_share', { account_id: profile.id });
    if (limitError) throw new HttpError(500, 'Не удалось подготовить сообщение');
    if (!allowed) throw new HttpError(429, 'Слишком много запросов. Попробуйте через минуту', 'rate_limited');

    const { data: film, error: filmError } = await admin.from('collection')
        .select('type,title,poster,year,genres,description,tmdb_type')
        .eq('id', filmId).eq('type', filmType).maybeSingle();
    if (filmError) throw new HttpError(500, 'Не удалось загрузить фильм');
    if (!film) throw new HttpError(404, 'Фильм не найден');

    let personal = null;
    if (options.rating || options.review) {
        const { data, error } = await admin.from('collection').select('rating,review')
            .eq('id', filmId).eq('type', filmType).eq('owner_id', profile.id).maybeSingle();
        if (error) throw new HttpError(500, 'Не удалось загрузить данные вашей коллекции');
        personal = data;
    }
    const siteUrl = new URL(SITE_URL);
    if (siteUrl.protocol !== 'https:') throw new HttpError(500, 'Неверный публичный адрес MyCollection');
    const link = filmShareUrl(siteUrl, filmType, filmId);
    const recommendation = filmRecommendation({ ...film, ...personal }, options, link, {
        formatted: true, photo: media === 'photo'
    });
    if (recommendation.length > recommendation.limit) throw new HttpError(422, 'Сократите текст в предпросмотре', 'too_long');
    if (await shareFingerprint(recommendation) !== fingerprint) {
        throw new HttpError(409, 'Данные карточки изменились. Откройте предпросмотр заново', 'share_changed');
    }

    const photo = media === 'photo' ? await reachablePhoto(recommendation.poster) : '';
    const photoError = () => new HttpError(422, 'Не удалось прикрепить постер', 'poster_unavailable');
    if (media === 'photo' && !photo) throw photoError();
    const id = crypto.randomUUID();
    const result = photo
        ? {
            type: 'photo', id, photo_url: photo, thumbnail_url: photo,
            caption: recommendation.message, caption_entities: recommendation.entities
        }
        : {
            type: 'article', id, title: recommendation.title,
            input_message_content: {
                message_text: recommendation.message, entities: recommendation.entities,
                link_preview_options: { is_disabled: true }
            }
        };
    try {
        const prepared = await tgApi('savePreparedInlineMessage', {
            user_id: tg.id, result,
            allow_user_chats: true, allow_bot_chats: true, allow_group_chats: true, allow_channel_chats: true
        });
        return { id: prepared.id, expiration_date: prepared.expiration_date };
    } catch (err) {
        if (photo && err instanceof HttpError && err.code === 'telegram_photo') throw photoError();
        throw err;
    }
}

async function tgApi(method: string, body: unknown) {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000)
    });
    const data = await res.json();
    if (!data.ok) {
        if (data.error_code === 429) throw new HttpError(429, 'Telegram просит повторить попытку позже', 'rate_limited');
        const photo = /photo|image|web ?page|http url|wrong file/i.test(String(data.description ?? ''));
        throw new HttpError(502, 'Telegram не смог подготовить сообщение', photo ? 'telegram_photo' : 'telegram_error');
    }
    return data.result;
}
