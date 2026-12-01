// @ts-check
/// <reference path="../kino.d.ts" />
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

export async function section() {
  await null;
  return [];
}

export async function episodes() {
  await null;
  return [];
}

export async function screen() {
  await null;
  return { type: "column", children: [] };
}

export async function screenEvent() {
  await null;
  return {};
}

export async function setupStatus() {
  await null;
  return { state: "ready" };
}

export async function setupRun() {
  await null;
  return { state: "ready" };
}

export async function settingsStatus() {
  await null;
  return "";
}

export async function resolve() {
  await null;
  throw kino.error("not_found", "MegaVideo todavía no reproduce", { userMessage: "MegaVideo todavía está en preparación." });
}
