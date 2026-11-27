// Styles the shared report layout, palette, controls, and accessible tables.
import { reportColors } from "./theme.js";

export const reportStyle = `
.kuota-report{ ${reportColors}; color-scheme:dark;background:var(--q-report-bg);color:var(--q-report-text);font:14px/1.55 system-ui,sans-serif;min-height:100%;padding:24px clamp(14px,3vw,38px) 48px}
.kuota-report__content{max-width:1320px;margin:0 auto}
.kuota-report h1,.kuota-report h2,.kuota-report h3,.kuota-report p{margin:0}
.kuota-report h1{font-size:clamp(25px,3vw,36px);font-weight:640;letter-spacing:-.04em;line-height:1.13;margin:5px 0 6px}
.kuota-report h2{font-size:16px;font-weight:640;letter-spacing:-.015em}
.kuota-report h3{font-size:13px;font-weight:600;margin:10px 0 4px}
.kuota-report a{color:var(--q-report-text);text-decoration:underline;text-underline-offset:3px}
.kuota-report :is(a,button,select,summary):focus-visible{outline:2px solid var(--q-report-codex);outline-offset:3px}
.qr-top{display:flex;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;gap:14px;padding-bottom:14px;border-bottom:1px solid var(--q-report-track)}
.qr-kicker{font:600 11px/1.5 ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--q-report-text2)}
.qr-sub,.qr-description{color:var(--q-report-text2);font-size:13px}
.qr-description{margin-top:3px!important}
.qr-controls{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin:14px 0}
.qr-controls label,.qr-chart-action label{display:inline-flex;align-items:center;gap:7px;color:var(--q-report-text2)}
.kuota-report .qr-button,.kuota-report select{background:var(--q-report-surface);border:1px solid var(--q-report-axis);border-radius:8px;padding:5px 10px;color:var(--q-report-text);font:inherit;font-size:13px;text-decoration:none;cursor:pointer}
.kuota-report .qr-button:hover,.kuota-report .qr-button[aria-pressed=true]{background:var(--q-report-raised)}
.kuota-report .qr-button[aria-pressed=true]{border-color:var(--q-report-codex)}
.qr-segment{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.qr-label{font-size:12px;color:var(--q-report-text2);margin-right:2px}
.qr-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:4px;font-size:11px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums}
.qr-badge--native{background:var(--q-report-raised);color:var(--q-report-text2);border:1px solid var(--q-report-axis)}
.qr-badge--extrapolated{background:rgba(255,159,10,0.12);color:var(--q-report-warn);border:1px dashed var(--q-report-warn)}
.qr-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:13px;margin-top:13px}
.qr-card,.qr-verdict{background:var(--q-report-surface);border:1px solid var(--q-report-track);border-radius:13px;padding:14px 16px;min-width:0}
.qr-card{grid-column:span var(--qr-span,12);scroll-margin-top:20px}
.qr-card--small{--qr-span:5}.qr-card--large{--qr-span:7}.qr-card--wide{--qr-span:8}.qr-card--sidebar{--qr-span:4}
.qr-chart{width:100%;height:var(--qr-height,300px);margin-top:5px;position:relative}
.qr-chart svg{display:block;width:100%;height:100%}
.kuota-report [hidden]{display:none!important}
.qr-empty{margin:13px 0!important;color:var(--q-report-text2)}
.qr-chart-action{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0}
.qr-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:var(--q-report-track);border:1px solid var(--q-report-track);border-radius:13px;overflow:hidden;margin:13px 0}
.qr-kpi{padding:11px 15px;background:var(--q-report-surface)}
.qr-kpi strong{display:block;font-size:22px;font-weight:650;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.qr-kpi span,.qr-kpi small{font-size:12px;color:var(--q-report-text2)}
.qr-verdicts{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin:13px 0}
.kuota-report .qr-verdict{text-align:left;text-decoration:none;color:inherit;cursor:pointer;font:inherit}
.qr-verdict strong{display:block;font-size:18px;font-weight:640;font-variant-numeric:tabular-nums;margin:6px 0}
.qr-verdict span,.qr-verdict small{display:block;font-size:12px;color:var(--q-report-text2)}
.qr-verdict span[data-provider]:before{content:"";display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:2px;background:var(--qr-provider)}
.qr-verdict [data-provider=codex]{--qr-provider:var(--q-report-codex)}
.qr-verdict [data-provider=antigravity]{--qr-provider:var(--q-report-antigravity)}
.qr-verdict [data-provider=claude]{--qr-provider:var(--q-report-claude)}
.qr-verdict i{font-style:normal;color:var(--q-report-text2)}
.qr-verdict[data-level=stable] i{color:var(--q-report-good)}
.qr-verdict[data-level=warning] i{color:var(--q-report-warn)}
.qr-verdict[data-level=alert] i{color:var(--q-report-crit)}
.qr-detail{margin:9px 0 0;border-top:1px solid var(--q-report-track);padding-top:8px}
.qr-detail summary{cursor:pointer;color:var(--q-report-text2);font-size:13px}
.qr-table-wrap{max-height:25rem;overflow:auto;margin-top:7px}
.qr-table{font-size:12.5px;width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
.qr-table td,.qr-table th{border-bottom:1px solid var(--q-report-track);padding:6px 9px;vertical-align:top;text-align:left}
.qr-table th{color:var(--q-report-text2);font-weight:600;position:sticky;top:0;background:var(--q-report-surface)}
.qr-table td:first-child,.qr-table th:first-child{padding-left:0}
.qr-table[data-numeric=true] :is(th,td):not(:first-child){text-align:right;white-space:nowrap}
.qr-mix-table{max-height:none!important}
.qr-mix-table .qr-table{table-layout:fixed;min-width:0}
.qr-mix-table :is(td,th){overflow-wrap:anywhere;padding-inline:4px;font-size:11px}
.qr-mix-table :is(td,th):not(:first-child):not(:last-child){text-align:right}
.qr-mix-table :is(td,th):first-child{width:25%}.qr-mix-table :is(td,th):last-child{width:27%}
.qr-caveat{color:var(--q-report-text2);border-left:2px solid var(--q-report-axis);margin:14px 0!important;padding-left:12px}
.qr-section{margin-top:14px}
.qr-section code{overflow-wrap:anywhere;font-size:12px;color:var(--q-report-text)}
@media(max-width:1050px){.qr-card--wide,.qr-card--sidebar{--qr-span:12}}
@media(max-width:800px){.qr-card--large,.qr-card--small{--qr-span:12}.qr-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
`;
