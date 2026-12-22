# PromptShip 部署与回退

## 首次准备

确认服务器为 Ubuntu，`/usr/local/bin/node` 为 Node.js 24，并有 npm、Nginx、systemd、curl 和 flock。确认 `127.0.0.1:3217` 可用，并记录共享服务器上现有应用的健康检查结果。

将 `promptship.service` 安装到 `/etc/systemd/system/`，执行 `systemctl daemon-reload`。应用绑定环回地址，由现有 Nginx 提供公网入口。

工作台复用 `kaduor.com` 的 HTTPS 证书。在其现有 HTTPS 站点块中包含 `nginx-workbench-path.conf`，只将 `/promptship` 及其子路径转给 PromptShip。保留同机项目已有的路径配置。

为 `apps.kaduor.com` 增加指向本机公网 IP 的 DNS A 记录。将 `nginx-http.conf.template` 和 `nginx-apps-https.conf.template` 中的 `__PROMPTSHIP_DOMAIN__` 替换为 `apps.kaduor.com`。先将 HTTP 配置安装为 `/etc/nginx/conf.d/promptship-apps-http.conf`，执行 `nginx -t` 后平滑重载。

使用 [lego 5 的官方发行版](https://github.com/go-acme/lego/releases) 并核对下载包校验和。将客户端安装在 `/opt/promptship/bin/lego`，用以下命令签发第一张证书，其中 `PROMPTSHIP_DOMAIN` 是已解析到本机的站点域名。

```sh
install -d -m 755 /var/lib/promptship/acme-http
install -d -m 700 /var/lib/promptship/acme
/opt/promptship/bin/lego run --accept-tos --account-id promptship \
  --domains "$PROMPTSHIP_DOMAIN" --path /var/lib/promptship/acme \
  --http --http.webroot /var/lib/promptship/acme-http --http-timeout 15
```

将 HTTPS 模板安装为 `/etc/nginx/conf.d/promptship-apps-https.conf` 后，执行 `nginx -t` 并平滑重载。将 `reload-nginx.sh` 安装为 `/opt/promptship/bin/reload-nginx.sh`，将证书 service 和 timer 安装到 `/etc/systemd/system/`。为产物域名启用一组独立的续期单元，将续期单元的 `EnvironmentFile` 指向仅包含 `PROMPTSHIP_DOMAIN=apps.kaduor.com` 的环境文件。证书续期时，钩子先检查 Nginx 配置，再平滑重载。

## 工作台业务配置

- 在 `/etc/promptship/workbench.env` 设置专用 PostgreSQL 连接、`PROMPTSHIP_ORIGIN=https://kaduor.com`、`PROMPTSHIP_APPS_ORIGIN=https://apps.kaduor.com` 和 APK 产物目录。大模型接入使用 `PROMPTSHIP_MODEL_API_KEY` 和 `PROMPTSHIP_MODEL_ID`。将该文件的权限限制为部署管理员可读写。生产数据库应独立于同机其他项目。激活脚本读取该环境文件，先应用数据库迁移，再切换版本。
- 工作台和 APK 构建进程使用同一数据库与产物目录。APK 在独立服务中串行构建，工作台在版本就绪后提供下载。
- 产物站点保留访问时的 `Host`，向环回端口转发时添加内部 `/promptship` 前缀。代理丢弃发送到产物域名的 Cookie，应用自身也只在该域名开放预览和发布路由。
- 发布接口验证统一产物域名的 HTTPS 和路由后切换发布版本。所有产物共用该证书与 Nginx 路由。每个项目的公开 ID 由数据库一次性分配。

## 启用 Android APK

1. 在 `/opt/promptship/android-tools/jdk` 准备 JDK 17，在 `/opt/promptship/android-tools/sdk` 准备 Android SDK Platform 35 及 Build Tools 34.0.0。启用入口前，按构建服务的资源上限验证一次完整构建。若服务器无法下载 Gradle 发行包，可在操作机下载，按 `android/gradle/wrapper/gradle-wrapper.properties` 的 SHA-256 校验后放入构建用户的 Wrapper 缓存。
2. 创建系统组 `promptship-apk-artifacts`，将 `/var/lib/promptship/artifacts` 设为 root 所有、该组可读写的 setgid 目录（权限 `2770`）。将 `promptship-apk-artifacts.conf` 安装到 `/etc/systemd/system/promptship.service.d/`。工作台通过此组只读下载产物。
3. 将生产 PKCS#12 签名保存为 `/etc/promptship/apk-signing.p12`。在 `/etc/promptship/apk-worker.env` 填写工作台使用的 `DATABASE_URL`，以及签名别名、密钥库密码和私钥密码。两个文件都由 root 持有，权限为 `0600`。保留受控备份并沿用同一签名，安卓方可覆盖升级。
4. 安装 `promptship-apk.service`，执行 `systemctl daemon-reload` 和 `systemctl enable --now promptship-apk.service`。确认构建进程健康后，将工作台环境中的 `PROMPTSHIP_APK_DIR` 设为 `/var/lib/promptship/artifacts`，重启工作台。验证指定版本能从排队进入就绪、下载可验签，并与该版本预览核对内嵌网页。

构建服务有独立的 CPU 和内存上限。更新构建进程时，先让进行中的打包任务结束，再重启 `promptship-apk.service` 读取当前版本。临时关闭线上打包入口时，移除工作台的 `PROMPTSHIP_APK_DIR` 并重启工作台。

## 发布

在项目仓库执行下列命令。SSH 账号需要有权限操作 PromptShip 的发布目录和 systemd 服务。

```sh
bash deploy/deploy.sh SSH_HOST main
```

脚本归档指定提交，在操作机执行完整检查和构建，再将产物上传到服务器。激活脚本对 PromptShip 加锁，在新目录准备依赖并检查健康响应。同一健康版本可重复部署。首次部署健康后，执行 `systemctl enable promptship.service` 将服务加入开机启动。

当 `nginx-workbench-path.conf` 有改动时，同步到 PromptShip 专用的 Nginx include，保留原文件作为回退点。用 `nginx -t` 检查后平滑重载。工作台反代等待时间为 120 秒，生成请求入队即返回 HTTP 202。

### 后台生成

首次部署前将 `deploy/promptship-generation.service` 安装到 `/etc/systemd/system/`，执行 `systemctl daemon-reload` 和 `systemctl enable promptship-generation.service`。激活脚本先应用迁移 007，再启动生成服务并等待数据库与模型配置检查通过，最后重启工作台。服务读取工作台环境文件，无需 APK 签名权限。只启动一个服务实例，最多并行处理两个任务。任务租约 12 秒，每 2 秒续租。发版时等待当前调用结束，异常退出由 systemd 拉起，过期租约自动接续。

在 `/opt/promptship/current` 执行 `/usr/local/bin/node --env-file=/etc/promptship/workbench.env scripts/generation-stats.mjs` 核对最近 24 小时首轮和最终成功率、恢复数、耗时、调用数和模型返回的用量。追加任务 UUID 查看各次调用。统计排除已删除项目，重复提交按同项目同基线同需求失败后 10 分钟内再提交估算。上游用量可能缺失或包含幂等重放，实际费用以账单为准。用 `journalctl -u promptship-generation.service` 核对启动和脱敏的校验错误。

发布包包含 `scripts/check-project.mjs`，TypeScript、React 类型声明由根锁文件作为运行依赖安装，与下载模板保持一致。生成服务串行启动限时、限堆的检查子进程，不向其传递凭据。该进程只从标准输入读取当前项目，解析固定类型声明，不安装应用依赖、不运行应用。校验统计按任务、失败阶段去重，`validation_infra` 表示检查环境异常。风险可用 `journalctl -u promptship-generation.service --since '24 hours ago' -g 'PromptShip logic risk'` 查询。不要在日志中输出纠错上下文或源码。

回退同步版本前先确认无待处理任务。用当前激活脚本回退，保留迁移 007。脚本停止与旧版不匹配的生成服务，旧版提交依旧由触发器计数。旧版未完成任务沿用两分钟时限，后台不会重复执行。

迁移 `006_project_cleanup.sql` 新增 `model_calls` 和 `apk_cleanup`。迁移会从过去 24 小时的生成记录初始化匿名调用时间，同步版利用触发器记录新增生成，异步版在实际尝试时统一计数。发布时按上文重启 APK 服务，使它从新版本处理清理任务和过期计数。检查 `SELECT count(*), min(retry_at) FROM apk_cleanup` 和服务日志。清理失败时保留任务，一分钟后重试。回退前确认清理队列已清空，保留新增表和触发器。回退应用版本无法撤销已提交的永久删除。

验证时从服务器外访问站点，并确认 HTTPS 证书校验、首页和健康端点全部通过。

```sh
curl -fsS https://kaduor.com/promptship
curl -fsS https://kaduor.com/promptship/healthz
curl -fsS -i https://apps.kaduor.com/.well-known/promptship-ready
```

平滑重载 Nginx 后再次请求共享服务器上其他项目的原健康地址，并与部署前的结果比较。

## 回退

选择 `/opt/promptship/releases/` 中已部署的提交 SHA。从本机将该 SHA 交给激活脚本，沿用相同的健康检查。

```sh
ssh SSH_HOST bash -s -- PREVIOUS_COMMIT < deploy/activate.sh
```

部署失败的自动回退与手动回退均处理工作台和生成服务。若需要撤回 Nginx 接入，只移除 PromptShip 的子路径配置和专属产物站点，检查语法后平滑重载。
