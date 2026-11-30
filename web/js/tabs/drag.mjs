// Tabs drag within and between the bars (the people.js live-reorder
// pattern): the dragged tab moves in the DOM as it goes, and on dragend the
// DOM is read back as the truth (onDrop). Nothing lands before Home.
export function createTabDrag(onDrop) {
  let dragKey = null;
  const wireTab = (tab, key) => {
    tab.draggable = true;
    tab.dataset.key = key;
    tab.addEventListener('dragstart', (e) => {
      dragKey = key;
      tab.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', key); } catch (err) { /* some browsers refuse */ }
    });
    tab.addEventListener('dragend', () => {
      tab.classList.remove('dragging');
      const key0 = dragKey;
      dragKey = null;
      if (key0) onDrop(key0);
    });
  };
  const wireBar = (bar) => {
    bar.addEventListener('dragover', (e) => {
      if (!dragKey) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const dragged = bar.closest('#ms-tabs').querySelector('.ms-tab.dragging');
      if (!dragged) return;
      const target = e.target.closest('.ms-tab');
      if (!target || target === dragged) {
        if (!target && dragged.parentElement !== bar) bar.appendChild(dragged);
        return;
      }
      if (target.classList.contains('ms-tab-home')) {
        if (target.nextSibling !== dragged) target.after(dragged);
        return;
      }
      const r = target.getBoundingClientRect();
      const before = e.clientX < r.left + r.width / 2;
      if (before && target.previousSibling !== dragged) bar.insertBefore(dragged, target);
      else if (!before && target.nextSibling !== dragged) bar.insertBefore(dragged, target.nextSibling);
    });
    bar.addEventListener('drop', (e) => { if (dragKey) e.preventDefault(); });
  };
  return { wireTab, wireBar };
}
