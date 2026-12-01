import { normalizeHashtags } from "@keagent/shared-types";

const key = (owner: string) => "keagent.hashtags.v1." + owner;
export function recentHashtags(owner: string): string[] {
  try {
    const tags = JSON.parse(localStorage.getItem(key(owner)) ?? "[]");
    return Array.isArray(tags)
      ? tags.filter((t): t is string => typeof t === "string").slice(0, 50)
      : [];
  } catch {
    return [];
  }
}
function store(owner: string, tags: string[]) {
  try {
    localStorage.setItem(key(owner), JSON.stringify(tags));
    window.dispatchEvent(new Event("keagent:hashtags"));
  } catch {}
}
export function rememberHashtags(owner: string, tags: string[]) {
  const clean = [...new Set(tags.flatMap((t) => normalizeHashtags([t])))];
  if (clean.length)
    store(
      owner,
      [...new Set([...clean, ...recentHashtags(owner)])].slice(0, 50),
    );
}
export function forgetHashtag(owner: string, tag: string) {
  store(
    owner,
    recentHashtags(owner).filter((t) => t !== tag),
  );
}
