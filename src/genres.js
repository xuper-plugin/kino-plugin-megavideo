// The genre table (plan part G): a title's `g` is a JSON array of integer codes (at most 5, the category first); the names
// live here, in Spanish and English. The table is fixed upstream: a code is never renumbered, new ones are added at the end.
// Codes 1-5 are the categories of origin; 10 and up are TMDB's genres. Pure: no `kino`.

export const GENRES = {
  1: ["Anime", "Anime"], 2: ["Doramas", "K-dramas"], 3: ["Documentales", "Documentaries"], 4: ["Animados", "Cartoons"], 5: ["Donghua", "Donghua"],
  10: ["Acción", "Action"], 11: ["Aventura", "Adventure"], 12: ["Animación", "Animation"], 13: ["Comedia", "Comedy"], 14: ["Crimen", "Crime"],
  15: ["Drama", "Drama"], 16: ["Familia", "Family"], 17: ["Fantasía", "Fantasy"], 18: ["Historia", "History"], 19: ["Terror", "Horror"],
  20: ["Música", "Music"], 21: ["Misterio", "Mystery"], 22: ["Romance", "Romance"], 23: ["Ciencia ficción", "Science fiction"],
  24: ["Suspenso", "Thriller"], 25: ["Bélica", "War"], 26: ["Western", "Western"], 27: ["Infantil", "Kids"], 28: ["Telenovela", "Soap"],
  29: ["Reality", "Reality"], 30: ["Noticias", "News"], 31: ["Entrevistas", "Talk"], 32: ["Política", "Politics"],
};

/** The categories (codes 1-5): Anime, Doramas, Documentales, Animados, Donghua. */
export const CATS = [1, 2, 3, 4, 5];
export const MAX_G = 5;

export const isCat = (code) => code >= 1 && code <= 5;
export const isCode = (code) => Number.isInteger(code) && Object.prototype.hasOwnProperty.call(GENRES, code);

/** The valid codes of a `g` (an array; a text from older data is ignored), without repeats, at most MAX_G, in order. */
export function codesOf(g) {
  if (!Array.isArray(g)) return [];
  const out = [];
  for (const c of g) if (isCode(c) && !out.includes(c)) out.push(c);
  return out.slice(0, MAX_G);
}

export const nameOf = (code, es = true) => (isCode(Number(code)) ? GENRES[Number(code)][es ? 0 : 1] : String(code));

const ALIAS = { Dorama: 2, Doramas: 2, Documental: 3, Animado: 4 }; // the names the first refs used
/** A code from a name (Spanish or English, as the table or the first refs wrote it), or 0. */
export function codeOfName(name) {
  const n = String(name);
  if (Object.prototype.hasOwnProperty.call(ALIAS, n)) return ALIAS[n];
  for (const [c, [es, en]] of Object.entries(GENRES)) if (es === n || en === n) return Number(c);
  return 0;
}
