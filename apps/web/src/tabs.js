export function bindTabs(list, { onSelect, canSelect = () => true, horizontalAt } = {}) {
  const tabs = [...list.querySelectorAll(':scope > [role="tab"]')];
  const panel = (tab) => document.getElementById(tab.getAttribute('aria-controls'));
  if (horizontalAt) {
    const narrow = window.matchMedia(horizontalAt);
    const updateOrientation = () => list.setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
    narrow.addEventListener('change', updateOrientation);
    updateOrientation();
  }

  function select(tab, focus = false) {
    if (!tab || tab.hidden || !canSelect()) return;
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      panel(item).hidden = !active;
    }
    if (focus) tab.focus();
    // Reveal the selected tab within its strip when opened without moving focus.
    if (list.scrollWidth > list.clientWidth) {
      const strip = list.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      if (item.left < strip.left) list.scrollLeft += item.left - strip.left;
      else if (item.right > strip.right) list.scrollLeft += item.right - strip.right;
    }
    onSelect?.(tab);
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (event) => {
      if (tab.hidden) return;
      const visible = tabs.filter((item) => !item.hidden);
      const index = visible.indexOf(tab);
      const vertical = list.getAttribute('aria-orientation') === 'vertical';
      const arrows = vertical ? { ArrowUp: index - 1, ArrowDown: index + 1 } : { ArrowLeft: index - 1, ArrowRight: index + 1 };
      const target = { ...arrows, Home: 0, End: visible.length - 1 }[event.key];
      if (!Number.isInteger(target)) return;
      event.preventDefault();
      select(visible[(target + visible.length) % visible.length], true);
    });
  }
  return select;
}
