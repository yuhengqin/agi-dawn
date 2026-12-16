# 文章页桌面视觉回归

两组检查共用[合成文章和模拟 API](../../apps/web/tests/visual/article.ts)，在回环地址启动生产版 Web 和无头 Chromium。日期、计数、译文、推荐、管理员会话和笔记均为测试数据，无需数据库、真实服务或 `.env`。[项目检查](../../.github/workflows/check.yml)在 `web-4` 分片的常规测试通过后运行截图对比，失败时将截图差异随该片的测试产物保留七天。

## 运行

在仓库根目录使用项目锁定的依赖及配套的 Playwright Chromium。新环境按[安装说明](../../Install.md)准备 Node.js 和依赖，缺少浏览器时运行 `npx playwright install chromium`。先构建要验收的版本，避免看到上次的页面。

```bash
npm run build -w @agidawn/web
node --test apps/web/tests/reader-geometry.test.ts
npm run test:visual -w @agidawn/web
```

- [几何检查](../../apps/web/tests/reader-geometry.test.ts)随 `node --test apps/web/tests/*.test.ts` 运行，保留系统字体。在两个窗口检查正文与导航、工具和笔记按钮的遮挡，代码与表格的局部滚动，公式及推荐链接边界，以及进入和退出专注模式前后的正文宽度、水平位置和进度条位置。
- [截图对比](../../apps/web/tests/visual/reader.spec.ts)单独运行。使用设备像素比 1、中文、上海时区、减少动态效果，等待交互、代码高亮和字体就绪。截图使用仓库内的 Noto Sans SC 字体（包括笔记引文）和 KaTeX 等宽字体。仅截图测试启动 Chromium 时使用 `--disable-lcd-text`，避免本机和 CI 的 RGB 子像素设置不同导致字形边缘出现差异。它不验证系统字体选择，也不验证过渡动画。

| 桌面窗口 | [基准图](../../apps/web/tests/visual/baselines)对应的状态 |
| --- | --- |
| 1440 × 900 | 管理员浅色首屏、目录与划线，选区笔记弹窗局部，深色专注模式中的代码、公式和宽表 |
| 1024 × 800 | 访客用键盘打开逐段对照后的深色首屏，浅色文末推荐与更多入口 |

## 复查和批准

默认对比不会写入基准。缺图或差异超过[配置](../../apps/web/tests/visual/playwright.config.ts)就会失败。Playwright 以颜色阈值 0.1 比较，每张图最多容许 60 个差异像素。系统渲染和 Chromium 版本仍可能影响字形边缘，批准基准时以 Linux x64 和锁文件对应的 Chromium 为准。

1. 按失败日志打开 `apps/web/.cache/visual-regression/` 下的用例目录。已有基准时并排核对 `*-expected.png`、`*-actual.png` 和 `*-diff.png`。重跑前保留需要的证据，Playwright 会清理本次输出目录。该目录由 Git 忽略。
2. 先排除过期构建、字体加载错误和非预期回归。仅在确认该场景各处差异都符合设计后，手动更新对应窗口的基准。例如只批准 1440 组时运行下列命令，另一组用 `1024`。一次只批准单张时，可将已复核的 `*-actual.png` 复制到日志标出的对应基准文件。

   ```bash
   npm run test:visual -w @agidawn/web -- --grep 1440 --update-snapshots=changed
   ```

3. 不带更新参数重新运行截图对比和几何检查。用 `git status --short --untracked-files=all apps/web/tests/visual/baselines` 核实范围，逐张查看变更的 PNG，只提交已批准的基准和对应改动。
