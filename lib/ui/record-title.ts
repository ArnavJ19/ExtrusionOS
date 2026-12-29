/** "Orders" → "Order": a page about one record should not carry the plural list title. */
export function singularTitle(title: string) {
  if (/\bdies$/i.test(title)) return title.slice(0, -1);
  if (/ies$/i.test(title)) return `${title.slice(0, -3)}y`;
  if (/(ch|sh|x|ss)es$/i.test(title)) return title.slice(0, -2);
  return /[^s]s$/i.test(title) ? title.slice(0, -1) : title;
}
