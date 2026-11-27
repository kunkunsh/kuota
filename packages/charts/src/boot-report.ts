// Activates the shared report charts when an exported HTML file allows scripts.
import { chartFor, initialChartState, isCardId, tableFor, unplotted } from "./dashboard.js";
import { driftBases } from "./options/timeline.js";
import { mountChart } from "./runtime.js";
import { isChartBasis, isComparisonScale, type ChartInputs } from "./view-model.js";

const json = document.getElementById("kuota-report")?.textContent;
if (json) boot(JSON.parse(json) as ChartInputs);

function boot(inputs: ChartInputs) {
  const state = initialChartState(inputs);
  const updates = new Map<string, () => void>();
  for (const host of document.querySelectorAll<HTMLElement>("[data-qr-chart]")) {
    const id = host.dataset.qrChart ?? "";
    if (!isCardId(id)) continue;
    const empty = host.parentElement?.querySelector<HTMLElement>("[data-chart-empty]");
    const tableBody = host.parentElement?.querySelector("tbody[data-chart-table]");
    let mounted: ReturnType<typeof mountChart> | undefined;
    const draw = () => {
      const option = chartFor(id, inputs, state);
      if (option && mounted === undefined) {
        host.hidden = false;
        host.replaceChildren();
        mounted = mountChart(host);
        if (id === "daily")
          mounted.chart.on("click", "series.bar", (event) => chooseDay(event.name));
      }
      host.hidden = !option;
      if (empty) {
        empty.hidden = Boolean(option);
        empty.textContent = unplotted[id];
      }
      mounted?.update(option ?? undefined);
      if (option) mounted?.chart.resize();
      if (tableBody) {
        const value = tableFor(id, inputs, state);
        tableBody
          .closest("table")
          ?.querySelectorAll("th")
          .forEach((cell, i) => (cell.textContent = value.headings[i] ?? ""));
        const rows = document.createDocumentFragment();
        for (const row of value.rows) {
          const tr = document.createElement("tr");
          for (const value of row) {
            const td = document.createElement("td");
            td.textContent = String(value);
            tr.append(td);
          }
          rows.append(tr);
        }
        if (!value.rows.length) {
          const tr = document.createElement("tr");
          const td = document.createElement("td");
          td.colSpan = value.headings.length;
          td.textContent = "No records in this range.";
          tr.append(td);
          rows.append(tr);
        }
        tableBody.replaceChildren(rows);
      }
    };
    updates.set(id, draw);
    draw();
  }

  const daySelect = document.querySelector<HTMLSelectElement>("[data-day-select]");
  function chooseDay(date: string) {
    if (!inputs.report.daily.some((row) => row.date === date)) return;
    state.date = date;
    if (daySelect) daySelect.value = date;
    for (const day of document.querySelectorAll<HTMLElement>(".day-detail")) {
      day.classList.toggle("day-default", day.id === `day-${date}`);
    }
    history.replaceState(null, "", `#day-${date}`);
    updates.get("daily")?.();
  }
  daySelect?.addEventListener("change", () => chooseDay(daySelect.value));
  const requestedDay = location.hash.replace(/^#day-/, "");
  if (requestedDay !== location.hash) chooseDay(requestedDay);
  addEventListener("hashchange", () => {
    if (location.hash.startsWith("#day-")) chooseDay(location.hash.slice(5));
  });

  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-chart-basis]")) {
    button.hidden = false;
    button.addEventListener("click", () => {
      const basis = button.dataset.chartBasis ?? "";
      if (!isChartBasis(basis)) return;
      state.basis = basis;
      document
        .querySelectorAll("[data-chart-basis]")
        .forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      updates.get("sunburst")?.();
      updates.get("daily")?.();
    });
  }

  const radarScale = document.querySelector<HTMLSelectElement>("[data-radar-scale]");
  function chooseScale(scale: string) {
    if (!isComparisonScale(scale)) return;
    state.scale = scale;
    if (radarScale) radarScale.value = scale;
    document
      .querySelectorAll<HTMLButtonElement>("[data-chart-scale]")
      .forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.chartScale === scale)));
    updates.get("radar")?.();
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-chart-scale]")) {
    button.hidden = false;
    button.addEventListener("click", () => {
      chooseScale(button.dataset.chartScale ?? "");
    });
  }
  radarScale?.addEventListener("change", () => chooseScale(radarScale.value));

  for (const control of document.querySelectorAll<HTMLElement>("[data-qr-interactive]"))
    control.hidden = false;
  const driftBasis = document.querySelector<HTMLSelectElement>("[data-drift-basis]");
  driftBasis?.addEventListener("change", () => {
    const value = driftBasis.value;
    if (value in driftBases) state.driftBasis = value as keyof typeof driftBases;
    updates.get("drift")?.();
  });
  const driftFilter = document.querySelector<HTMLSelectElement>("[data-drift-filter]");
  const filter = (value: string) => {
    state.driftFilter = value;
    if (driftFilter) driftFilter.value = value;
    updates.get("drift")?.();
  };
  driftFilter?.addEventListener("change", () => filter(driftFilter.value));
  for (const link of document.querySelectorAll<HTMLElement>("[data-drift-pool]")) {
    link.addEventListener("click", () => filter(link.dataset.driftPool ?? ""));
  }
  document
    .querySelector("[data-tree-reset]")
    ?.addEventListener("click", () => updates.get("storage")?.());
  document
    .querySelector<HTMLButtonElement>("[data-chart-decals]")
    ?.addEventListener("click", (event) => {
      state.decals = !state.decals;
      if (event.currentTarget instanceof HTMLButtonElement)
        event.currentTarget.setAttribute("aria-pressed", String(state.decals));
      for (const draw of updates.values()) draw();
    });
}
