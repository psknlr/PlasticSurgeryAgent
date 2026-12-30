// The site shows no way out to other sites, no project address, no manual and no licence page. What the licences
// need stays: the scan's credit where its head is shown, and the licence texts beside the files.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const dir = new URL("../../web/facefit/", import.meta.url), read = (name) => readFileSync(new URL(name, dir), "utf8");
const pages = readdirSync(dir).filter((x) => x.endsWith(".html"));

test("no page links to another site, the project, the guide or the licence texts", () => {
  assert.ok(pages.length >= 3);
  for (const page of pages) {
    const html = read(page), shown = html.replace(/<!--.*?-->/gs, "");
    for (const [, to] of shown.matchAll(/\b(?:href|src|action)="([^"]*)"/g)) {
      assert.doesNotMatch(to, /^(?:[a-z]+:)?\/\//i, `${page}: ${to}`);
      assert.doesNotMatch(to, /guide\.pdf|credits|LICENSE|Apache/i, `${page}: ${to}`);
    }
    assert.doesNotMatch(html, /github/i, page);
    assert.doesNotMatch(shown, /拍摄指南|使用说明|许可|录制前|下载前/, page);
    assert.doesNotMatch(html, /http-equiv="refresh"/i, page);
  }
  for (const name of readdirSync(dir).filter((x) => /\.(js|css)$/.test(x))) {
    assert.doesNotMatch(read(name), /github\.(?:com|io)|拍摄指南/i, name);
    assert.doesNotMatch(read(name), /\blocation\.(?:assign|replace)\(|\blocation(?:\.href)?\s*=[^=]|window\.open\(/, name);
  }
});

test("the public scan is credited where its head is shown, and the licence texts are still served", () => {
  for (const name of ["sample.html", "main.js"]) {
    assert.match(read(name), /Infinite, 3D Head Scan/, name);
    assert.match(read(name), /Lee Perry-Smith \/ Infinite Realities/, name);
    assert.match(read(name), /CC BY 3\.0（creativecommons\.org\/licenses\/by\/3\.0）/, name);
  }
  const build = readFileSync(new URL("../../tools/build_browser.py", import.meta.url), "utf8");
  for (const name of ["credits.txt", "Apache-2.0.txt", "vendor/three/LICENSE"]) assert.ok(build.includes(`"${name}"`), name);
  for (const page of pages) assert.match(read(page), /<!-- Third-party notices: \S*credits\.txt -->/, page);
  assert.match(read("credits.txt"), /The MIT License[\s\S]*Apache License[\s\S]*MyShell\.ai/);
});

test("the medical and privacy notices stay", () => {
  const html = read("index.html");
  for (const text of ["仅供外观研究，不用于手术规划或疗效预测。", "照片与视频仅在本机处理", "请妥善保管", "我已获得受拍者授权"]) assert.ok(html.includes(text), text);
});
