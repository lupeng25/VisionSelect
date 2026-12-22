// 更新 public/startup.svg 后运行 node tools/render_splash.cjs。
// 用与前端一致的浏览器渲染两倍图，Windows 原生启动阶段无需加载网页或字体。
const { chromium } = require("@playwright/test");
const path = require("node:path");
const fs = require("node:fs");

async function render() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 224 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const svg = fs.readFileSync(
      path.resolve(__dirname, "../public/startup.svg"),
      "utf8",
    );
    await page.setContent(
      '<body style="background:#2c3037;margin:0">' + svg + "</body>",
    );
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: path.resolve(__dirname, "../src-tauri/icons/startup.png"),
    });
  } finally {
    await browser.close();
  }
}
render().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
