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
    catalog: { type: "boolean" },
    scan: { type: "boolean" },
    hardware: { type: "boolean" },
    "hardware-sheet": { type: "string" },
    baseline: { type: "string" },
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
  [options.startup, options.imports, options.catalog].filter(Boolean).length >
    1 ||
  (options.scan &&
    (!options.catalog || options.baseline || options.hardware)) ||
  (options.hardware && (!options.catalog || !options.baseline)) ||
  (options.baseline && !options.catalog)
)
  throw Error(
    "请指定 1～100 次，--startup、--catalog 和 --imports 互斥，--baseline 仅适用于 --catalog，--scan 仅与 --catalog 单版本一起使用，--hardware 须与 --catalog --baseline 一起使用",
  );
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

async function launch(sample, first, measure, executable = exe) {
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
  const app = spawn(executable, [], {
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
  const watch =
    first && !options.catalog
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
      await measure(page, dbPath, meta.default_project, meta.counts);
    }
    if (options.startup || options.catalog) {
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
// 首轮包含分类建索引，随后复用索引交替执行各类查询。
async function catalogRequests(counts) {
  const invoke = (payload) =>
    window.__TAURI_INTERNALS__.invoke("request", {
      operation: "catalog",
      payload: { limit: 60, ...payload },
    });
  const cases = {
    camera: { kind: "camera" },
    lens: { kind: "lens" },
    light: { kind: "light" },
    three_d: { kind: "three_d" },
    cameraSearch: { kind: "camera", search: "MV-CU050-30GM" },
    lensSearch: { kind: "lens", search: "MFA230-S25" },
    cameraPage: { kind: "camera", offset: 600 },
    lensPage: { kind: "lens", offset: 1200 },
    cameraFilter: {
      kind: "camera",
      filters: {
        ranges: { megapixels: { min: 2, max: 12 }, max_fps: { min: 30 } },
      },
    },
    lensFilter: {
      kind: "lens",
      filters: {
        ranges: {
          focal_length_mm: { min: 12, max: 35 },
          min_wd_mm: { max: 300 },
        },
      },
    },
    lensBrand: { kind: "lens", manufacturer: "COOLENS" },
    enumFilter: {
      kind: "camera",
      filters: { choices: { color_mode: "mono", shutter_type: "global" } },
    },
    noResult: { kind: "lens", search: "X-NO-MATCH-9999" },
  };
  const times = {},
    hits = {};
  for (let i = 0; i <= 20; i++) {
    for (const [name, query] of Object.entries(cases)) {
      const t = performance.now(),
        r = await invoke(query);
      (times[name] ??= []).push(+(performance.now() - t).toFixed(2));
      if (
        r.category_total !== counts[query.kind] ||
        r.items.length !==
          Math.min(60, Math.max(0, r.total - (query.offset || 0))) ||
        (name === "noResult" ? r.total !== 0 : r.total === 0) ||
        (i > 0 && hits[name] !== r.total)
      )
        throw Error("结果异常 " + name + " " + r.total);
      hits[name] = r.total;
    }
  }
  return { times, hits };
}
async function catalogInteraction() {
  const $ = (s) => document.querySelector(s),
    frame = () => new Promise((r) => requestAnimationFrame(r));
  const tab = (i) => document.querySelectorAll(".category-tabs button")[i];
  const times = {};
  async function change(key, action, test) {
    await frame();
    const t = performance.now();
    action();
    do {
      await frame();
      if (performance.now() - t > 4000)
        throw Error(
          "界面超时 " +
            key +
            " " +
            $(".pagination")?.textContent +
            " " +
            $(".model-link strong")?.textContent,
        );
    } while (!$(".library-results[aria-busy=false]") || !test());
    await frame();
    (times[key] ??= []).push(+(performance.now() - t).toFixed(2));
  }
  const first = () => $(".model-link strong")?.textContent;
  await change(
    "openCamera",
    () => $('nav button[title="硬件资料库"]').click(),
    () => tab(0)?.ariaSelected === "true" && first(),
  );
  for (let i = 1; i <= 12; i++) {
    const prev = first();
    await change(
      ["", "openLens", "openLight", "open3d"][i] || "category",
      () => tab(i % 4).click(),
      () => tab(i % 4).ariaSelected === "true" && first() && first() !== prev,
    );
  }
  for (let i = 0; i < 8; i++) {
    await change(
      "flip",
      () => $('[aria-label="' + (i % 2 ? "上一页" : "下一页") + '"]').click(),
      () => $(".pagination span").textContent.startsWith(i % 2 ? "1–" : "61–"),
    );
  }
  for (let i = 0; i < 6; i++) {
    const search = i % 2 ? "MV-CU050-30GM" : "MV-CA";
    await change(
      "text",
      () => {
        const input = $('[aria-label="搜索硬件"]');
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set.call(input, search);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      () => first()?.includes(search),
    );
  }
  return times;
}

async function compareCatalog() {
  const versions = [["after", exe]];
  if (options.baseline) {
    const file = path.resolve(options.baseline);
    if (
      path.basename(file) !== "visionselect-desktop.exe" ||
      !fs.existsSync(file)
    )
      throw Error("基线程序路径无效");
    versions.unshift(["before", file]);
  }
  let expected;
  for (let n = 1; n <= runs; n++) {
    for (const [version, file] of versions) {
      const sample = version + n;
      await launch(
        sample,
        true,
        async (page, dbPath, _project, counts) => {
          const value = await page.evaluate(catalogRequests, counts);
          expected ??= value.hits;
          require("node:assert/strict").deepEqual(
            value.hits,
            expected,
            "两个版本的目录或查询结果数量不一致",
          );
          output("catalog", {
            sample,
            counts,
            dbSize: fs.statSync(dbPath).size,
            ...value,
          });
        },
        file,
      );
      await launch(
        sample,
        false,
        async (page) => {
          output("catalog-ui", {
            sample,
            times: await page.evaluate(catalogInteraction),
          });
        },
        file,
      );
    }
    versions.reverse();
  }
}

async function hardwareRows(after) {
  const api = (operation, payload) =>
    window.__TAURI_INTERNALS__.invoke("request", { operation, payload });
  const now = () => performance.now(),
    stats = [];
  for (const n of [1000, 10000]) {
    const content =
      "model,manufacturer,resolution_x,resolution_y,pixel_size_um,lens_mount,max_fps,shutter_type,interface\n" +
      Array.from(
        { length: n },
        (_, i) =>
          "BEN-" + n + "-" + i + ",测试厂家,2592,1944,3.45,C,60,Global,USB3",
      ).join("\n");
    const payload = {
      kind: "camera",
      format: "csv",
      content,
      header_row: 1,
      delimiter: ",",
    };
    const t = now();
    const inspect = await api(
      after ? "table_session" : "table_import_inspect",
      payload,
    );
    const check = now();
    const preview = await api("table_import_preview", {
      ...(after ? { session: inspect.session, kind: "camera" } : payload),
      mapping: inspect.mapping,
      policy: "fill",
    });
    const write = now();
    if (!preview.token || preview.added !== n)
      throw Error("数量异常" + preview.added);
    const r = await api("import_commit", { token: preview.token });
    const end = now();
    if (r.imported !== n) throw Error("未写入");
    const page = await api("catalog", {
      kind: "camera",
      search: "BEN-" + n + "-",
    });
    if (page.total !== n) throw Error("无法检索");
    stats.push({
      n,
      inspect: check - t,
      preview: write - check,
      total: write - t,
      commit: end - write,
      throughCommit: end - t,
      cold: now() - end,
    });
  }
  return stats;
}
// 可选工作簿仅检查和预览，不提交。旧版按原拖入路径传送 Base64。
async function hardwareWorkbook({ after, path }) {
  const invoke = (operation, payload) =>
    window.__TAURI_INTERNALS__.invoke("request", { operation, payload });
  const payload = { kind: "camera", format: "excel", header_row: 1 };
  const start = performance.now();
  let inspection;
  if (after)
    inspection = await window.__TAURI_INTERNALS__.invoke(
      "inspect_hardware_path",
      { path, payload },
    );
  else {
    const file = await window.__TAURI_INTERNALS__.invoke(
      "read_hardware_import_file",
      { path },
    );
    payload.content = file.content;
    inspection = await invoke("table_import_inspect", payload);
  }
  const read = performance.now();
  const data = {
    ...(after ? { session: inspection.session, kind: payload.kind } : payload),
    mapping: inspection.mapping,
    policy: "fill",
  };
  const preview = await invoke("table_import_preview", data);
  const ready = performance.now();
  const repeat = await invoke("table_import_preview", {
    ...data,
    policy: "skip",
  });
  const finish = performance.now();
  if (
    !preview.token ||
    repeat.invalid ||
    preview.total !== inspection.total ||
    repeat.total !== inspection.total
  )
    throw Error("工作簿样本预览异常");
  if (after) await invoke("table_release", { session: inspection.session });
  return {
    rows: preview.total,
    inspect: read - start,
    preview: ready - read,
    total: ready - start,
    repeat: finish - ready,
  };
}
async function compareHardware() {
  const versions = options.baseline
    ? [
        ["before", path.resolve(options.baseline)],
        ["after", exe],
      ]
    : [["before", exe]];
  for (let i = 1; i <= runs; i++) {
    for (const [ver, file] of versions) {
      await launch(
        ver + i,
        true,
        async (page) => {
          output("import", {
            i,
            ver,
            stats: await page.evaluate(hardwareRows, ver === "after"),
            workbook: options["hardware-sheet"]
              ? await page.evaluate(hardwareWorkbook, {
                  after: ver === "after",
                  path: path.resolve(options["hardware-sheet"]),
                })
              : undefined,
          });
        },
        file,
      );
      await launch(
        ver + i,
        false,
        async (page) => {
          output("ui", {
            ver,
            i,
            metrics: await page.evaluate(async (after) => {
              const frame = () =>
                new Promise((resolve) => requestAnimationFrame(resolve));
              const wait = async (selector) => {
                const start = performance.now();
                while (!document.querySelector(selector)) {
                  await frame();
                  if (performance.now() - start > 6000) throw Error(selector);
                }
                await frame();
              };
              document.querySelector('nav button[title="硬件资料库"]').click();
              await wait(".library-results[aria-busy=false] .model-link");
              const t = performance.now();
              document
                .querySelector(".library-toolbar button.secondary")
                .click();
              await wait(".import-entry-kind select:not(:disabled)");
              const open = performance.now() - t;
              if (!after) return { open };
              const start = performance.now();
              document
                .querySelector(".import-entry>.hardware-actions button")
                .click();
              await wait(".hardware-editor input[name=model]");
              const form = performance.now() - start;
              function fill(name, value) {
                const target = document.querySelector(
                  ".hardware-editor input[name=" + name + "]",
                );
                Object.getOwnPropertyDescriptor(
                  HTMLInputElement.prototype,
                  "value",
                ).set.call(target, value);
                target.dispatchEvent(new Event("input", { bubbles: true }));
              }
              fill("manufacturer", "测试厂家");
              await frame();
              const t2 = performance.now();
              fill("model", "BEN-XYZ");
              await wait(".hardware-editor footer .primary:enabled");
              const validation = performance.now() - t2;
              const checks = [];
              for (let n = 0; n < 20; n++) {
                const t = performance.now();
                const r = await window.__TAURI_INTERNALS__.invoke("request", {
                  operation: "hardware_check",
                  payload: {
                    kind: "camera",
                    values: {
                      manufacturer: "测试厂家",
                      model: "BEN-1000-" + n,
                      resolution_x: "2592",
                      resolution_y: "1944",
                      max_fps: "60fps",
                    },
                  },
                });
                if (!r.existing) throw Error("查重失败");
                checks.push(performance.now() - t);
              }
              return { open, form, validation, checks };
            }, ver === "after"),
          });
        },
        file,
      );
    }
    versions.reverse();
  }
}

// 每次启动均使用独立配置，首次打开包含按需加载和第一次 Rust 计算。
async function scanInteraction(input) {
  const api = (operation, payload) =>
    window.__TAURI_INTERNALS__.invoke("request", { operation, payload });
  const now = () => performance.now();
  const el = (selector) => document.querySelector(selector);
  const duration = async (action, ready) => {
    const start = now();
    action();
    do {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (ready()) return now() - start;
    } while (now() - start < 5000);
    throw Error("三维界面无响应");
  };
  const open = await duration(
    () => el('nav button[title="3D 选型计算"]').click(),
    () => el(".scan-results dl"),
  );
  const width = el("#scan-width");
  const update = [];
  for (let i = 0; i < 12; i++) {
    const value = i % 2 === 0 ? 101 : 100;
    update.push(
      await duration(
        () => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          ).set.call(width, String(value));
          width.dispatchEvent(new Event("input", { bubbles: true }));
        },
        () => el(".scan-results dd")?.textContent.includes(value + 10 + " mm"),
      ),
    );
  }
  const show = await duration(
    () => el(".scan-footer button:nth-last-child(2)").click(),
    () => el(".scan-table tbody tr input"),
  );
  const compute = [],
    match = [];
  let count = 0;
  for (let i = 0; i < 20; i++) {
    let start = now();
    const result = await api("calculate_3d", { input });
    compute.push(now() - start);
    if (result.width !== 110 || result.lines !== 3000)
      throw Error("基准输入发生变化");
    start = now();
    const rows = await api("match_3d", { input });
    match.push(now() - start);
    count = rows.length;
    if (count !== 195) throw Error("匹配样本数量变化 " + count);
  }
  return { open, update, show, compute, match, count };
}
async function measureScan() {
  const input = require("../crates/vision-core/tests/fixtures/scan-plan.json");
  for (let n = 1; n <= runs; n++)
    await launch(n, true, async (page) => {
      output("scan", {
        sample: n,
        ...(await page.evaluate(scanInteraction, input)),
      });
    });
}

async function main() {
  output("environment", {
    exe,
    dbRoot,
    webRoot,
    baseline: options.baseline,
    mode: options.scan
      ? "scan"
      : options.hardware
        ? "hardware"
        : options.catalog
          ? "catalog"
          : options.startup
            ? "startup"
            : options.imports
              ? "imports"
              : "full",
    io: options.io ?? false,
    runs,
  });
  if (options.scan) return measureScan();
  if (options.hardware) return compareHardware();
  if (options.catalog) return compareCatalog();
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
