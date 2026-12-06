export const PAGE_SIZE = 4;

/** Focus follows an explicit page change; other focus changes reveal their page. */
export function pageOf(leaves: string[], focused: string | null, pageIndex: number) {
  const pages = Math.max(1, Math.ceil(leaves.length / PAGE_SIZE));
  let page = Math.max(0, Math.min(pageIndex, pages - 1));
  const focusedIndex = focused === null ? -1 : leaves.indexOf(focused);
  if (focusedIndex >= 0) page = Math.floor(focusedIndex / PAGE_SIZE);
  return { page, pages, visible: leaves.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) };
}
