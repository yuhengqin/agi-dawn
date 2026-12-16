# 架构治理

调查起点为 `431ebcb`。业务契约和部署约束沿用[架构说明](architecture.md)与[部署说明](deploy.md)。下表用于定位改动所有者，路径相对于仓库根目录。

## 依赖与状态所有权

```mermaid
flowchart TD
    web[Web SSR 与浏览器] -->|HTTP| api[Fastify API]
    api --> publication[publication 公开读取]
    api --> admin[后台操作与认证]
    admin --> publication
    worker[worker 与 pg-boss] --> content[sources / content]
    content --> projection[publication 投影写入]
    content -->|同事务事件| hooks[backend/modules]
    api --> assembly[site/modules/server]
    worker --> assembly
    assembly --> reader[reader 服务端扩展]
    hooks -->|已装配的处理函数| reader
    reader --> receipts[providers/receipts]
    web --> webassembly[site/modules/web]
    webassembly --> pages[reader 页面与文章工具]
```

| 概念与持久状态 | 权威位置 | 改动时核对 |
| --- | --- | --- |
| 来源、目录、品牌 | `industry/` 提供来源和主题初始项，运行时由 PG 中的来源、类别和主题目录负责，`site/site.ts` 提供展示配置 | seed 只补缺失，后台编辑受版本与审计保护 |
| 来源身份、发布时间、原文与修订 | `backend/src/sources/` 获取候选，`content/materials.ts` 持久化，`content/extract.ts` 按预期修订写回 | 采集与 ingest 汇入同一入口，原文及来源保留 |
| 人工决定、公开投影、全文和检索 | `editorial_overrides` 保存决定，`publication/publish.ts` 更新 publications、pool_search，`publication/` 在读取时应用可见性与许可 | API、SEO、资源、搜索、有效译文。搜索还支持存量纯文本 |
| 标题摘要与正文翻译 | `modules/reader/translation/` 持有译文、资格和对应原文，`providers/receipts.ts` 记录预算与收费结果 | 新文章全文资格、存量元信息、旧请求结果、修订和 HTML 匹配 |
| 私人状态、整篇笔记、划线、位置、视图 | `modules/reader/` 中相应服务与模块表，`contracts.ts` 描述 HTTP 载荷，`client.ts` 管理私人请求与失效代次 | adminHandler、CSRF、迟到结果、草稿、快照身份、乐观并发 |
| 档案及备份 | `reader/archive/` 保存不可变表示与哈希文件，`backend/src/operations/backup.ts` 发布完整备份组 | 数据库和资源同组恢复，导出排除私人笔记 |
| 任务、重试与观察 | `backend/src/jobs/` 与 worker 排程使用 pg-boss，`job_runs` 记录运行，`settings` 保存心跳等运维状态 | 付费结果未知时经回执恢复，告警读取实际任务和上传状态 |
| 页面数据与视觉 | 公开查询与分页契约在 `packages/contracts/src/site.ts`，已提交筛选在 URL，`apps/web/app/app.css` 提供视觉变量，`lib/local-state.ts` 保存浏览器偏好 | 公开分页与书库游标各自保持历史导航，公开页通过 HTTP 取数 |
| 运行配置和工具 | `packages/backend/src/config.ts` 和各进程入口读取环境，`.env.example` 列模板，根 package.json 定义 npm workspaces 和脚本，package-lock.json 锁定依赖解析 | API、worker、Web 的凭据和权限不同，测试使用独立库与假服务 |

表中 `backend/src/` 指 `packages/backend/src/`。模块地址、服务端和 Web 的三个装配入口分别在 `site/modules/` 下。类型检查、静态架构检查、隔离 PostgreSQL 回归、Web 构建和桌面浏览器测试的入口见 [AGENTS.md](../AGENTS.md#运行与验证)。

在已安装依赖的工作区运行 `node scripts/source-graph.ts` 可输出按源文件索引的 JSON 图。每条边记录原始说明符、是否延迟加载和工作区内的实际目标。覆盖 apps、packages、modules、site、industry 与 scripts 的 TS、TSX、JS 和 MJS 源码，包括静态重导出、字面量动态导入与当前使用的相对路径 Vite glob。纯类型、测试文件、生成产物和运行时计算的目标不计入这张运行时源码图。路由清单和进程间连接见上图及模块装配说明。

## 十二个检查范围

| 范围 | 调查结果与负责位置 | 可复核证据 |
| --- | --- | --- |
| UI 组件与设计规范 | Web 与 reader 页面使用同一 CSS 变量和阅读偏好。模块路由及样式已进入架构检查，旧字号值仍可打开 | `apps/web/app/app.css`、`tests/local-font.standalone.test.ts`、`apps/web/tests/reader-public.test.ts` |
| 业务逻辑与领域模型 | 原文修订、人工决定与公开投影分别有独立写入时机。后台、书库及维护脚本已共用人工编辑事务 | `content/materials.ts`、`operations/editorial.ts`、`publication/publish.ts`、`tests/category-corrections.test.ts` |
| API 与数据契约 | HTTP 结构在 contracts 与 reader 的 contracts，数据库查询留在服务端。公开资源另查当前快照和实时许可 | `packages/contracts/src/site.ts`、`modules/reader/contracts.ts`、`tests/publication.test.ts`、`modules/reader/tests/assets.test.ts` |
| 状态管理与数据流 | 书库 URL 持有已提交筛选，保存视图使用同一持久化条件。私人草稿、服务端版本号与本文提到的会话代次各有不同生命周期 | `modules/reader/views.ts`、`modules/reader/client.ts`、`apps/web/tests/reader-private.test.ts` |
| 数据访问与缓存 | 原文表示仅选择参与哈希的列，快照历史一次查询。公开页面的 no-store 与带内容哈希的静态构建资源有不同撤回要求 | `content/capture.ts`、`modules/reader/archive/snapshots.ts`、`tests/public-cache.test.ts`、`apps/web/tests/cache.test.ts` |
| 配置与环境变量 | 部署设置由模板及各进程读取，分组凭据由后端加载。初始化模板、运行时编辑和测试覆盖各有所有者 | `.env.example`、`packages/backend/src/config.ts`、`docs/customize.md`、`tests/architecture.standalone.test.ts` |
| 错误处理与重试 | 普通排队任务由 pg-boss 恢复。付费调用的重试需要核对回执及预算；通用网络重试会重复计费。HTTP 层把领域错误转换成面向调用者的状态码 | `providers/receipts.ts`、`apps/api/src/http/site-handler.ts`、`tests/receipts.test.ts`、`tests/queue-recovery.test.ts` |
| 日志与可观测性 | API 日志保留请求故障位置，数据库诊断经脱敏。worker 心跳、审计记录和运维状态报告各回答不同问题。状态报告现按同库完整组识别最近备份 | `lib/log-error.ts`、`operations/heartbeat.ts`、`scripts/reader-status.ts`、`tests/api-error-logging.test.ts` |
| 权限与身份认证 | API 的 adminHandler 在加载私人资料前校验会话，写入另验 CSRF。公开页面只需要匿名可调用的会话探测，来源全文授权由公开读取负责 | `apps/api/src/routes/admin-auth.ts`、`publication/access.ts`、`modules/reader/tests/privacy.test.ts` |
| 命名、目录和模块边界 | API 包装器、原文捕获、reader 快照捕获原有三个导入环已拆除；核心经注入的钩子扩展。核心接口不导入已装配 reader 的实现 | `packages/backend/src/modules.ts`、`site/modules/`、`scripts/source-graph.ts`、`tests/source-graph.standalone.test.ts` |
| 公共基础设施 | 日期与日历转换由 contracts/time 持有，后台文件响应通过模块装配注入。备份轮转和状态报告共享清单格式与文件组识别 | `packages/contracts/src/time.ts`、`apps/api/src/routes/static.ts`、`operations/backup-groups.ts`、`tests/backup.test.ts` |
| 测试、构建与开发工具链 | 根 npm workspaces＋Node 24 直接运行服务端 TS；PostgreSQL 17、pg-boss 保存任务，Readability、Cheerio 及 curl_cffi 处理不同输入。Web 用 React Router、Vite、Tailwind 构建，Playwright 运行桌面验收。Compose 和本机 systemd 共享 worker 排空约束 | 根 `package.json`、`packages/backend/package.json`、`apps/web/package.json`、`deploy/`、`.github/workflows/check.yml` |

上表省略根目录的后端路径均相对于 `packages/backend/src/`。工作区之间的依赖声明见各包的 `package.json`。例如 contracts 声明依赖 site 与 industry，具体运行时导入可在源码图中复查。数据库迁移按完整文件名记账，变更安全检查由 `scripts/check-migrations.ts` 执行；持久数据归属和恢复步骤见[迁移约定](architecture.md#数据库迁移)及[成组恢复](reader/backup-restore.md)。

## 决策记录与进度

| 批次 | 选择及理由 | 验证 |
| --- | --- | --- |
| 工作区基线 | 移除来自其他项目的 pnpm、Electron、端口与进程恢复说明，让 Git 规则、安装与服务各自引用其现有文档。复用 npm 锁文件和每工作区依赖入口 | 独立目录离线安装、类型检查和 Web 构建；文档链接与 diff 检查 |
| 消除运行时循环 | HTTP 包装器归 API 的 http 层；原文捕获查询归 content/capture；reader 的快照捕获与队列归 archive/capture，快照查询可独立读取。三个原调用环的消费者均已切换。直接声明使用锁文件里已有的 Rolldown 解析器 | 源码图无环、类型检查、API 日志与公开读取、原文修订、私人状态、快照、译文、归档及导出集成回归 |
| 全文许可 | `publication/access.ts` 拥有公共联接、元信息可见性和正文许可。SQL 直接返回 `body_allowed`，展示层、搜索、图片和翻译消费同一许可条件。资源仍按当前原文来源判定，搜索按投影来源判定 | 类型检查、公开读取与许可撤回、检索、主题、归档和翻译共 61 项集成测试通过 |
| worker 停止 | 本机 systemd 采用 mixed 模式，先通知 worker 主进程，由它等待 pg-boss 和子进程完成。部署契约测试对照 Compose 的宽限期和队列等待上限 | 临时 unit 通过 systemd 校验；隔离库中的真实 pg_dump、tar 停止与恢复测试通过 |
| 阅读端边界 | 从 Web 入口和模块声明的路由沿运行时依赖查找页面及客户端助手，样式检查覆盖模块 CSS。字号滑块采用已有的全圆角值；首屏测试按当前 CSS 属性验证旧字号及数值字号 | 架构检查、首屏脚本用例、Web 构建、Chromium 与 WebKit 的鼠标键盘调整、跨标签同步、重置回归 |
| 人工编辑 | `operations/editorial.ts` 为人工可见性、字段校正和 SEO 决定提供事务命令，后台、reader 分类与一次性维护脚本直接调用。架构检查限定 editorial_overrides 的写入所有者并检查模块对后台层的依赖 | 类型检查、版本冲突、事务审计回滚、单篇与批量分类、公开读取回归 |
| 常用视图 | 客户端与服务端都按 reader 契约中的 `savedViewFilters` 保存已应用的条件。保留非默认排序，省略游标、默认项和无日期范围的日期依据。服务端单独负责输入校验 | 类型检查、私人 API 回归、Web 构建与 8 项保存视图浏览器测试 |
| 备份组 | 创建、轮转和状态报告共享 v1 清单定义及实际数据库名匹配。完整组必须有对应名称和长度的 dump 与 tar；异常组留在原处供核对。轮转保留按落盘时间排序，报告显示最近备份时间 | 同前缀异库、截断文件及损坏清单先复现后修复；隔离库 15 项备份、恢复与状态测试通过 |
| 原文表示与快照 | 公开详情、原文存储与书库检索共用表示映射。明确选择身份字段，去掉随正文搬运的采集原始数据。历史列表单次查询，当前版本按完整表示哈希直接读取 | 类型检查以及快照、图片、权限、翻译、导出、状态和历史列表等 78 项集成回归 |
| 测试隔离 | 后端预加载依据部署模板清除服务配置并关闭外部动作，测试文件各自拥有数据目录。Web 夹具只给进程传入运行必需项。修齐 5 个可选配置的模板，并把字面量凭据读取纳入已有双向检查 | 用合成的部署参数验证测试启动值、服务端口和目录。独立测试、隔离库完整回归、桌面浏览器与类型检查通过 |
| 依赖识别 | 源码层级规则和运行时图共用 AST 访问器。分层检查包含类型引用以及能确定的计算路径前缀，环检查只采用可解析的运行时目标。移除已不存在的时区例外和旧公开规则的豁免路径 | 类型查询、字符串伪导入、动态前缀、Vite glob 及跨层约束均有自动检查 |

## 优化任务池

| 范围 | 已定位的差异与下一项验收 |
| --- | --- |
| 原文事务钩子（待确认） | 已跟踪创建、修订、同文展示更新和重提取。部分路径先捕获、再更新投影并再次捕获。reader 按哈希去重，服务端扩展能在同事务内观察投影以及回调顺序。若规定每次仅通知最终表示，需要确定现有扩展契约和首次发布时机 |
| 私人会话（保留分工） | 后台 `/api/admin/me` 的 401 需要卸载私人页面并跳转；公开文章的 `/api/auth/session` 允许匿名，私人请求用会话代次拒绝迟到结果。批量笔记导出在提交退出时取消。单篇工具还能保有未保存的草稿；统一这两个时点前需决定用户取消离开时，是否仍要作废当次下载，并验证草稿和迟到响应 |
| 存量全文与译文（待确认） | 当前快照资源依据原文来源及快照版本；旧文章的纯文本搜索使用投影来源与已有文本。历史译文标题清理为空时，列表与搜索亦有不同的回退路径。更改前分别确认应显示及可检索哪些内容，用旧数据夹具覆盖许可撤回与空译名 |
| 质量字段（保留兼容） | 已发布迁移 `0090_reader_body_quality.sql` 没有限定 ready/partial 枚举。公开读取对其他值沿用默认展示，归档继续按实际值算哈希。未检查真实库存量；若要统一无效值，须先核对存量、既有哈希及引用它们的资源和阅读位置 |

## 本轮验收

代码基线为 `431ebcb`，最后一批代码为 `fc4d1bd`。在隔离工作区执行 `git log --reverse --oneline 431ebcb..fc4d1bd` 可按上表顺序定位 11 个独立提交。最后的验收文档另行提交。后续若改变钩子语义、全文展示范围或存量哈希，应重新核对上面的任务池。

| 本地验证 | 实际结果 |
| --- | --- |
| 源码图与边界 | 312 个第一方源码文件、1,046 条解析到本库的运行时导入边，检测到 0 个环 |
| 类型、构建、迁移 | `npm run typecheck`、Web 生产构建、`node scripts/check-migrations.ts --base 431ebcb` 通过 |
| 后端与模块 | 临时 PostgreSQL 17 中 `npm test` 770/770 通过。无数据库入口单独运行 352/352 通过，该集合也包含于前者 |
| 桌面 Web | 对生产构建以 `node --test --test-concurrency=1 apps/web/tests/*.test.ts` 运行 182/182 通过。此前两次并发全量运行各有一项 WebKit 失败，分别为对话框超时与页面导航内部错误；串行全量通过，未定位并发失败根因 |
| 集成冒烟 | 独立测试库和资源目录，API 与 Web 均绑定临时回环端口，36/36 通过。覆盖公开页面与 API、跳转、退休地址及匿名访问私人接口 |

上述结果来自本机隔离运行。现有本机服务的 unit 升级、真实来源采集和公网发布属于独立部署动作。
