// MegaVideo: a Kino plugin whose catalog lives in this repository's "catalog" release (index.json, the base parts and the
// chunks of changes; the format is in README.md). Skeleton (owner, 2026-11-30): nothing is read or played yet.
// Docs: https://kinotvapp.github.io/kino-plugins/

export async function search() {
  await null;
  return [];
}

export async function home() {
  await null;
  return [];
}

export async function browse() {
  await null;
  return { items: [] };
}

export async function resolve() {
  await null;
  throw kino.error("not_found", "MegaVideo todavía no reproduce", { userMessage: "MegaVideo todavía está en preparación." });
}
