// Horizontal grouped bar chart in plain SVG.
// Rows are channels; each row holds one thin bar per visible series (model).
// Hovering a row shows every series' value for that channel.

const NS = "http://www.w3.org/2000/svg";

function el(name, attrs = {}, parent) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}

// Round axis: a clean step (1, 2, 2.5 or 5 × 10^n) and a max that is a multiple of it.
function niceScale(v, targetTicks = 4) {
  if (v <= 0) return { max: 1, step: 0.25 };
  const raw = v / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  return { max: Math.ceil(v / step - 1e-9) * step, step };
}

// Bar with a 4px rounded data end and a square baseline end.
function barPath(x, y, w, h) {
  const r = Math.min(4, h / 2, w);
  if (w <= 0) return "";
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
}

export function groupedBarChart(container, config) {
  const draw = () => render(container, config);
  draw();
  if (container._ro) container._ro.disconnect();
  let lastWidth = container.clientWidth;
  container._ro = new ResizeObserver(() => {
    if (Math.abs(container.clientWidth - lastWidth) > 4) {
      lastWidth = container.clientWidth;
      draw();
    }
  });
  container._ro.observe(container);
}

function render(container, { rows, series, format = (v, axis) => `${(v * 100).toFixed(axis ? (Number.isInteger(Math.round(v * 1000) / 10) ? 0 : 1) : 1)}%`, labelSeries = null, labelAll = false }) {
  container.innerHTML = "";
  container.classList.add("chart");
  const width = Math.max(300, container.clientWidth || 600);
  const narrow = width < 560;
  const labelW = narrow ? 118 : 178;
  const rightPad = 52;
  const plotW = width - labelW - rightPad;
  const visible = series.filter((s) => s.visible !== false);
  const barH = visible.length > 1 ? 7 : 14;
  const gap = 2;
  const rowPad = visible.length > 1 ? 12 : 10;
  const groupH = Math.max(1, visible.length) * (barH + gap) - gap;
  const rowH = groupH + rowPad * 2;
  const top = 26;
  const height = top + rows.length * rowH + 4;

  let max = 0;
  for (const s of visible) for (const r of rows) max = Math.max(max, s.values[r.id] ?? 0);
  const scale = niceScale(max);
  max = scale.max;
  const x = (v) => labelW + (v / max) * plotW;
  const ticks = [];
  for (let t = 0; t <= max + 1e-9; t += scale.step) ticks.push(t);

  const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": config_label(rows, visible) }, container);

  for (const t of ticks) {
    el("line", { x1: x(t), x2: x(t), y1: top - 6, y2: height, class: t === 0 ? "baseline" : "gridline" }, svg);
    const label = el("text", { x: x(t), y: 12, "text-anchor": "middle", class: "axis-label" }, svg);
    label.textContent = format(t, true);
  }

  const tooltip = document.createElement("div");
  tooltip.className = "tooltip";
  container.appendChild(tooltip);

  rows.forEach((row, i) => {
    const y0 = top + i * rowH;
    const g = el("g", { "data-row": row.id }, svg);
    const name = el("text", { x: labelW - 12, y: y0 + rowH / 2 + 4, "text-anchor": "end", class: "row-label" }, g);
    name.textContent = narrow && row.short ? row.short : row.label;

    visible.forEach((s, k) => {
      const v = s.values[row.id] ?? 0;
      const by = y0 + rowPad + k * (barH + gap);
      const w = Math.max(v > 0 ? 1.5 : 0, x(v) - labelW);
      if (w > 0) el("path", { d: barPath(labelW, by, w, barH), fill: s.color, class: "bar" }, g);
      if (labelAll || (labelSeries && s.id === labelSeries)) {
        const t = el("text", { x: labelW + w + 6, y: by + barH / 2 + 4, class: "value-label" }, g);
        t.textContent = format(v);
      }
    });

    const hit = el("rect", { x: 0, y: y0, width, height: rowH, class: "hit" }, g);
    const show = (evt) => {
      container.classList.add("dim");
      g.querySelectorAll(".bar").forEach((b) => b.classList.add("active"));
      tooltip.innerHTML =
        `<div class="t-title">${row.label}</div>` +
        visible
          .map((s) => `<div class="t-row"><span class="dot" style="background:${s.color}"></span>${s.label}<b>${format(s.values[row.id] ?? 0)}</b></div>`)
          .join("");
      const rect = container.getBoundingClientRect();
      const px = (evt.clientX ?? rect.left + labelW) - rect.left;
      const py = y0 * (rect.width / width);
      const left = Math.min(Math.max(8, px + 14), rect.width - tooltip.offsetWidth - 8);
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${Math.max(0, py + rowH * (rect.width / width))}px`;
      tooltip.classList.add("show");
    };
    const hide = () => {
      container.classList.remove("dim");
      g.querySelectorAll(".bar").forEach((b) => b.classList.remove("active"));
      tooltip.classList.remove("show");
    };
    hit.addEventListener("mousemove", show);
    hit.addEventListener("mouseleave", hide);
    hit.addEventListener("touchstart", (e) => show(e.touches[0]), { passive: true });
  });
}

function config_label(rows, series) {
  return `Bar chart: ${series.map((s) => s.label).join(", ")} across ${rows.length} channels`;
}
