// Renders the native local report using the same option builders as the Drive export.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  bases,
  cardIds,
  cards,
  chartBases,
  chartFor,
  driftBases,
  driftLevels,
  driftPoolName,
  initialChartState,
  mixDecomposition,
  mountChart,
  reportStyle,
  tableFor,
  unplotted,
  usageTiles,
  comparisonScales,
  comparisonScaleList,
  type ComparisonScale,
  type ChartInputs,
  type ChartOption,
  type ChartState,
  type CardId,
} from "@kuota/charts";
import {
  decodeSessionStorageReport,
  type CapacityCheckpoint,
  type CapacityDriftReport,
  type DurabilityReportWithInsights,
} from "@kuota/core";
import { DailyDetails, ReportDetails, ReportTable } from "./durability-report-details.js";
import { SessionStorageView } from "./session-storage-view.js";
import { invokeTauri, isTauri } from "../../lib/tauri.js";
import { useI18n } from "../../lib/i18n.js";

const lookbacks = {
  "1": "1 day",
  "7": "7 days",
  "14": "14 days",
  "30": "30 days",
  "90": "90 days",
  all: "All history",
};
const width = { 5: " qr-card--small", 7: " qr-card--large", 12: "" } as const;

type LoadState =
  | { status: "loading" | "disabled" | "error" }
  | { status: "ready"; report: DurabilityReportWithInsights };

function apiJSON<T>(path: string, signal: AbortSignal): Promise<T> {
  return fetch(path, { signal }).then((response) => {
    if (!response.ok) throw new Error(String(response.status));
    return response.json() as Promise<T>;
  });
}

function useReport(days: string) {
  const [main, setMain] = useState<LoadState>({ status: "loading" });
  const [drift, setDrift] = useState<CapacityDriftReport | null>(null);
  const [checkpoints, setCheckpoints] = useState<readonly CapacityCheckpoint[]>([]);
  const [storage, setStorage] = useState<ChartInputs["storage"]>(undefined);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setMain({ status: "loading" });
    const loadReport = isTauri()
      ? invokeTauri<DurabilityReportWithInsights>("get_durability", { days })
      : fetch(`/api/durability?days=${days}`, { signal }).then(async (response) => {
          if (response.status === 403) return "disabled" as const;
          if (!response.ok) throw new Error("Report unavailable");
          return (await response.json()) as DurabilityReportWithInsights;
        });
    void loadReport
      .then((report) => {
        if (report === "disabled") {
          if (!signal.aborted) setMain({ status: "disabled" });
          return;
        }
        if (
          report.schemaVersion !== 2 ||
          !Array.isArray(report.daily) ||
          !Array.isArray(report.windows)
        ) {
          throw new Error("Report format unavailable");
        }
        if (!signal.aborted) setMain({ status: "ready", report });
      })
      .catch(() => {
        if (!signal.aborted) setMain({ status: "error" });
      });
    const since = days === "all" ? days : `${days}d`;
    const loadCheckpoints = isTauri()
      ? invokeTauri<{ checkpoints: CapacityCheckpoint[] }>("get_checkpoints", { since })
      : apiJSON<{ checkpoints: CapacityCheckpoint[] }>(`/api/checkpoints?since=${since}`, signal);
    void loadCheckpoints
      .then((result) => {
        if (!signal.aborted)
          setCheckpoints(Array.isArray(result.checkpoints) ? result.checkpoints : []);
      })
      .catch(() => {
        if (!signal.aborted) setCheckpoints([]);
      });
    return () => request.abort();
  }, [days]);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    const loadDrift = isTauri()
      ? invokeTauri<CapacityDriftReport>("get_drift")
      : apiJSON<CapacityDriftReport>("/api/drift", signal);
    void loadDrift
      .then((result) => {
        if (!signal.aborted && Array.isArray(result.pools)) setDrift(result);
      })
      .catch(() => undefined);
    const loadStorage = isTauri()
      ? invokeTauri<unknown>("get_session_storage")
      : apiJSON<unknown>("/api/storage", signal);
    void loadStorage
      .then((result) => {
        if (!signal.aborted) setStorage(decodeSessionStorageReport(result));
      })
      .catch(() => {
        if (!signal.aborted) setStorage(null);
      });
    return () => request.abort();
  }, []);
  return { main, drift, storage, checkpoints };
}

export default function DurabilityReportView() {
  const { t } = useI18n();
  const [days, setDays] = useState("7");
  const { main, drift, storage, checkpoints } = useReport(days);
  return (
    <section className="kuota-report" aria-label={t("ui.durability_roi_report", "Durability & ROI report")}>
      <style>{reportStyle}</style>
      <div className="kuota-report__content">
        <header className="qr-top">
          <div>
            <div className="qr-kicker">{t("ui.kuota_subscription_analysis", "Kuota · Subscription analysis")}</div>
            <h1>{t("ui.durability_roi", "Durability & ROI")}</h1>
            {main.status === "ready" && (
              <p className="qr-sub">
                {main.report.from.slice(0, 10)} to {main.report.generatedAt.slice(0, 10)} ·{" "}
                {main.report.timezone}
              </p>
            )}
          </div>
          <div className="qr-controls" style={{ margin: 0 }}>
            <label>
              {t("ui.lookback", "Lookback")}{" "}
              <select value={days} onChange={(event) => setDays(event.target.value)}>
                {Object.entries(lookbacks).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {!isTauri() && (
              <a
                className="qr-button"
                download
                href={`/api/durability?format=html&days=${days}&download=1`}
              >
                {t("ui.export_drive_html", "Export Drive HTML")}
              </a>
            )}
          </div>
        </header>
        {main.status === "loading" && (
          <p role="status" className="qr-empty">
            {t("ui.reading_local_quota_history_and_token_co", "Reading local quota history and token counters…")}
          </p>
        )}
        {main.status === "disabled" && (
          <p role="status" className="qr-empty">
            {t("ui.start", "Start")} <code>{t("ui.kuota_web_durability", "kuota web --durability")}</code> {t("ui.or_enable_local_agent_usage_to_read_this", "or enable local agent usage to read this machine’s usage report.")}
          </p>
        )}
        {main.status === "error" && (
          <p role="alert" className="qr-empty">
            {t("ui.the_local_report_is_unavailable_change_t", "The local report is unavailable. Change the lookback or reopen this page to try again.")}
          </p>
        )}
        {(main.status === "disabled" || main.status === "error") && <SessionStorageView />}
        {main.status === "ready" && (
          <Dashboard
            key={main.report.days}
            report={main.report}
            storage={storage}
            drift={drift}
            checkpoints={checkpoints}
          />
        )}
      </div>
    </section>
  );
}

function Dashboard({
  report,
  drift,
  storage,
  checkpoints,
}: ChartInputs & { report: DurabilityReportWithInsights }) {
  const { t } = useI18n();
  const input = useMemo(
    () => ({ report, drift, storage, checkpoints }),
    [report, drift, storage, checkpoints],
  );
  const [state, setState] = useState(() => initialChartState(input));
  const setDate = (date: string) => setState((value) => ({ ...value, date }));
  const setDriftFilter = (driftFilter: string) => setState((value) => ({ ...value, driftFilter }));
  const [treeReset, resetTree] = useState(0);
  const [showStorage, setShowStorage] = useState(false);
  const day = report.daily.find((row) => row.date === state.date);
  const filters = [...new Set((drift?.pools ?? []).map(driftPoolName))];

  return (
    <>
      <div className="qr-controls">
        <div className="qr-segment" role="group" aria-label={t("ui.token_basis", "Token basis")}>
          {chartBases.map((basis) => (
            <button
              type="button"
              className="qr-button"
              key={basis}
              aria-pressed={state.basis === basis}
              onClick={() => setState((value) => ({ ...value, basis }))}
            >
              {bases[basis]}
            </button>
          ))}
        </div>
        <div className="qr-segment" role="group" aria-label={t("ui.comparison_scale", "Comparison scale")}>
          <span className="qr-label">{t("ui.scale_20ae8c", "Scale:")}</span>
          {comparisonScaleList.map((scale) => (
            <button
              type="button"
              className="qr-button"
              key={scale}
              data-chart-scale={scale}
              aria-pressed={state.scale === scale}
              onClick={() => setState((value) => ({ ...value, scale }))}
            >
              {comparisonScales[scale]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="qr-button"
          aria-pressed={state.decals}
          onClick={() => setState((value) => ({ ...value, decals: !value.decals }))}
        >
          {t("ui.pattern_fills", "Pattern fills")}
        </button>
      </div>
      {drift?.pools.length ? (
        <div className="qr-verdicts" aria-label={t("ui.capacity_verdicts", "Capacity verdicts")}>
          {drift.pools.map((row, i) => (
            <button
              type="button"
              key={i}
              className="qr-verdict"
              data-level={row.level}
              onClick={() => {
                setDriftFilter(driftPoolName(row));
                document.getElementById("chart-card-drift")?.scrollIntoView({ block: "start" });
              }}
            >
              <span data-provider={row.provider}>{driftPoolName(row)}</span>
              <strong>
                <i aria-hidden="true">{driftLevels[row.level].icon}</i>{" "}
                {driftLevels[row.level].label}
              </strong>
              <small>{row.verdict}</small>
            </button>
          ))}
        </div>
      ) : null}
      <div className="qr-kpis" aria-label={t("ui.local_token_and_quota_totals", "Local token and quota totals")}>
        {usageTiles(report).map((row) => (
          <div className="qr-kpi" key={row.title}>
            <span>{row.title}</span>
            <strong>{row.value}</strong>
            <small>{row.detail}</small>
          </div>
        ))}
      </div>
      <div className="qr-grid">
        {cardIds.map((id) => {
          const card = cards[id];
          return (
            <ChartCard
              key={id}
              id={id}
              input={input}
              state={state}
              onDay={setDate}
              treeReset={treeReset}
              controls={
                id === "drift" && filters.length ? (
                  <div className="qr-chart-action">
                    <label>
                      {t("ui.basis", "Basis")}{" "}
                      <select
                        value={state.driftBasis}
                        onChange={(e) => {
                          const driftBasis = e.target.value as keyof typeof driftBases;
                          setState((value) => ({ ...value, driftBasis }));
                        }}
                      >
                        {Object.entries(driftBases).map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t("ui.pool", "Pool")}{" "}
                      <select
                        value={state.driftFilter}
                        onChange={(e) => setDriftFilter(e.target.value)}
                      >
                        <option value="">{t("ui.all_pools", "All pools")}</option>
                        {filters.map((pool) => (
                          <option key={pool}>{pool}</option>
                        ))}
                      </select>
                    </label>
                    {drift && (
                      <small className="qr-sub">
                        ±{drift.thresholds.warnPct}{t("ui.warning_band", "% warning band · −")}{drift.thresholds.alertPct}{t("ui.alert_line", "% alert line")}
                      </small>
                    )}
                  </div>
                ) : id === "storage" ? (
                  <div className="qr-chart-action">
                    {storage && (
                      <button
                        className="qr-button"
                        type="button"
                        onClick={() => resetTree((value) => value + 1)}
                      >
                        {t("ui.reset_view", "Reset view")}
                      </button>
                    )}
                    <button
                      className="qr-button"
                      type="button"
                      aria-expanded={showStorage}
                      onClick={() => setShowStorage((value) => !value)}
                    >
                      {showStorage ? t("ui.hide_storage_inventory_3020e8", "Hide storage inventory") : t("ui.full_storage_inventory_d712d4", "Full storage inventory")}
                    </button>
                  </div>
                ) : id === "radar" ? (
                  <div className="qr-chart-action">
                    <label>
                      {t("ui.scale", "Scale")}{" "}
                      <select
                        value={state.scale}
                        onChange={(e) => {
                          const scale = e.target.value as ComparisonScale;
                          setState((value) => ({ ...value, scale }));
                        }}
                      >
                        {comparisonScaleList.map((scale) => (
                          <option key={scale} value={scale}>
                            {comparisonScales[scale]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : id === "daily" && state.date ? (
                  <div className="qr-chart-action">
                    <label>
                      {t("ui.date", "Date")}{" "}
                      <select value={state.date} onChange={(e) => setDate(e.target.value)}>
                        {report.daily.map((day) => (
                          <option key={day.date}>{day.date}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : null
              }
              footer={
                id === "storage" && showStorage ? (
                  <SessionStorageView />
                ) : id === "daily" && day ? (
                  <DailyDetails day={day} />
                ) : undefined
              }
              extra={
                id === "drift" ? (
                  <section className="qr-card qr-card--sidebar">
                    <h2>{t("ui.why_a_raw_drop_is_not_always_shrinkage", "Why a raw drop is not always shrinkage")}</h2>
                    <p className="qr-description">
                      {t("ui.week_over_week_movement_on_the_three_cap", "Week-over-week movement on the three capacity bases. A warning requires consistent Sol-equivalent and Tier S+A declines.")}
                    </p>
                    <ReportTable data={mixDecomposition(drift)} wrapClass="qr-mix-table" />
                  </section>
                ) : undefined
              }
              label={card.title}
            />
          );
        })}
      </div>
      <ReportDetails report={report} scale={state.scale} />
    </>
  );
}

function ChartCard({
  id,
  input,
  state,
  onDay,
  treeReset,
  controls,
  footer,
  extra,
  label,
}: {
  id: CardId;
  input: ChartInputs;
  state: ChartState;
  onDay: (date: string) => void;
  treeReset: number;
  controls?: ReactNode;
  footer?: ReactNode;
  extra?: ReactNode;
  label: string;
}) {
  const card = cards[id];
  const basis = id === "daily" || id === "sunburst" ? state.basis : "sol";
  const date = id === "daily" ? state.date : null;
  const driftBasis = id === "drift" ? state.driftBasis : "index";
  const driftFilter = id === "drift" ? state.driftFilter : "";
  const { decals, scale } = state;
  const option = useMemo(
    () => chartFor(id, input, { basis, date, driftBasis, driftFilter, decals, scale }),
    [id, input, basis, date, driftBasis, driftFilter, decals, scale],
  );
  const table = useMemo(
    () => tableFor(id, input, { basis, date, driftBasis, driftFilter, decals, scale }),
    [id, input, basis, date, driftBasis, driftFilter, decals, scale],
  );
  return (
    <>
      <section
        className={`qr-card${id === "drift" ? " qr-card--wide" : width[card.weight]}`}
        id={`chart-card-${id}`}
      >
        <h2>{label}</h2>
        <p className="qr-description">{card.description}</p>
        {controls}
        {option ? (
          <EChart id={id} option={option} reset={id === "storage" ? treeReset : 0} onDay={onDay} />
        ) : (
          <p className="qr-empty">
            {id === "storage" && input.storage === undefined
              ? "Measuring local directory metadata…"
              : unplotted[id]}
          </p>
        )}
        <details className="qr-detail">
          <summary>{card.table}</summary>
          <ReportTable data={table} />
        </details>
        {footer}
      </section>
      {extra}
    </>
  );
}

function EChart({
  id,
  option,
  reset,
  onDay,
}: {
  id: CardId;
  option: ChartOption;
  reset: number;
  onDay: (date: string) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const mounted = useRef<ReturnType<typeof mountChart> | null>(null);
  const select = useRef(onDay);
  useEffect(() => {
    select.current = onDay;
  }, [onDay]);
  useEffect(() => {
    if (!element.current) return;
    const instance = mountChart(element.current);
    if (id === "daily")
      instance.chart.on("click", "series.bar", (event) => select.current(event.name));
    mounted.current = instance;
    return () => {
      instance.dispose();
      mounted.current = null;
    };
  }, [id]);
  useEffect(() => {
    mounted.current?.update(option);
  }, [option, reset]);
  return (
    <div
      className="qr-chart"
      role="img"
      aria-label={cards[id].description}
      data-qr-chart={id}
      ref={element}
      style={{ height: cards[id].height }}
    />
  );
}
