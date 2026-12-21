// Word counts from song lyrics, for the "most used words" table. Lyrics come from LRCLIB (lrclib.net, free, no key).
// Only the counts are kept, never the lyrics themselves, so no lyric text ends up in data.js or the repository.

// Everyday words that would top every list, plus the sung fillers ("ooh", "la la") that aren't really words.
const STOP = new Set(`a about above after again against ain all am an and any are aren as at be because been before being below between both but by
can cannot could couldn did didn do does doesn doing don down during each few for from further get gets got gonna gotta had hadn has hasn have haven
having he her here hers herself him himself his how i if in into is isn it its itself just let ll me more most mustn my myself no nor not now of off on
once only or other our ours ourselves out over own re s same shan she should shouldn so some such t than that the their theirs them themselves then
there these they this those through to too under until up us ve very was wasn we were weren what when where which while who whom why will with won
would wouldn y ya yeah yes you your yours yourself yourselves im ive id youre youve youll youd ill hed shed wed theyll hes shes its were theyre theyve thats theres whats
dont cant wont didnt doesnt isnt arent wasnt werent couldnt wouldnt shouldnt aint lets oh ooh ohh ah ahh aah la na da hey whoa woah mm mmm hmm uh
huh ha hah ho yo eh like know cause cos wanna one two say said see come go make take way well still ever every never also`.split(/\s+/).filter(Boolean));

// Lyric text to { word: count }, top `limit` words only. Section tags ("[Chorus]") and timestamps ("[00:12.34]") are dropped,
// apostrophes are folded in ("don't" counts as "dont", then as a stop word), and a word needs three letters to count.
export const countWords = (text, limit = 15) => {
  const counts = new Map();
  const clean = String(text ?? '').toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/[\u2018\u2019']/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const w of clean.split(/[^a-z]+/)) {
    if (w.length < 3 || STOP.has(w)) continue;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit));
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'playlist-stats/1.0';

const lrclib = async (path) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(200);
    const res = await fetch('https://lrclib.net/api' + path, { headers: { 'User-Agent': UA } });
    if (res.status === 404) return null;
    if (res.ok) return res.json();
    await sleep(1500 * (attempt + 1));
  }
  throw new Error('LRCLIB is not responding');
};

// The track's lyrics as plain text, '' for an instrumental, or null when LRCLIB has no match.
// Tries the exact signature first (artist, title, album, length), then a search on artist and title within 10 seconds of the length.
export const findLyrics = async ({ artist, title, album, secs }) => {
  const exact = await lrclib('/get?' + new URLSearchParams({ artist_name: artist, track_name: title, album_name: album ?? '', duration: String(secs) }));
  if (exact) return exact.instrumental ? '' : exact.plainLyrics ?? null;
  const plain = String(title).replace(/\s+[-\u2013]\s+.*$/, '').replace(/\s*[([].*$/, '').trim() || title;
  const hits = (await lrclib('/search?' + new URLSearchParams({ artist_name: artist, track_name: plain }))) ?? [];
  const near = hits.filter((h) => Math.abs((h.duration ?? 0) - secs) <= 10).sort((a, b) => Math.abs(a.duration - secs) - Math.abs(b.duration - secs));
  const hit = near.find((h) => h.plainLyrics) ?? near.find((h) => h.instrumental);
  return hit ? (hit.instrumental ? '' : hit.plainLyrics) : null;
};
