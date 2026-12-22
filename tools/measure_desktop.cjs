// Windows Release 实测。每轮仅启动指定 EXE，使用独立 WebView2 配置和 SQLite 数据库。
const { chromium } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: wait } = require("node:timers/promises");
const exe = path.resolve(process.argv[2] || "");
if (path.basename(exe) !== "visionselect-desktop.exe" || !fs.existsSync(exe))
  throw Error("请提供 visionselect-desktop.exe 的路径");
const { values: options } = require("node:util").parseArgs({
  args: process.argv.slice(3),
  options: {
    startup: { type: "boolean" },
    imports: { type: "boolean" },
    io: { type: "boolean" },
    runs: { type: "string" },
    "db-root": { type: "string" },
    "web-root": { type: "string" },
  },
});
const runs = Number(options.runs ?? (options.imports ? 4 : 3));
if (
  !Number.isSafeInteger(runs) ||
  runs < 1 ||
  runs > 100 ||
  (options.startup && options.imports)
)
  throw Error("请指定 1～100 次，--startup 和 --imports 不可同时使用");
const dbRoot = path.resolve(options["db-root"] ?? process.env.APPDATA);
const webRoot = path.resolve(options["web-root"] ?? process.env.LOCALAPPDATA);
for (const root of [dbRoot, webRoot])
  if (!fs.statSync(root).isDirectory()) throw Error("请指定现有测试父目录");
const database = fs.mkdtempDisposableSync(
  path.join(dbRoot, "visionselect-db-bench-"),
);
const profile = fs.mkdtempDisposableSync(
  path.join(webRoot, "visionselect-web-bench-"),
);
// 仅统计本轮隔离目录中的文件系统变动通知，不读取文件内容。变动通知不等于物理 I/O 次数。
function summarize(activity, sample, first, ready) {
  const groups = new Map(),
    names = new Set();
  for (const [ms, name] of activity) {
    if (ms > ready) continue;
    names.add(name);
    const parts = name.split(path.sep);
    if (parts[0] === "EBWebView") parts.shift();
    const group =
      parts.length <= 1
        ? "根目录"
        : parts[0] === "Default"
          ? "Default/" + (parts.length > 2 ? parts[1] : "配置文件")
          : parts[0];
    const item = groups.get(group) ?? { group, firstMs: ms, events: 0 };
    item.events++;
    item.lastMs = ms;
    groups.set(group, item);
  }
  return {
    sample,
    first,
    paths: names.size,
    groups: [...groups.values()].sort((a, b) => b.events - a.events),
  };
}
const output = (name, data) => console.log(JSON.stringify({ name, ...data }));

async function launch(sample, first, measure) {
  const data = path.join(database.path, String(sample)),
    user = path.join(profile.path, String(sample));
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(user, { recursive: true });
  const flag = path.join(user, "EBWebView", "DevToolsActivePort");
  if (fs.existsSync(flag)) fs.unlinkSync(flag);
  const dbPath = path.join(data, "visionselect.sqlite");
  let seeded;
  const start = Date.now();
  const activity = [];
  const watcher = options.io
    ? fs.watch(user, { recursive: true }, (_event, name) => {
        if (name) activity.push([Date.now() - start, name]);
      })
    : null;
  const app = spawn(exe, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      VISIONSELECT_DATA_DIR: data,
      WEBVIEW2_USER_DATA_FOLDER: user,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=0",
    },
  });
  const watch = first
    ? setInterval(() => {
        if (!fs.existsSync(dbPath)) return;
        let db;
        try {
          db = new DatabaseSync(dbPath, { readOnly: true, timeout: 0 });
          if (db.prepare("SELECT count(*) AS n FROM metadata").get().n >= 8) {
            seeded = Date.now() - start;
            clearInterval(watch);
          }
        } catch {
          /* 初始事务提交前，表可能尚未创建。 */
        } finally {
          db?.close();
        }
      }, 45)
    : undefined;
  let client;
  try {
    for (let i = 0; i < 2000 && !fs.existsSync(flag); i++) {
      if (app.exitCode !== null) throw Error("应用提前退出");
      await wait(15);
    }
    const port = Number(fs.readFileSync(flag, "utf8").split("\n")[0]);
    if (!port) throw Error("未找到测试窗口");
    client = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
      timeout: 5000,
    });
    let page;
    for (let i = 0; i < 120 && !page; i++) {
      page = client.contexts()[0]?.pages()[0];
      if (!page) await wait(15);
    }
    if (!page) throw Error("未找到测试页");
    page.setDefaultTimeout(45000);
    await page.waitForSelector(
      ".inspection-column:not(.pending) [data-testid^=check-]",
      { state: "attached" },
    );
    if (new URL(page.url()).hostname !== "tauri.localhost")
      throw Error("应用地址不匹配");
    const ready = Date.now() - start;
    const meta = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("request", {
        operation: "bootstrap",
        payload: { compact: true },
      }),
    );
    if (meta.data_directory !== data) throw Error("隔离数据路径不匹配");
    // 新版在首轮 React 提交后异步返回诊断值。计时点已固定，不将等待算入 ready。
    if (await page.evaluate(() => document.visibilityState === "hidden"))
      await page.waitForFunction(
        () => document.visibilityState === "visible",
        null,
        { polling: 30 },
      );
    const pageTimes = await page.evaluate((start) => {
      const origin = performance.timeOrigin - start;
      const nav = performance.getEntriesByType("navigation")[0];
      return {
        navigation: Math.round(origin),
        documentWait: Math.round(nav.responseStart - nav.requestStart),
        domLoaded: Math.round(origin + nav.domContentLoadedEventEnd),
        diagnostics: window.__visionStartup ?? null,
      };
    }, start);
    if (watcher) {
      watcher.close();
      output("profile-activity", summarize(activity, sample, first, ready));
    }
    output("startup", {
      ...pageTimes,
      sample,
      first,
      ready,
      seeded,
      paint: await page.evaluate((s) => {
        const paint = performance.getEntriesByName("first-contentful-paint")[0];
        return paint
          ? Math.round(paint.startTime + performance.timeOrigin - s)
          : null;
      }, start),
    });
    if (measure) {
      await wait(250);
      await measure(page, dbPath, meta.default_project);
    }
    if (options.startup) {
      await page
        .evaluate(() =>
          window.__TAURI_INTERNALS__.invoke("plugin:window|close", {
            label: "main",
          }),
        )
        .catch(() => {});
      for (let i = 0; i < 100 && app.exitCode === null; i++) await wait(50);
      if (app.exitCode === null) throw Error("测试窗口未正常关闭");
    }
  } finally {
    watcher?.close();
    clearInterval(watch);
    await client?.close().catch(() => {});
    if (app.exitCode === null) app.kill();
    await wait(850);
  }
}
// 浏览器内计时，直到目标内容就绪后的下一帧。时间单位为毫秒。
async function interaction() {
  const $ = (s) => document.querySelector(s);
  const nav = (t) => $('nav button[title="' + t + '"]').click();
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const now = () => performance.now();
  async function until(check) {
    const start = now();
    while (!check()) {
      if (now() - start > 6000) throw Error("界面等待超时 " + check);
      await frame();
    }
  }
  async function timed(n, action) {
    const list = [];
    for (let i = 0; i < n; i++) {
      const t = now();
      await action(i);
      list.push(now() - t);
    }
    list.sort((a, b) => a - b);
    return {
      n,
      median: +list[Math.ceil(n / 2) - 1].toFixed(1),
      max: +list[n - 1].toFixed(1),
    };
  }
  async function change(action, ready) {
    action();
    await frame();
    await until(() => $(ready));
    await frame();
  }
  const input = (selector, v) => {
    const element = $(selector);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(element, String(v));
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const result = {};
  const api = (operation, payload = {}) =>
    window.__TAURI_INTERNALS__.invoke("request", { operation, payload });
  const { default_project: project } = await api("bootstrap", {
    compact: true,
  });
  result.evaluate = await timed(30, () => api("evaluate", { project }));
  for (const kind of ["camera", "lens", "light", "three_d"]) {
    const query = () => api("catalog", { kind, limit: 60 });
    const t = now();
    const page = await query();
    result[kind] = {
      count: page.total,
      cold: +(now() - t).toFixed(1),
      warm: await timed(20, query),
    };
  }
  result.workbench = await timed(10, (i) =>
    change(
      () => input(".parameter-grid input", 101 + i),
      ".inspection-column:not(.pending)",
    ),
  );
  const calculated = ".calculation-results[aria-busy=false]";
  await change(() => nav("2D 选型计算"), calculated);
  result.edit = await timed(10, (i) =>
    change(
      () => input(".calculator-page input[type=number]", 113 + i),
      calculated,
    ),
  );
  result.tabs = await timed(12, (i) =>
    change(
      () =>
        document
          .querySelectorAll(".calculation-tabs button")
          [(i + 1) % 4].click(),
      calculated,
    ),
  );
  const listed = ".library-results[aria-busy=false]";
  await change(() => nav("硬件资料库"), listed);
  result.category = await timed(12, (i) =>
    change(
      () =>
        document.querySelectorAll(".category-tabs button")[(i + 1) % 4].click(),
      listed,
    ),
  );
  result.flip = await timed(10, (i) =>
    change(
      () => $('[aria-label="' + (i % 2 ? "上一页" : "下一页") + '"]').click(),
      listed,
    ),
  );
  return result;
}
async function projects(page, dbPath, project) {
  const db = new DatabaseSync(dbPath);
  try {
    const insert = db.prepare(
      "INSERT INTO projects(id,name,document,updated_at) VALUES(?,?,?,?)",
    );
    let count = 0;
    for (const size of [50, 500, 1000, 3000]) {
      db.exec("BEGIN");
      while (count < size) {
        const id = randomUUID(),
          name = "性能测试方案" + ++count;
        insert.run(
          id,
          name,
          JSON.stringify({ ...project, id, name }),
          new Date().toISOString(),
        );
      }
      db.exec("COMMIT");
      await page.reload();
      await page.waitForSelector(
        ".inspection-column:not(.pending) [data-testid^=check-]",
        { state: "attached" },
      );
      await wait(300);
      const metrics = await page.evaluate(async () => {
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        const t = performance.now();
        document.querySelector('nav button[title="我的方案"]').click();
        while (!document.querySelector(".project-card")) {
          if (performance.now() - t > 8000) throw Error("方案列表超时");
          await frame();
        }
        await frame();
        return {
          open: Math.round(performance.now() - t),
          nodes: document.querySelectorAll(".project-grid *").length,
          rows: document.querySelectorAll(".project-card").length,
        };
      });
      output("projects", { size, ...metrics });
    }
  } finally {
    db.close();
  }
}

async function imports() {
  const api = (operation, payload = {}) =>
    window.__TAURI_INTERNALS__.invoke("request", { operation, payload });
  const now = () => performance.now();
  const project = (await api("bootstrap", { compact: true })).default_project;
  const stats = [];
  for (const m of [1000, 10000]) {
    const content =
      "model,manufacturer,resolution_x,resolution_y,pixel_size_um,lens_mount,max_fps,shutter_type,bandwidth_mbps,bandwidth_source\n" +
      Array.from(
        { length: m },
        (_, i) =>
          "TIMING-" +
          m +
          "-" +
          i +
          ",模拟厂家,2000,1000,5,C,100,Global,125,specified",
      ).join("\n");
    const payload = {
      kind: "camera",
      format: "csv",
      content,
      header_row: 1,
      delimiter: ",",
    };
    const data = { size: m };
    let t = now();
    const { mapping } = await api("table_import_inspect", payload);
    data.inspect = Math.round(now() - t);
    t = now();
    const preview = await api("table_import_preview", { ...payload, mapping });
    data.preview = Math.round(now() - t);
    if (!preview.token || preview.added !== m) throw Error("预览失败");
    t = now();
    const pending = api("import_commit", { token: preview.token }).then((r) => {
      data.commit = Math.round(now() - t);
      if (r.imported !== m) throw Error("导入数量不符");
    });
    await new Promise((r) => setTimeout(r, 12));
    const offset = now();
    await Promise.all([
      pending,
      api("evaluate", { project }).then(
        () => (data.evaluate = +(now() - offset).toFixed(1)),
      ),
      api("bootstrap").then(() => (data.read = +(now() - offset).toFixed(1))),
    ]);
    stats.push(data);
  }
  return stats;
}
async function main() {
  output("environment", {
    exe,
    dbRoot,
    webRoot,
    mode: options.startup ? "startup" : options.imports ? "imports" : "full",
    io: options.io ?? false,
    runs,
  });
  const importsOnly = options.imports;
  for (let n = 1; n <= runs; n++) {
    await launch(n, true);
    await launch(
      n,
      false,
      options.startup
        ? undefined
        : !importsOnly && n === 1
          ? async (page) =>
              output("interaction", await page.evaluate(interaction))
          : !importsOnly && n === 2
            ? projects
            : async (page) =>
                output("import", {
                  measurements: await page.evaluate(imports),
                }),
    );
  }
}
main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // WebView2 辅助进程可能在主窗口退出后仍短暂占用缓存。
    for (const scratch of [profile, database])
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          scratch.remove();
          break;
        } catch (e) {
          if (
            !["EBUSY", "EPERM", "ENOTEMPTY"].includes(e.code) ||
            attempt === 9
          )
            throw e;
          await wait(500);
        }
      }
  });
