import $ from 'jquery';

export function getById(root, id) {
  const element = $(root).find(`#${$.escapeSelector(id)}`).get(0);
  if (!element) throw new Error(`Missing dashboard element: ${id}`);
  return element;
}
