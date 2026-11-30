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

## 优化任务池

| 范围 | 已定位的差异与下一项验收 |
| --- | --- |
| 原文事务钩子（待确认） | 已跟踪创建、修订、同文展示更新和重提取。部分路径先捕获、再更新投影并再次捕获。reader 按哈希去重，服务端扩展能在同事务内观察投影以及回调顺序。若规定每次仅通知最终表示，需要确定现有扩展契约和首次发布时机 |
| 私人会话（保留分工） | 后台 `/api/admin/me` 的 401 需要卸载私人页面并跳转；公开文章的 `/api/auth/session` 允许匿名，私人请求用会话代次拒绝迟到结果。共用焦点事件不足以支持合并这些入口。后台主动退出提交与服务端确认之间，单篇与批量导出的取消时点仍有差异 |
| 测试环境 | preload 覆盖凭据目录，部分环境变量仍可继承。确认本地 stub 与禁用外部操作的初始状态 |
| 待确认的语义 | 当前快照资源与旧文章纯文本搜索有不同的全文前提；历史译文标题清理为空时列表与搜索可能不同。需要先确定产品预期，再改变读取范围 |

每批在同一行或对应决策中更新实际结果。历史验收文档保留原时点记录。
