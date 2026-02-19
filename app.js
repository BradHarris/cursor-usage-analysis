// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let rawRows = [];
let heatmapMetric = 'cost';
let chartInstances = { tokens: null, cost: null, modelPrompts: null, modelCost: null };

// ---------------------------------------------------------------------------
// Timezone
// ---------------------------------------------------------------------------
const userTZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
document.getElementById('tz-label').textContent = userTZ;

// ---------------------------------------------------------------------------
// CSV Parsing — handles quoted fields containing commas
// ---------------------------------------------------------------------------
function parseCSV(text) {
  const rows = [];
  const lines = text.split('\n');
  let headers = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    const fields = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < line.length && line[i + 1] === '"') {
            current += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          current += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          fields.push(current);
          current = '';
        } else {
          current += ch;
        }
      }
    }
    fields.push(current);

    if (!headers) {
      headers = fields.map(h => h.trim());
      continue;
    }

    const obj = {};
    headers.forEach((h, idx) => { obj[h] = (fields[idx] || '').trim(); });
    rows.push(obj);
  }

  return rows;
}

// ---------------------------------------------------------------------------
// Date helpers — convert UTC ISO string to local day/hour
// ---------------------------------------------------------------------------
function toLocalDay(isoStr) {
  const d = new Date(isoStr);
  return d.toLocaleDateString('en-CA'); // YYYY-MM-DD
}

function toLocalHour(isoStr) {
  return new Date(isoStr).getHours();
}

function formatDay(dayStr) {
  const [y, m, d] = dayStr.split('-');
  return `${m}/${d}`;
}

// ---------------------------------------------------------------------------
// File handling
// ---------------------------------------------------------------------------
const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');

dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', () => { if (fileInput.files.length) handleFile(fileInput.files[0]); });

function handleFile(file) {
  if (!file.name.endsWith('.csv')) return;
  const reader = new FileReader();
  reader.onload = () => {
    rawRows = parseCSV(reader.result);
    document.getElementById('file-info').textContent = `${file.name} — ${rawRows.length.toLocaleString()} rows`;
    populateUserFilter();
    render();
  };
  reader.readAsText(file);
}

// ---------------------------------------------------------------------------
// User filter
// ---------------------------------------------------------------------------
function populateUserFilter() {
  const sel = document.getElementById('user-filter');
  const users = [...new Set(rawRows.map(r => r.User))].sort();
  sel.innerHTML = '<option value="__all__">All Users</option>';
  users.forEach(u => {
    const opt = document.createElement('option');
    opt.value = u;
    opt.textContent = u;
    sel.appendChild(opt);
  });
}

document.getElementById('user-filter').addEventListener('change', render);

function getFilteredRows() {
  const user = document.getElementById('user-filter').value;
  if (user === '__all__') return rawRows;
  return rawRows.filter(r => r.User === user);
}

// ---------------------------------------------------------------------------
// Render all
// ---------------------------------------------------------------------------
function render() {
  const rows = getFilteredRows();
  document.getElementById('controls').classList.add('visible');
  document.getElementById('dashboard').classList.add('visible');
  document.getElementById('summary').style.display = '';

  renderSummary(rows);
  renderHeatmap(rows);
  renderTokensChart(rows);
  renderCostChart(rows);
  renderModelPromptsChart(rows);
  renderModelCostChart(rows);
}

// ---------------------------------------------------------------------------
// Summary stats
// ---------------------------------------------------------------------------
function renderSummary(rows) {
  const totalPrompts = rows.length;
  const totalTokens = rows.reduce((s, r) => s + (parseFloat(r['Total Tokens']) || 0), 0);
  const totalCost = rows.reduce((s, r) => s + (parseFloat(r.Cost) || 0), 0);
  const days = new Set(rows.map(r => toLocalDay(r.Date)));
  const avgPerDay = days.size ? (totalPrompts / days.size).toFixed(1) : 0;

  document.getElementById('summary').innerHTML = `
    <div class="stat-card"><div class="value">${totalPrompts.toLocaleString()}</div><div class="label">Total Prompts</div></div>
    <div class="stat-card"><div class="value">${(totalTokens / 1e6).toFixed(1)}M</div><div class="label">Total Tokens</div></div>
    <div class="stat-card"><div class="value">$${totalCost.toFixed(2)}</div><div class="label">Total Cost</div></div>
    <div class="stat-card"><div class="value">${days.size}</div><div class="label">Active Days</div></div>
    <div class="stat-card"><div class="value">${avgPerDay}</div><div class="label">Avg Prompts / Day</div></div>
  `;
}

// ---------------------------------------------------------------------------
// Heatmap metric toggle
// ---------------------------------------------------------------------------
const heatmapToggle = document.getElementById('heatmap-toggle');
heatmapToggle.addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn || !btn.dataset.metric) return;
  heatmapMetric = btn.dataset.metric;
  heatmapToggle.querySelectorAll('button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderHeatmap(getFilteredRows());
});

// ---------------------------------------------------------------------------
// Heatmap (D3)
// ---------------------------------------------------------------------------
const HEATMAP_CONFIG = {
  prompts: {
    aggregate: (bucket, r) => (bucket || 0) + 1,
    format: v => `${v} prompt${v !== 1 ? 's' : ''}`,
    colorInterpolator: d3.interpolateBlues,
  },
  tokens: {
    aggregate: (bucket, r) => (bucket || 0) + (parseFloat(r['Total Tokens']) || 0),
    format: v => `${(v / 1e6).toFixed(2)}M tokens`,
    colorInterpolator: d3.interpolatePurples,
  },
  cost: {
    aggregate: (bucket, r) => (bucket || 0) + (parseFloat(r.Cost) || 0),
    format: v => `$${v.toFixed(2)}`,
    colorInterpolator: d3.interpolateGreens,
  },
};

function renderHeatmap(rows) {
  const container = document.getElementById('heatmap-container');
  container.innerHTML = '';

  const config = HEATMAP_CONFIG[heatmapMetric];
  const buckets = {};
  rows.forEach(r => {
    const day = toLocalDay(r.Date);
    const hour = toLocalHour(r.Date);
    const key = `${day}|${hour}`;
    buckets[key] = config.aggregate(buckets[key], r);
  });

  const activeDays = [...new Set(rows.map(r => toLocalDay(r.Date)))].sort();
  const minDay = activeDays[0];
  const maxDay = activeDays[activeDays.length - 1];
  const days = [];
  for (let d = new Date(minDay + 'T00:00:00'); d <= new Date(maxDay + 'T00:00:00'); d.setDate(d.getDate() + 1)) {
    days.push(d.toLocaleDateString('en-CA'));
  }
  const hours = Array.from({ length: 24 }, (_, i) => i);

  const cellSize = 20;
  const labelW = 48;
  const labelH = 60;
  const width = labelW + days.length * cellSize;
  const height = labelH + 24 * cellSize;

  const maxVal = Math.max(1, ...Object.values(buckets));
  const colorScale = d3.scaleSequential(config.colorInterpolator).domain([0, maxVal]);

  const svg = d3.select(container)
    .append('svg')
    .attr('width', width)
    .attr('height', height);

  const tooltip = document.getElementById('heatmap-tooltip');

  days.forEach((day, di) => {
    hours.forEach(hour => {
      const val = buckets[`${day}|${hour}`] || 0;
      svg.append('rect')
        .attr('x', labelW + di * cellSize)
        .attr('y', labelH + hour * cellSize)
        .attr('width', cellSize - 2)
        .attr('height', cellSize - 2)
        .attr('rx', 3)
        .attr('fill', val === 0 ? '#21262d' : colorScale(val))
        .on('mouseenter', () => {
          const hourLabel = `${hour.toString().padStart(2, '0')}:00\u2013${hour.toString().padStart(2, '0')}:59`;
          tooltip.innerHTML = `<strong>${day}</strong><br>${hourLabel}<br>${config.format(val)}`;
          tooltip.classList.add('visible');
        })
        .on('mousemove', (e) => {
          tooltip.style.left = (e.clientX + 12) + 'px';
          tooltip.style.top = (e.clientY - 10) + 'px';
        })
        .on('mouseleave', () => tooltip.classList.remove('visible'));
    });
  });

  hours.forEach(hour => {
    svg.append('text')
      .attr('x', labelW - 6)
      .attr('y', labelH + hour * cellSize + cellSize / 2 + 4)
      .attr('text-anchor', 'end')
      .attr('fill', '#8b949e')
      .attr('font-size', '11px')
      .text(`${hour.toString().padStart(2, '0')}:00`);
  });

  days.forEach((day, di) => {
    svg.append('text')
      .attr('x', labelW + di * cellSize + cellSize / 2)
      .attr('y', labelH - 8)
      .attr('text-anchor', 'middle')
      .attr('fill', '#8b949e')
      .attr('font-size', '10px')
      .attr('transform', `rotate(-45, ${labelW + di * cellSize + cellSize / 2}, ${labelH - 8})`)
      .text(formatDay(day));
  });
}

// ---------------------------------------------------------------------------
// Chart.js defaults
// ---------------------------------------------------------------------------
Chart.defaults.color = '#8b949e';
Chart.defaults.borderColor = '#30363d';
Chart.defaults.font.family = '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';

function destroyChart(key) {
  if (chartInstances[key]) { chartInstances[key].destroy(); chartInstances[key] = null; }
}

// ---------------------------------------------------------------------------
// Tokens per Day bar chart
// ---------------------------------------------------------------------------
function renderTokensChart(rows) {
  destroyChart('tokens');
  const byDay = {};
  rows.forEach(r => {
    const day = toLocalDay(r.Date);
    byDay[day] = (byDay[day] || 0) + (parseFloat(r['Total Tokens']) || 0);
  });
  const days = Object.keys(byDay).sort();

  chartInstances.tokens = new Chart(document.getElementById('tokens-chart'), {
    type: 'bar',
    data: {
      labels: days.map(formatDay),
      datasets: [{
        label: 'Total Tokens',
        data: days.map(d => byDay[d]),
        backgroundColor: '#1f6feb',
        borderRadius: 4,
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: ctx => `${(ctx.raw / 1e6).toFixed(2)}M tokens`
          }
        }
      },
      scales: {
        y: {
          ticks: { callback: v => (v / 1e6).toFixed(0) + 'M' },
          grid: { color: '#21262d' }
        },
        x: { grid: { display: false } }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Cost per Day bar chart
// ---------------------------------------------------------------------------
function renderCostChart(rows) {
  destroyChart('cost');
  const byDay = {};
  rows.forEach(r => {
    const day = toLocalDay(r.Date);
    byDay[day] = (byDay[day] || 0) + (parseFloat(r.Cost) || 0);
  });
  const days = Object.keys(byDay).sort();

  chartInstances.cost = new Chart(document.getElementById('cost-chart'), {
    type: 'bar',
    data: {
      labels: days.map(formatDay),
      datasets: [{
        label: 'Cost ($)',
        data: days.map(d => byDay[d]),
        backgroundColor: '#238636',
        borderRadius: 4,
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: ctx => `$${ctx.raw.toFixed(2)}`
          }
        }
      },
      scales: {
        y: {
          ticks: { callback: v => '$' + v.toFixed(0) },
          grid: { color: '#21262d' }
        },
        x: { grid: { display: false } }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Pie: Prompts by Model
// ---------------------------------------------------------------------------
const PIE_COLORS = [
  '#58a6ff', '#f78166', '#7ee787', '#d2a8ff', '#ffa657',
  '#79c0ff', '#ff7b72', '#56d364', '#bc8cff', '#e3b341',
  '#a5d6ff', '#ffa198', '#aff5b4', '#d8b4fe', '#f9e2af',
];

function renderModelPromptsChart(rows) {
  destroyChart('modelPrompts');
  const byModel = {};
  rows.forEach(r => {
    const m = r.Model || 'unknown';
    byModel[m] = (byModel[m] || 0) + 1;
  });
  const sorted = Object.entries(byModel).sort((a, b) => b[1] - a[1]);

  chartInstances.modelPrompts = new Chart(document.getElementById('model-prompts-chart'), {
    type: 'pie',
    data: {
      labels: sorted.map(e => e[0]),
      datasets: [{
        data: sorted.map(e => e[1]),
        backgroundColor: PIE_COLORS.slice(0, sorted.length),
        borderColor: '#161b22',
        borderWidth: 2,
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'bottom', labels: { padding: 16, usePointStyle: true, pointStyle: 'circle' } },
        tooltip: {
          callbacks: {
            label: ctx => ` ${ctx.label}: ${ctx.raw.toLocaleString()} (${((ctx.raw / rows.length) * 100).toFixed(1)}%)`
          }
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Pie: Cost by Model
// ---------------------------------------------------------------------------
function renderModelCostChart(rows) {
  destroyChart('modelCost');
  const byModel = {};
  rows.forEach(r => {
    const m = r.Model || 'unknown';
    byModel[m] = (byModel[m] || 0) + (parseFloat(r.Cost) || 0);
  });
  const sorted = Object.entries(byModel).sort((a, b) => b[1] - a[1]);
  const totalCost = sorted.reduce((s, e) => s + e[1], 0);

  chartInstances.modelCost = new Chart(document.getElementById('model-cost-chart'), {
    type: 'pie',
    data: {
      labels: sorted.map(e => e[0]),
      datasets: [{
        data: sorted.map(e => e[1]),
        backgroundColor: PIE_COLORS.slice(0, sorted.length),
        borderColor: '#161b22',
        borderWidth: 2,
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'bottom', labels: { padding: 16, usePointStyle: true, pointStyle: 'circle' } },
        tooltip: {
          callbacks: {
            label: ctx => ` ${ctx.label}: $${ctx.raw.toFixed(2)} (${((ctx.raw / totalCost) * 100).toFixed(1)}%)`
          }
        }
      }
    }
  });
}
