// FS-39: how a register's address becomes a saved view. The page number is never saved: a view opens at its first page.
export function registerPageKey(pathname: string): string {
  const key = pathname.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 60);
  return key.length > 1 ? key : "register";
}

export function savedViewQuery(params: { entries(): IterableIterator<[string, string]> }): string {
  const kept = new URLSearchParams();
  for (const [name, value] of params.entries()) if (name !== "page" && value) kept.append(name, value);
  // The database accepts only characters that are safe in an address.
  return kept.toString().replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`).slice(0, 1500);
}
