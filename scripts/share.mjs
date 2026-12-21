// Keeps the link-preview description (og:description in index.html) matching the site's masthead,
// e.g. "Week 17 | Songs #1 to #102". The week is counted the same way as on the site: from the first song added
// to the latest one, so it moves on when a song is added. Without a week it falls back to "A shared playlist".

export const weekOf = (tracks) => {
  const at = (tracks ?? []).map((t) => Date.parse(t.at)).filter(Number.isFinite);
  if (!at.length) return null;
  return Math.floor((Math.max(...at) - Math.min(...at)) / 864e5 / 7) + 1;
};

export const shareDescription = (week, songs) => (week && songs ? `Week ${week} | Songs #1 to #${songs}` : 'A shared playlist');

// Returns index.html with the og:description replaced; unchanged if the tag isn't there.
// A kick (such as "Christmas") takes the week's place, for pages where the week count means nothing.
export const withShareDescription = (html, tracks, kick) =>
  html.replace(/(<meta property="og:description" content=")[^"]*(">)/, `$1${kick && tracks?.length ? `${kick} | Songs #1 to #${tracks.length}` : shareDescription(weekOf(tracks), (tracks ?? []).length)}$2`);
