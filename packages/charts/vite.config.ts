// Configures the chart package and the reproducible offline entrypoint bundle.
export default {
  pack: {
    deps: {
      alwaysBundle: [/^echarts(?:\/|$)/, "zrender", "tslib"],
      onlyBundle: false,
    },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    outputOptions: { codeSplitting: false },
  },
};
