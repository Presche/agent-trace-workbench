// Embedded verbatim in the offline report. All input paths are read as DOM text.
export function installSetFilters() {
  const controls = document.getElementById('review-filters');
  const search = document.getElementById('path-filter');
  const status = document.getElementById('status-filter');
  const clear = document.getElementById('clear-filters');
  const count = document.getElementById('filter-count');
  const empty = document.getElementById('filter-empty');
  const review = document.getElementById('review-section');
  const stable = document.querySelector('details.stable');
  const stableSummary = stable?.querySelector('summary');
  const originalSummary = stableSummary?.textContent;
  const rows = Array.from(document.querySelectorAll('details.entry, details.stable li'), element => ({
    element,
    path: element.querySelector('bdi').textContent.toLowerCase(),
    status: element.querySelector('.badge')?.dataset.status ?? 'unchanged',
  }));
  if (!rows.length) return;

  const unchangedTotal = rows.filter(row => row.status === 'unchanged').length;
  let wasFiltering = false;
  let previousOpen = false;
  function update() {
    const query = search.value.toLowerCase();
    const selected = status.value;
    const filtering = query !== '' || selected !== 'all';
    let visible = 0;
    let unchanged = 0;
    for (const row of rows) {
      const matches = (selected === 'all' || row.status === selected) && row.path.includes(query);
      const hidden = !matches;
      if (row.element.hidden !== hidden) row.element.hidden = hidden;
      if (matches) {
        visible++;
        if (row.status === 'unchanged') unchanged++;
      }
    }
    if (stable) {
      if (filtering && !wasFiltering) previousOpen = stable.open;
      stable.hidden = unchanged === 0;
      if (filtering) stable.open = unchanged > 0;
      else if (wasFiltering) stable.open = previousOpen;
      stableSummary.textContent = filtering
        ? 'Unchanged screenshots (' + unchanged + ' of ' + unchangedTotal + ')' : originalSummary;
    }
    review.hidden = filtering && visible === unchanged;
    empty.hidden = visible > 0;
    clear.disabled = !filtering;
    count.textContent = 'Showing ' + visible + ' of ' + rows.length + ' screenshots.';
    wasFiltering = filtering;
  }
  search.addEventListener('input', update);
  status.addEventListener('change', update);
  clear.addEventListener('click', () => {
    search.value = '';
    status.value = 'all';
    update();
    search.focus();
  });
  update();
  controls.hidden = false;
}
