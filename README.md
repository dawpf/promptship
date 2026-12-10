# PromptShip

从自然语言生成可交互应用的工作台。当前版本提供 Next.js 基础站点和部署验证入口。

## 本地开发

使用 Node.js 24 和 npm。

```sh
nvm use
npm ci
npm run dev
```

打开 <http://localhost:3000>。提交前运行 `npm run check`，依次验证格式、ESLint、TypeScript、生产构建和 HTTP 冒烟测试。工程与 AI 编码约定见 [AGENTS.md](AGENTS.md)。

## 部署

- Ubuntu 上运行 Node.js 24、systemd 和 Nginx。PromptShip 使用 `/opt/promptship`、`promptship.service` 和 `127.0.0.1:3217`。
- 操作机从指定 Git 提交构建并测试。服务器在独立目录安装锁定的运行依赖，发布时切换 `current`。健康检查失败时恢复上一版本。
- 可访问性检查使用 `/` 和 `/healthz`。后者在服务可响应时返回 `{"service":"promptship","status":"ok"}`。

服务器准备、HTTPS 配置和回退命令见 [部署手册](deploy/README.md)。
