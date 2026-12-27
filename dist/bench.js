import { runBenchmarkSuite } from "./benchmark_runner.js";
async function main() {
    console.log("=== Hack the Flame 2.0 · 7-Case Agent Search Benchmark ===\n");
    const report = await runBenchmarkSuite();
    for (const c of report.cases) {
        console.log(`[${c.passed ? "PASS" : "FAIL"}] ${c.name} (${c.elapsed_ms}ms)\n       ${c.detail}\n`);
    }
    console.log(`Score: ${report.passed}/${report.total} checks passed in ${report.elapsed_ms}ms.`);
    if (report.passed < report.total)
        process.exit(1);
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
//# sourceMappingURL=bench.js.map