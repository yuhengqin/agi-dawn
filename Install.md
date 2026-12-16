# AGIDawn 本机安装

本指南供首次从源码运行 AGI黎明的开发者和编码 Agent 使用。默认准备 Linux 上的独立本机开发环境。已有实例的更新、配套备份、常驻服务和 Docker 路径见 [部署与恢复](docs/deploy.md)。

## 安装范围

- 先确认当前仓库、数据库、资源目录和端口的归属。复用已满足要求的工具链，保留已有配置与数据。缺少系统依赖时，列出需要安装的工具和版本。
- 首次初始化使用独立空库和本工作副本的资源目录。已有实例按部署文档更新，避免把首次安装中的清理操作用在存量库上。
- 采集、模型调用、飞书内部通知和 IndexNow 默认关闭。安装与冒烟检查可以在空文章库运行，无需真实模型或提取服务凭据。
- Agent 默认完成环境准备后交付启动命令。用户要求启动或验证时，才运行服务，并事先检查端口与目标配置。报告中只列配置变量名及非敏感的验证结果。

## 1. 准备依赖

如果还没有工作副本，先克隆仓库。已打开本仓库时可直接从 `package.json`、`apps/` 和 `.env.example` 所在的根目录继续。

```bash
git clone https://github.com/yuhengqin/agi-dawn.git
cd agi-dawn
```

需要 Node.js **24.22.1+**（含 npm）和可连接的 PostgreSQL **17**。使用 PostgreSQL 客户端检查目标实例，再安装锁定依赖。

```bash
node --version
npm --version
pg_isready -h 127.0.0.1 -p 5432
npm ci
```

备份和恢复需要与服务端同主版本的 `pg_dump`、`pg_restore` 和 `tar`。要抓取 `openai.com` 的正文时，再准备 Python **3.10+** 与独立的 `curl_cffi` 环境。见 [浏览器指纹传输](docs/deploy.md#openai-文章的浏览器指纹传输)。

## 2. 创建开发库并配置环境

在本机 PostgreSQL 创建专用空库，例如 `reader_dev`。下面以已有且有建库权限的 `reader` 角色为例。若由其他账号建库，请将库所有权交给应用账号，使其可创建迁移和队列所需的对象。

```bash
createdb -h 127.0.0.1 -p 5432 -U reader reader_dev &&
psql -h 127.0.0.1 -p 5432 -U reader -d reader_dev -Atc 'SHOW server_version'
```

确认 PostgreSQL 主版本为 17 后，仅在 `.env` 不存在时生成配置。脚本将文件权限设为 `0600`，并在终端打印管理员密码。下面将标准输出重定向到 `/dev/null`，密码仍会写入文件。

```bash
if [ ! -e .env ]; then
  node scripts/init-env.ts >/dev/null
fi
```

编辑仓库根目录的私有 `.env`。下列连接串仅示例角色名、主机、端口和库名，按本机 PostgreSQL 认证方式填写。

```dotenv
DATABASE_URL=postgres://reader@127.0.0.1:5432/reader_dev
SITE_URL=http://localhost:3000
API_BASE_URL=http://127.0.0.1:3001
COLLECT_ENABLED=false
MODEL_CALLS_ENABLED=false
FEISHU_INTERNAL_ENABLED=false
INDEXNOW_SUBMIT_ENABLED=false
```

保留生成的 `ADMIN_PASSWORD` 和 `SESSION_SECRET`。默认资源目录为仓库内的 `.data/`。运行前核对 shell 中同名环境变量及凭据目录的配置，因为继承值可能覆盖 `.env`。如无法确认目标为独立开发库与资源目录，停在初始化之前，并列出待核对的配置项。

## 3. 首次初始化

确认实际连接目标为上述专用空库后，逐条执行。迁移脚本不会建库，历史迁移包含 `0100_reader_drop_*` 删表操作。只有新阅读站库可走这套首次初始化流程。将清理命令的 `reader_dev` 换成实际数据库名。

```bash
node --env-file=.env scripts/migrate.ts &&
node --env-file=.env scripts/retire-reader-state.ts --database reader_dev &&
node --env-file=.env scripts/seed.ts
```

首次清理移除历史迁移带入的退休模型配置与预算。迁移会跳过已登记的文件，seed 只补缺失的来源和主题。任一步失败时先定位错误和目标库，后续步骤依赖前一步成功。日常更新按 [更新与回退](docs/deploy.md#更新与回退) 处理。

## 4. 启动与验证

确认 API 的 3001 端口和 Web 的 3000 端口可用，在三个终端分别从仓库根目录运行。

```bash
npm run dev:api
npm run dev:worker
npm run dev:web
```

开发 Web 直接使用开发服务器。若 API 使用非默认地址，把对应的 `API_BASE_URL` 显式传给 Web 进程，并让 `SITE_URL` 与浏览器访问地址一致。

API 与 Web 就绪后，从仓库根目录执行冒烟检查。确认 worker 日志出现 `worker started`。可打开 [localhost:3000/admin](http://localhost:3000/admin)，使用生成的管理员密码验证登录。

```bash
node scripts/smoke.ts --base http://localhost:3000
```

环境准备完成的依据是依赖安装及新库初始化成功。已启动的实例还需核对服务日志和 smoke 结果。交付时列明完成的步骤、剩余配置项和启动命令。遇到阻塞时说明失败步骤及下一步，日志先移除凭据。

## 开发检查

内容核对和离线导出测试会启动无头 Chromium，运行 `npm run test:standalone` 或 `npm test` 前需准备浏览器与系统库。只跑后端时可用 `npx playwright install --with-deps --only-shell chromium`。还要跑完整 Web 测试时直接用 `npx playwright install --with-deps chromium webkit`，两套测试共用这次安装。

```bash
npm run test:architecture
npm run typecheck
npm run test:standalone
# 使用本机可丢弃的测试库，账号须有建库权限
DATABASE_URL=postgres://127.0.0.1:5432/reader_test npm test
npm run build -w @agidawn/web
node --test apps/web/tests/*.test.ts
npm run test:visual -w @agidawn/web
```

数据库测试会创建并清理克隆库，测试库名必须以 `_test` 或 `_ci` 结尾。自动测试使用本地假服务，运行前清除继承的真实服务凭据和出站代理，关闭外部推送。完整 Web 测试需要 Playwright Chromium、WebKit 和系统运行库。[桌面截图基准](docs/reader/visual-regression.md)以 Linux x64 和锁文件指定的 Chromium 为准。按改动选择检查，命令与隔离约定见 [AGENTS.md](AGENTS.md#运行与验证)。

[GitHub Check](.github/workflows/check.yml) 先运行无数据库的架构规范、迁移安全检查和类型检查。通过后，后端测试与空库 smoke 在同一个作业中执行，四个 Web 分片同时启动。`check` 要求前置检查、后端和每个 Web 分片全部成功，`docker` 独立验证 Compose 部署。

Web 分片共用完整文件列表，按文件分配。构建后可用 `node --test --test-concurrency=2 --test-shard=1/4 apps/web/tests/*.test.ts` 复现第一片，其他片将分子改为 2、3 或 4。第四片还运行桌面截图。新增用例时，耗时较长的场景按功能拆到独立的 `*.test.ts` 文件，避免集中在同一片。

### 阅读性能基准

另选本机无文章、可丢弃的测试库，按顺序生成 1 千、1 万和 5 万篇合成文章。基准使用独立克隆库，写入合成数据并建立阅读投影，需要额外磁盘空间和时间。只跑第一档可在 `--test` 后加 `--test-name-pattern='^1000 '`。

```bash
DATABASE_URL=postgres://127.0.0.1:5432/reader_benchmark_test \
  node --test-global-setup=tests/databases.ts --import ./tests/databases.ts --test tests/reader-benchmark.local.ts
```

各规模分别走列表首尾页、中英文组合关键词、正文引用、私人书库文字匹配、运行观察和离线导出。每项先预热一次，再测五次，逐次断言业务结果。输出中位耗时、最大耗时和进程累计峰值内存。在同一台机器、相同负载下比较前后版本。样本包含短正文和相邻文章链接，无真实模型、图片下载及浏览器渲染，不代表生产吞吐量。要测本机语义模型的检索质量，另见[书库研究](docs/reader/research.md)。
