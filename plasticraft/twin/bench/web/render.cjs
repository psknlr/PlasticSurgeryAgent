// Drives bench.html in headless Chromium: renders every shot of the plan to PNG and writes the raw ground truth.
// Usage: node render.cjs <page url> <output dir> <params json file>
// Needs Playwright with Chromium (`require("playwright")`); run with NODE_PATH pointing at a global install.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

(async () => {
  const [url, out, paramsFile] = process.argv.slice(2);
  const params = JSON.parse(fs.readFileSync(paramsFile, "utf8"));
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: params.width, height: params.height }, deviceScaleFactor: 1 });
  const problems = [];
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); });
  await page.goto(url);
  await page.waitForFunction(() => window.bench, null, { timeout: 60000 });
  const gt = await page.evaluate((p) => window.bench.setup(p), params);
  const t0 = Date.now();
  for (const fr of gt.frames) {
    const shot = await page.evaluate((i) => window.bench.renderFrame(i), fr.index);
    fr.matrixWorld = shot.matrixWorld;
    fr.png = `r${String(fr.index).padStart(3, "0")}.png`;
    fs.writeFileSync(path.join(out, fr.png), Buffer.from(shot.png, "base64"));
    process.stdout.write(`rendered ${fr.index + 1}/${gt.frames.length}\r`);
  }
  gt.renderSeconds = (Date.now() - t0) / 1000;
  fs.writeFileSync(path.join(out, "render.json"), JSON.stringify(gt));
  await browser.close();
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`\nrendered ${gt.frames.length} frames in ${gt.renderSeconds.toFixed(1)} s`);
})().catch((e) => { console.error(e); process.exit(1); });
