// Rebuilds data.js from the Flight Club playlist on Spotify.
//
// Needs SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET and SPOTIFY_REFRESH_TOKEN in the environment;
// LASTFM_API_KEY is optional; without it popularity and genres come from Deezer alone.
// Popularity and genres come from Last.fm, with Deezer as the fallback (Spotify stopped returning them). Tracks already in data.js
// keep their label and curator name, so only new tracks cost
// extra API calls and hand edits to existing rows survive. window.FC_COUNTRY is hand-maintained;
// artists missing from it are looked up on MusicBrainz (scripts/countries.mjs) and added, never overwritten; window.FC_UPDATED is the time of this run, shown in the site footer; scripts/genre-overrides.json holds hand-set genres per artist; new lead artists without a country are listed in the output.
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { findCountry } from './countries.mjs';
import { cleanTitle } from './titles.mjs';
import { withShareDescription } from './share.mjs';
import { countWords, findLyrics } from './lyrics.mjs';

const PLAYLIST = process.env.SPOTIFY_PLAYLIST_ID || '1noTAUTrixdczkgwNdt3PN';
// DATA_DIR points at another page's folder (such as christmas) to rebuild its data.js and index.html instead of the main ones.
const DIR = new URL(`../${process.env.DATA_DIR ? process.env.DATA_DIR.replace(/^\/+|\/+$/g, '') + '/' : ''}`, import.meta.url);
const FILE = new URL('data.js', DIR);
const API = 'https://api.spotify.com/v1';

const need = (k) => { const v = process.env[k]; if (!v) throw new Error(`Missing environment variable ${k}`); return v; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- existing data ----
const src = await readFile(FILE, 'utf8');
const grab = (name) => {
  const m = src.match(new RegExp(`window\\.${name}=([\\s\\S]*?);\\s*(?=window\\.|$)`));
  if (!m) throw new Error(`Could not find window.${name} in data.js`);
  return JSON.parse(m[1]);
};
const oldTracks = grab('FC_TRACKS'), countries = grab('FC_COUNTRY');
const old = new Map(oldTracks.map((t) => [t.id, t]));

// ---- Spotify ----
const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
  method: 'POST',
  headers: {
    Authorization: 'Basic ' + Buffer.from(`${need('SPOTIFY_CLIENT_ID')}:${need('SPOTIFY_CLIENT_SECRET')}`).toString('base64'),
    'Content-Type': 'application/x-www-form-urlencoded',
  },
  body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: need('SPOTIFY_REFRESH_TOKEN') }),
});
if (!tokenRes.ok) throw new Error(`Token refresh failed: ${tokenRes.status} ${await tokenRes.text()}`);
const token = await tokenRes.json();
if (token.refresh_token && token.refresh_token !== process.env.SPOTIFY_REFRESH_TOKEN) {
  console.warn('::warning::Spotify issued a new refresh token. If later runs fail to authorise, repeat the one-off authorise step and update the SPOTIFY_REFRESH_TOKEN secret.');
}

const get = async (url, { optional = false } = {}) => {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url.startsWith('http') ? url : API + url, { headers: { Authorization: `Bearer ${token.access_token}` } });
    if (res.status === 429 && attempt < 5) { await sleep((+res.headers.get('retry-after') || 2) * 1000); continue; }
    if (res.status >= 500 && attempt < 3) { await sleep(2000 * (attempt + 1)); continue; }
    if (res.ok) return res.json();
    if (optional) { console.warn(`::warning::${url} returned ${res.status}; leaving that detail blank`); return null; }
    const err = new Error(`${url} returned ${res.status}: ${await res.text()}`);
    err.status = res.status;
    throw err;
  }
};

// The endpoint was renamed from /tracks to /items in 2026; try the new name, fall back to the old.
const items = [];
let url = `/playlists/${PLAYLIST}/items?limit=50`;
try { await get(url); } catch (e) { if (e.status !== 403 && e.status !== 404) throw e; url = `/playlists/${PLAYLIST}/tracks?limit=50`; }
while (url) { const page = await get(url); items.push(...page.items); url = page.next; }

const rows = items
  .map((it) => ({ it, tr: it.item ?? it.track }))
  .filter(({ tr }) => tr && tr.id && (tr.type ?? 'track') === 'track' && !tr.is_local);
if (!rows.length) throw new Error('Spotify returned no tracks; refusing to overwrite data.js');

// Curator names: learn "Spotify user id -> name" from tracks we already have.
const votes = new Map();
for (const { it, tr } of rows) {
  const uid = it.added_by?.id, name = old.get(tr.id)?.by;
  if (!uid || !name) continue;
  const v = votes.get(uid) ?? votes.set(uid, new Map()).get(uid);
  v.set(name, (v.get(name) ?? 0) + 1);
}
const curator = new Map([...votes].map(([uid, v]) => [uid, [...v].sort((a, b) => b[1] - a[1])[0][0]]));
const nameFor = async (uid) => {
  if (!uid) return 'Unknown';
  if (!curator.has(uid)) {
    const u = await get(`/users/${encodeURIComponent(uid)}`, { optional: true });
    curator.set(uid, u?.display_name || uid);
    notes.push(`New curator: Spotify user \`${uid}\` shown as "${curator.get(uid)}".`);
  }
  return curator.get(uid);
};

const notes = [];

const tracks = [];
for (const { it, tr } of rows) {
  const was = old.get(tr.id);
  // Spotify no longer returns labels or genres; Deezer fills these in below.
  const g = was?.g ?? [], lb = was?.lb ?? '';
  tracks.push({
    id: tr.id,
    n: cleanTitle(tr.name),          // without Spotify's release notes ("- Mono", "- 2016 Remaster"); see titles.mjs
    al: tr.album?.name ?? was?.al ?? '',
    ar: (tr.artists ?? []).map((a) => a.name),
    rd: tr.album?.release_date ?? was?.rd ?? '',
    ms: tr.duration_ms,
    by: was?.by ?? await nameFor(it.added_by?.id),
    at: it.added_at,
    g,
    lb,
    p: tr.popularity ?? was?.p ?? 0,
    isrc: tr.external_ids?.isrc,
    w: was?.w,                      // lyric word counts, see the lyrics step below
  });
}
tracks.sort((a, b) => a.at.localeCompare(b.at));

// ---- popularity and genres ----
// Spotify no longer returns popularity or genres for this app. With a Last.fm key, p is the track's
// Last.fm listener count on a 0-100 log scale and g is the lead artist's Last.fm tags. Deezer is the
// fallback for both (its track "rank", roughly 0 to 1,000,000, and its album genres) and supplies
// the label for new tracks. Tracks neither service can match keep their previous values.
const norm = (x) => String(x ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const core = (title) => norm(String(title).replace(/\s+[-\u2013]\s+.*$/, '').replace(/\s*[([].*$/, '')) || norm(title);
const deezer = async (path) => {
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(150);
    const res = await fetch('https://api.deezer.com' + path);
    const body = res.ok ? await res.json() : null;
    if (body && !body.error) return body;
    if (body?.error?.code === 800) return null; // no data
    if (body?.error?.code !== 4 && res.ok) return null; // 4 = rate limit, worth a retry
    await sleep(2000 * (attempt + 1));
  }
  throw new Error('Deezer is not responding');
};
const findOnDeezer = async (t) => {
  if (t.isrc) { const hit = await deezer(`/track/isrc:${encodeURIComponent(t.isrc)}`); if (hit?.rank != null) return [hit]; }
  const title = core(t.n), lead = norm(t.ar[0]);
  let found = [];
  for (const q of [`artist:"${t.ar[0]}" track:"${t.n.replace(/"/g, '')}"`, `artist:"${t.ar[0]}" track:"${title}"`, `${t.ar[0]} ${title}`]) {
    const res = await deezer(`/search/track?limit=15&q=${encodeURIComponent(q)}`);
    const byArtist = (res?.data ?? []).filter((d) => { const da = norm(d.artist?.name); return da === lead || da.includes(lead) || lead.includes(da); });
    // Deezer lists the same song on many releases, some with a near-zero rank, so take the
    // most-played copy with the same title; only fall back to a looser title match if there is none.
    const exact = byArtist.filter((d) => core(d.title) === title);
    const loose = byArtist.filter((d) => { const dt = core(d.title); return dt.startsWith(title) || title.startsWith(dt); });
    const hits = exact.length ? exact : loose.filter((d) => Math.abs(d.duration * 1000 - t.ms) <= 12000);
    found = [...found, ...hits.filter((d) => !found.some((f) => f.id === d.id))].sort((a, b) => b.rank - a.rank);
    // A very low rank usually means only an obscure copy turned up; the next, looser search may find the main one.
    if (found.length && found[0].rank >= 30000) break;
  }
  return found.length ? found : null;
};
// Last.fm (optional, needs LASTFM_API_KEY).
const LASTFM = (process.env.LASTFM_API_KEY ?? '').trim();
// Set when Last.fm refuses the key outright (it began answering "Pro Required" in December 2026). From then
// on Last.fm is skipped, and Deezer only fills in tracks that have no popularity or genres yet, so the
// Last.fm-based values already in data.js aren't replaced with figures on a different scale.
let lastfmDown = null;
const NOT_GENRES = /^(seen live|favou?rites?|favou?rite (artists?|bands?|songs?)|awesome|love|loved|beautiful|cool|good|great|amazing|best|all|spotify|check out|albums i own|vinyl|under \d+ listeners|(fe)?male vocalists?|(fe)?male vocals?|vocalists?|singers?|bands?|duos?|[0-9]{2,4}s?|usa?|uk|american|british|english|irish|scottish|welsh|canadian|australian|french|swedish|norwegian|danish|german|european|sweden|norway|denmark|ireland|england|scotland|wales|france|germany|canada|australia|united states|united kingdom|birmingham|producers?|new york|london|brooklyn|chicago|philadelphia|los angeles|california|texas|dublin|manchester)$/;
// One spelling per genre, so the charts don't split "hip hop" from "hip-hop".
const ALIAS = { 'hip hop': 'hip-hop', hiphop: 'hip-hop', lofi: 'lo-fi', 'lo fi': 'lo-fi', 'r&b': 'rnb', 'r and b': 'rnb', 'alt country': 'alt-country', 'synth pop': 'synthpop', 'post punk': 'post-punk', 'post rock': 'post-rock', 'trip hop': 'trip-hop', 'singer songwriter': 'singer-songwriter' };
// Hand corrections by lead artist, for when Last.fm mixes up two acts with the same name.
const OVERRIDES = JSON.parse(await readFile(new URL('./genre-overrides.json', import.meta.url), 'utf8'));
const lfCache = new Map();
const lastfm = async (method, params) => {
  if (lastfmDown) return null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(250);
    const res = await fetch('https://ws.audioscrobbler.com/2.0/?' + new URLSearchParams({ method, ...params, autocorrect: '1', api_key: LASTFM, format: 'json' }));
    const body = await res.json().catch(() => null);
    if (body && !body.error) return body;
    if (body?.error === 6) return null; // not found
    if (body && ![8, 11, 16, 29].includes(body.error)) {
      lastfmDown = `Last.fm error ${body.error}: ${body.message}`;
      console.warn(`::warning::${lastfmDown}; using Deezer only for tracks with no popularity or genres yet.`);
      return null;
    }
    await sleep(2000 * (attempt + 1));
  }
  throw new Error('Last.fm is not responding');
};
// Tags that mention a year or a festival ("sxsw 2008", "best of 2019") describe an event or a list, not a sound.
const NOT_GENRE_BITS = /\b(19|20)\d{2}\b|\b(sxsw|coachella|glastonbury|lollapalooza|primavera|pitchfork|bbc)\b/;
const pickTags = (body, names) => {
  const seen = new Set(names.map(norm)), out = [];
  for (const tag of body?.toptags?.tag ?? []) {
    const raw = String(tag.name).toLowerCase().trim(), name = ALIAS[raw] ?? raw, key = norm(name);
    if (!key || seen.has(key) || NOT_GENRES.test(name) || NOT_GENRE_BITS.test(name) || name.length > 30) continue;
    if (out.length && +tag.count < 25) break; // tags arrive strongest first, scored 0-100
    seen.add(key);
    out.push(name);
    if (out.length === 3) break;
  }
  return out;
};
const lastfmGenres = (t) => {
  const artist = t.ar[0];
  if (!lfCache.has(artist)) lfCache.set(artist, lastfm('artist.gettoptags', { artist }).then((b) => pickTags(b, t.ar)));
  return lfCache.get(artist).then(async (tags) => tags.length ? tags : pickTags(await lastfm('track.gettoptags', { artist, track: t.n }), [...t.ar, t.n]));
};

// Last.fm listener count for a track. Spotify titles often carry a suffix ("- 2016 Remaster") that
// Last.fm files separately, so also ask for the plain title and take the larger audience.
const lastfmListeners = async (t) => {
  const plain = String(t.n).replace(/\s+[-–]\s+.*$/, '').replace(/\s*[([].*$/, '').trim();
  let best = null;
  for (const track of [...new Set([t.n, plain].filter(Boolean))]) {
    const n = +(await lastfm('track.getInfo', { artist: t.ar[0], track }))?.track?.listeners;
    if (Number.isFinite(n) && n > (best ?? -1)) best = n;
  }
  return best;
};
// Listeners run from a handful to millions, so score on a log scale: 100 listeners = 0, 2 million = 100.
const fromListeners = (n) => Math.max(0, Math.min(100, Math.round(((Math.log10(Math.max(n, 1)) - 2) / (Math.log10(2e6) - 2)) * 100)));

const dzAlbums = new Map();
const dzAlbum = (id) => dzAlbums.get(id) ?? dzAlbums.set(id, deezer(`/album/${id}`)).get(id);
const unmatched = [], noGenre = [];
let fromLastfm = 0, popLastfm = 0, popDeezer = 0;
try {
  const scored = [];
  for (const t of tracks) {
    // Deezer: record label for new tracks, plus fallbacks for popularity and genres.
    const hits = await findOnDeezer(t);
    let g = [], lb = '';
    // Genres and label sit on the album. Some releases carry no genres, so try the next copies too.
    for (const id of [...new Set((hits ?? []).map((d) => d.album?.id).filter(Boolean))].slice(0, 4)) {
      const album = await dzAlbum(id);
      lb ||= album?.label ?? '';
      g = [...new Set((album?.genres?.data ?? []).map((x) => String(x.name).toLowerCase()))];
      if (g.length) break;
    }
    const source = OVERRIDES[t.ar[0]] ?? (LASTFM ? await lastfmGenres(t) : []);
    if (source.length) { g = source; fromLastfm++; }
    const listeners = LASTFM ? await lastfmListeners(t) : null;
    let p, how;
    if (listeners) { p = fromListeners(listeners); how = `Last.fm ${listeners} listeners`; popLastfm++; }
    else if (hits) { p = Math.max(0, Math.min(100, Math.round(hits[0].rank / 10000))); how = `Deezer rank ${hits[0].rank}`; popDeezer++; }
    else unmatched.push(t);
    scored.push({ t, p, how, g, lb, matched: !!hits || source.length > 0 });
  }
  // Only apply once every lookup has finished, so a half-finished run can't leave mixed sources.
  for (const s of scored) {
    // With Last.fm down, tracks that already have values keep them (see lastfmDown).
    const was = old.get(s.t.id);
    if (lastfmDown && was?.p) { if (s.how?.startsWith('Deezer')) popDeezer--; s.p = undefined; s.how = 'kept, Last.fm unavailable'; }
    if (lastfmDown && was?.g?.length) s.matched = false;
  }
  for (const { t, p, how, g, lb, matched } of scored) {
    console.log(`popularity ${String(old.get(t.id)?.p ?? '-').padStart(3)} -> ${String(p ?? 'kept').padStart(4)}  ${t.n} / ${t.ar[0]}  [${how ?? 'no source'}]  genres: ${g.join(', ') || 'none'}`);
    if (p != null) t.p = p;
    if (matched) t.g = g;
    if (!t.g.length) noGenre.push(t);
    // Spotify no longer returns album labels either, so new tracks take theirs from Deezer.
    if (!t.lb) t.lb = lb;
  }
  if (lastfmDown) notes.push(`${lastfmDown}. Last.fm was skipped: tracks that already had popularity and genres kept them, and the rest came from Deezer.`);
  notes.push(`Popularity: ${popLastfm} from Last.fm listeners, ${popDeezer} from Deezer. Genres: ${LASTFM ? `${fromLastfm} from Last.fm or overrides, the rest from Deezer` : 'from Deezer (no LASTFM_API_KEY set)'}.`);
  if (unmatched.length) notes.push(`No popularity source found (left as it was): ${unmatched.map((t) => `${t.n} by ${t.ar[0]}`).join('; ')}`);
  if (noGenre.length) notes.push(`No genre found for ${noGenre.length} tracks: ${noGenre.map((t) => `${t.n} by ${t.ar[0]}`).join('; ')}`);
} catch (e) {
  console.warn(`::warning::Popularity and genre lookup failed (${e.message}); popularity and genres left unchanged this run.`);
  notes.push(`Popularity and genre lookup failed (${e.message}); both left unchanged this run.`);
}
// ---- lyric word counts (LYRICS=1, for the Christmas page) ----
// w is the track's most used words and their counts ({} for an instrumental), never the lyrics. Tracks are looked up once;
// ones LRCLIB can't match are tried again next run.
if (process.env.LYRICS) {
  const noLyrics = [];
  let found = 0;
  try {
    for (const t of tracks.filter((x) => x.w === undefined)) {
      const text = await findLyrics({ artist: t.ar[0], title: t.n, album: t.al, secs: Math.round(t.ms / 1000) });
      if (text == null) { noLyrics.push(t); continue; }
      t.w = countWords(text); found++;
    }
    notes.push(`Lyrics: ${found} new tracks counted.` + (noLyrics.length ? ` No lyrics found on LRCLIB (tried again next run): ${noLyrics.map((t) => `${t.n} by ${t.ar[0]}`).join('; ')}` : ''));
  } catch (e) {
    console.warn(`::warning::Lyrics lookup failed (${e.message}); the rest is tried again next run.`);
    notes.push(`Lyrics lookup failed (${e.message}); ${found} counted, the rest tried again next run.`);
  }
}

const isrcOf = new Map(tracks.map((t) => [t.id, t.isrc]));
for (const t of tracks) delete t.isrc;

// ---- countries for artists missing from window.FC_COUNTRY ----
// Spotify has no country data, so new lead artists are looked up on MusicBrainz. Anything already in the
// list is never touched, so hand corrections always win. Every lookup is listed in the run summary to check.
const missing = [...new Set(tracks.map((t) => t.ar[0]).filter((a) => a && !(a in countries)))];
const looked = [], stuck = [];
for (const artist of missing.slice(0, +process.env.MB_MAX || 25)) {
  const t = tracks.find((x) => x.ar[0] === artist);
  try {
    const r = await findCountry({ artist, title: t.n, isrc: isrcOf.get(t.id) });
    if (r.country) { countries[artist] = r.country; looked.push(`${artist} \u2192 ${r.country} (via ${r.via})`); }
    else stuck.push(`${artist}: ${r.reason}`);
  } catch (e) { stuck.push(`${artist}: lookup failed (${e.message})`); break; }   // stop on a service error rather than wait on every artist
}
if (looked.length) notes.push(`Countries looked up on MusicBrainz, please check: ${looked.join('; ')}. To correct one, edit window.FC_COUNTRY in data.js.`);
if (stuck.length) notes.push(`Could not work out a country (shown as "Unknown" until added to window.FC_COUNTRY): ${stuck.join('; ')}`);

// ---- report and write ----
const now = new Set(tracks.map((t) => t.id));
const added = tracks.filter((t) => !old.has(t.id)), removed = oldTracks.filter((t) => !now.has(t.id));
const line = (t) => `${t.n} by ${t.ar.join(', ')} (${t.by})`;
const noCountry = [...new Set(tracks.map((t) => t.ar[0]).filter((a) => a && !(a in countries)))];
const blank = added.filter((t) => !t.lb);

const out = [`Playlist has ${tracks.length} tracks: ${added.length} added, ${removed.length} removed.`];
added.forEach((t) => out.push(`- Added: ${line(t)}`));
removed.forEach((t) => out.push(`- Removed: ${line(t)}`));
if (noCountry.length) out.push(`Artists with no country in window.FC_COUNTRY (shown as "Unknown"): ${noCountry.join(', ')}`);
if (blank.length) out.push(`New tracks with no label: ${blank.map((t) => t.n).join(', ')}`);
out.push(...notes);
console.log(out.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, out.join('\n') + '\n');

await writeFile(FILE, `window.FC_TRACKS=${JSON.stringify(tracks)};\n\nwindow.FC_COUNTRY=${JSON.stringify(countries)};\n\nwindow.FC_UPDATED=${JSON.stringify(new Date().toISOString().slice(0, 19) + 'Z')};\n`);

// The link preview's description matches the masthead ("Week 17 | Songs #1 to #102").
const PAGE = new URL('index.html', DIR), page = await readFile(PAGE, 'utf8'), shared = withShareDescription(page, tracks, process.env.SHARE_KICK);
if (shared !== page) await writeFile(PAGE, shared);
