# Kuota charts

The Web App and offline report use the same chart builders. The lazy Web App route uses the canvas renderer. The CLI renders SVG into each card for script-disabled viewers. Its one executable inline script is SHA-256 pinned by the HTML Content Security Policy. Browsing the exported report requires no network.

Run `bun run --cwd packages/charts generate:offline` after editing the offline chart code. The generated module stores the Vite+ IIFE compressed so a source-linked CLI or a standalone Bun executable can read it without starting a bundler. The workspace build checks its bytes against a fresh build. The script includes the third-party license notices.

Apache ECharts 6.1.0 carries NodeNext-compatible declarations. The complete modular script measures about 733 KB including notices, above the concept’s 550 KB target. The build enforces a 750 KB limit for the complete uncompressed script. The archive keeps one shared interactive report per month, with separate lightweight dated HTML links and per-day JSON.

`renderToSVGString()` renders all eight charts with Bun 1.4.5 without a browser DOM or a native canvas dependency. The dashboard tests exercise real SVG rendering and the CSP hash. The [Apache ECharts import guide](https://echarts.apache.org/handbook/en/basics/import/) and [server-side rendering guide](https://echarts.apache.org/handbook/en/how-to/cross-platform/server/) document these APIs.
