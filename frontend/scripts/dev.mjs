import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "vite";

// Launch the simulator's native executable so Ctrl+C also closes its window.
const requireSimulator = createRequire(import.meta.resolve("@evenrealities/evenhub-simulator/package.json"));
const binary = process.platform === "win32" ? "evenhub-simulator.exe" : "evenhub-simulator";
const simulatorPath = requireSimulator.resolve(`@evenrealities/sim-${process.platform}-${process.arch}/bin/${binary}`);
const server = await createServer({ server: { host: "127.0.0.1" } });
try {
  await server.listen();
  server.printUrls();
  const simulator = spawn(simulatorPath, [...process.argv.slice(2), server.resolvedUrls.local[0]], { stdio: "inherit" });
  const stop = () => simulator.kill();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const [code, signal] = await once(simulator, "exit");
    process.exitCode = code ?? (signal === "SIGTERM" || signal === "SIGINT" ? 0 : 1);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
} finally {
  await server.close();
}
