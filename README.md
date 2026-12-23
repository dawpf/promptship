# PromptShip

从自然语言生成可交互应用的工作台。每次成功生成保存为一个版本，可以在工作台预览、发布为独立网页或导出 Android APK。首版范围与验收流程见 [产品文档](docs/PRODUCT.md)。

选中 React 版本后可下载源码 ZIP。解压后使用 Node.js 24 运行 `npm ci`，再执行 `npm run dev` 本地开发或执行 `npm run build` 生成 `dist/`。网页预览和发布加载对应版本的构建产物。

## 本地开发

准备 Node.js 24、npm 和一个专用 PostgreSQL 数据库。生成还需要独立的 Linux Rootless Podman 构建服务，详见[调用链、部署和验收](docs/SANDBOX.md)。本地可用 `PROMPTSHIP_BUILD_SOCKET` 指向受控的 Unix 套接字。没有沙箱时新构建失败，历史版本仍可访问。首次启动时复制环境变量模板，填写数据库连接和大模型接入配置。

```sh
nvm use
npm ci
cp .env.example .env.local
npm run db:migrate
npm run dev
```

打开 <http://localhost:3000/promptship>。匿名项目通过当前浏览器的会话恢复。独立发布需要配置 `PROMPTSHIP_APPS_ORIGIN` 和对应的反向代理，集成测试会启动一个本地代理验证发布流程。

大模型接入在工作台服务端完成。将 API Key 和可调用的模型 ID 分别填入本地 `.env.local` 的 `PROMPTSHIP_MODEL_API_KEY` 和 `PROMPTSHIP_MODEL_ID`。Key 仅供服务端使用。可在工作台输入一个小工具或单页网站需求，验证生成、预览和版本保存。

测试 APK 打包时，安装 JDK 17 和 Android SDK Platform 35，设置 `JAVA_HOME`、`ANDROID_HOME`，并将 `PROMPTSHIP_APK_DIR` 配置为一个绝对路径。单独运行 `npm run apk:worker`。本地可以用调试签名验证，生产构建需为工作进程配置四个签名变量，并保留同一签名密钥供后续版本升级。

## 验证

- `npm run check` 检查格式、ESLint、TypeScript、生产构建和 HTTP 冒烟测试。
- 每次使用全新的独立测试数据库运行迁移，避免重复运行耗尽 24 小时调用额度。构建后执行 `npx playwright install chromium`，设置 `PROMPTSHIP_TEST_DATABASE_URL` 并运行 `npm run test:workbench`。如使用已配置 Rootless Podman 的独立 Linux 测试账户，可改用 `bash sandbox/ci.sh` 一并构建镜像、运行隔离探针、拉起测试服务并执行该集成测试。测试使用固定模型响应验证数据库、单次生成和失败后手动重试、版本、发布、项目搜索和永久删除，以及 Chromium 中的多标签页与预览刷新恢复。
- 复测真实模型生成的两个产物时运行 `npm run test:generated -- GAME_PREVIEW_URL CHECKLIST_PREVIEW_URL`。2048 棋盘使用 `#board` 下的 `data-cell="0"` 到 `data-cell="15"` 及 `data-value`，状态以 `promptship.2048.state` 存储数字矩阵 `grid` 和分数。任务清单使用 `#add-form`、`#task-input`、`#task-list` 和以任务文字为可访问名称的复选框。
- [星轨 2048 同版本验收](docs/2048/README.md)包含实测记录。运行 `node scripts/test-game-release.mjs docs/2048/receipt.json coverage/game` 复测预览及发布页面的资源摘要、开局、方向键、合并、计分、撤销、重开与终局恢复。录制时加 `RECORD_VIDEO=1`，在动作之间放慢操作以便观看。该样例以「游戏结束」提示终局，支持恢复满盘存档。
- 按[组合验收场景](docs/PRODUCT.md#组合操作回归)使用独立样例执行 `npm run test:records -- budget=预览地址 task=预览地址 stock=预览地址 order=预览地址 cart=预览地址 contact=预览地址 board=预览地址`，可传其中一项。使用 Chromium 独立上下文复测桌面和手机宽度。下列控件约定只用于样例提示词。各行用 `.record`，全量汇总仅显示数值 `#total`，刷新保留数据。新增用 `#name`、`#add`，行内编辑、删除用 `.edit`、`.remove`，编辑时用 `#draft`、`#save`、`#cancel`，删除不弹窗。
  - budget 用 `#amount`、`#category`、`#filter`，分类为餐饮和交通。task 用 `.done` 和 `#filter`，筛选全部、已完成或未完成。stock 用 `#amount`、`#search`、`#sort` 升序。contact 用 `#phone`、`#search`。board 由 `.move` 在 `#todo` 和 `#done` 间移动。
  - order 用六条待处理订单 A01 至 A06，每页三条，`#prev`、`#next`、`.pick`、`#batch` 批量改为已完成。cart 用 `#tea`、`#sugar` 添加茶和糖，单价分别为 10 和 20，行内用 `.qty`、`.plus`、`.minus`。
- 如需连同 APK 一起验证，启动指向测试数据库的构建进程，将 `PROMPTSHIP_TEST_APK_DIR` 设为与构建进程一致的产物目录。测试会对比 APK 内嵌的网页与所选预览版本。

工程与 AI 编码约定见 [AGENTS.md](AGENTS.md)。

## 部署

- Ubuntu 上运行 Node.js 24、systemd 和 Nginx。PromptShip 使用 `/opt/promptship`、`promptship.service` 和 `127.0.0.1:3217`。
- 操作机从指定 Git 提交构建并测试。服务器在独立目录安装锁定的运行依赖，发布时切换 `current`。健康检查失败时恢复上一版本。
- 工作台使用 `/promptship`，其健康检查地址为 `/promptship/healthz`。应用与预览共用独立的 HTTPS 域名。发布前可先验证数据库和域名，实际模型生成及 APK 构建需要各自的服务端配置。

服务器准备、HTTPS 配置和回退命令见 [部署手册](deploy/README.md)。
