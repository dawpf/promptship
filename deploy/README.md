# PromptShip 部署与回退

## 首次准备

确认服务器为 Ubuntu，`/usr/local/bin/node` 为 Node.js 24，并有 npm、Nginx、systemd、curl 和 flock。确认 `127.0.0.1:3217` 可用，并记录共享服务器上现有应用的健康检查结果。

将 `promptship.service` 安装到 `/etc/systemd/system/`，执行 `systemctl daemon-reload`。应用绑定环回地址，由现有 Nginx 提供公网入口。

先按下节准备 `nginx-upstream.conf`。工作台复用 `kaduor.com` 的 HTTPS 证书。在其现有 HTTPS 站点块中包含 `nginx-workbench-path.conf`，只将 `/promptship` 及其子路径转给 PromptShip。保留同机项目已有的路径配置。

为 `apps.kaduor.com` 增加指向本机公网 IP 的 DNS A 记录。将 `nginx-http.conf.template` 和 `nginx-apps-https.conf.template` 中的 `__PROMPTSHIP_DOMAIN__` 替换为 `apps.kaduor.com`。先将 HTTP 配置安装为 `/etc/nginx/conf.d/promptship-apps-http.conf`，执行 `nginx -t` 后平滑重载。

使用 [lego 5 的官方发行版](https://github.com/go-acme/lego/releases) 并核对下载包校验和。将客户端安装在 `/opt/promptship/bin/lego`，用以下命令签发第一张证书，其中 `PROMPTSHIP_DOMAIN` 是已解析到本机的站点域名。

```sh
install -d -m 755 /var/lib/promptship/acme-http
install -d -m 700 /var/lib/promptship/acme
/opt/promptship/bin/lego run --accept-tos --account-id promptship \
  --domains "$PROMPTSHIP_DOMAIN" --path /var/lib/promptship/acme \
  --http --http.webroot /var/lib/promptship/acme-http --http-timeout 15
```

先按下节配置上游与备用服务。将 HTTPS 模板安装为 `/etc/nginx/conf.d/promptship-apps-https.conf` 后，执行 `nginx -t` 并平滑重载。将 `reload-nginx.sh` 安装为 `/opt/promptship/bin/reload-nginx.sh`，将证书 service 和 timer 安装到 `/etc/systemd/system/`。为产物域名启用一组独立的续期单元，将续期单元的 `EnvironmentFile` 指向仅包含 `PROMPTSHIP_DOMAIN=apps.kaduor.com` 的环境文件。证书续期时，钩子先检查 Nginx 配置，再平滑重载。

## 入口与发布切换

在上述 Nginx 模板生效前，将 `nginx-upstream.conf` 安装为 `/etc/nginx/conf.d/promptship-upstream.conf`。工作台和产物站点共用此上游。只在 PromptShip 的路径上把 www 入口归一到主域。直接打开产物域名的根路径、`/promptship` 或 `/promptship/` 时，GET 和 HEAD 跳转到工作台，不传递查询参数。其他路径仍执行原来的产物域名限制。

确认 3218 环回端口空闲，安装临时服务单元。主单元或附加组变化时同步更新备用单元。它只在切换期间运行，不设开机自启。

```sh
cd /etc/systemd/system
sed -e 's/--port 3217/--port 3218/' -e 's/Restart=on-failure/Restart=no/' \
  -e '/^Restart=no/a SuccessExitStatus=143' -e '/^\[Install\]/,$d' promptship.service > promptship-standby.service
install -d promptship-standby.service.d
for f in /etc/systemd/system/promptship.service.d/*.conf; do
  if test -f "$f"; then ln -sfn "$f" promptship-standby.service.d/; fi
done
systemctl daemon-reload
systemctl show promptship-standby -p SupplementaryGroups
```

在部署机以非特权账户运行 `bash deploy/test-entry.sh`，需要本机 3217 正常、13217 空闲。测试用独立 Nginx 配置模拟主上游拒接，验证备用路由、域名跳转及 API 隔离。备份原配置，核对仅有 PromptShip 上游和两个专用片段变动，执行 `nginx -t` 后平滑重载。回退时先恢复原工作台片段和产物站点，再移除新增的上游文件并重新检查和平滑重载。

激活脚本在切换前启动旧版备用进程并直连检查健康，失败则中止。Nginx 优先访问 3217，连接失败时尝试 3218，未开启非幂等请求重放。主进程健康或完成回退后停止备用服务。它覆盖发布时新连接的短暂空档，不能保护已中断的请求、主机宕机或外部网络。发布前仍要确认没有生成和打包任务，切换时从外部持续检查工作台及产物。首次安装没有旧版本可供备用。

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

当 `nginx-workbench-path.conf` 有改动时，同步到 PromptShip 专用的 Nginx include，保留原文件作为回退点。用 `nginx -t` 检查后平滑重载。工作台反代等待时间为 120 秒，生成请求同步等待模型与沙箱。

### 同步生成与旧版切换

工作台进程直接请求模型，通过独立 Rootless 构建服务获取 React 产物。部署时使用原有模型配置，保留数据库迁移 006 和 007，不回退数据库。同步请求的 `phase` 为空，已有触发器将调用计入 24 小时额度。历史异步任务和诊断记录随项目保留。

从异步版切换前核对 `generations` 中没有 pending 任务以及 `apk_builds` 中没有排队或打包中的任务。切换时激活脚本会停止旧的 `promptship-generation.service`。确认工作台健康且生成服务已停止后，禁用该服务的开机自启，保留旧单元供回退使用。如果回退到异步版，使用激活脚本恢复旧提交，再重新启用生成服务并核对状态。

迁移 `006_project_cleanup.sql` 新增 `model_calls` 和 `apk_cleanup`。迁移会从过去 24 小时的生成记录初始化匿名调用时间，同步版利用触发器记录新增生成，异步版在实际尝试时统一计数。发布时按上文重启 APK 服务，使它从新版本处理清理任务和过期计数。检查 `SELECT count(*), min(retry_at) FROM apk_cleanup` 和服务日志。清理失败时保留任务，一分钟后重试。回退前确认清理队列已清空，保留新增表和触发器。回退应用版本无法撤销已提交的永久删除。

迁移 `008_owner_quota.sql` 为 `model_calls` 新增可空的 `owner_hash`，同步生成触发器从项目读取归属。仅对过去 24 小时内调用时间与同步生成时间一一匹配的记录回填归属，其他旧记录随原清理流程过期。升级后按会话分别计数，回退应用时保留迁移，旧版仍按全站合计限流。

验证时从服务器外访问站点，并确认 HTTPS 证书校验、首页和健康端点全部通过。

```sh
curl -fsS https://kaduor.com/promptship
curl -fsS https://kaduor.com/promptship/healthz
curl -fsS -i https://apps.kaduor.com/.well-known/promptship-ready
```

平滑重载 Nginx 后再次请求共享服务器上其他项目的原健康地址，并与部署前的结果比较。

## 服务端构建沙箱

首次部署在支持用户命名空间、systemd 用户会话和 cgroup v2 的 Linux 主机准备独立账户。以下步骤适用于已验证的 Ubuntu 24.04。先核对同机服务、剩余内存、磁盘、子 UID/GID 分配以及调度中的构建。不要调整共享主机的全局内核参数或使用特权 Docker 套接字。检查包管理器安装计划，避免顺带升级或重启其他服务。

```sh
apt-get install --no-install-recommends --no-upgrade podman uidmap netavark
useradd -m -d /var/lib/promptship-builder -s /usr/sbin/nologin promptship-builder
groupadd --system promptship-build-client
grep '^promptship-builder:' /etc/subuid /etc/subgid
loginctl enable-linger promptship-builder
systemctl start "user@$(id -u promptship-builder).service"
```

核对两个子 ID 段独立、各有 65536 个 ID。无需开启 root Podman 服务。首次先在独立账户运行[隔离探针](../docs/SANDBOX.md)，确认 CPU、内存、进程数限制生效并实测工作负载，资源不足时停止接入。生产环境只使用 `deploy/deploy.sh` 从指定提交发布。迁移 009 追加构建表、重试时间和兼容旧记录的超时函数。激活脚本在切换网页前执行 `builder.sh`，由部署端准备锁定依赖的最小根文件系统，构建账户导入镜像，固定完整 ID，更新专属服务和工作台附加组，运行真实 React 导入探针。只在探针退出 0 且清理成功后切换。验证版本、真实生成及日志后检查 APK 服务也指向本次提交。旧镜像和旧发布目录作为回退点保留。

```sh
systemctl is-active promptship promptship-builder promptship-apk
readlink -f /opt/promptship/{current,builder/active}
curl -fsS 'https://kaduor.com/promptship/healthz?version=1'
journalctl -u promptship-builder --since '10 minutes ago' --no-pager
```

## 回退

选择 `/opt/promptship/releases/` 中已部署的提交 SHA。从本机将该 SHA 交给激活脚本，沿用相同的健康检查。

```sh
ssh SSH_HOST bash -s -- PREVIOUS_COMMIT < deploy/activate.sh
```

部署失败的自动回退与手动回退均处理工作台和生成服务。若需要撤回 Nginx 接入，只移除 PromptShip 的子路径配置和专属产物站点，检查语法后平滑重载。

回退到支持沙箱的提交时同时恢复对应构建镜像。回退至接入沙箱前的提交会恢复旧的构建权限，需先暂停新生成并明确评估风险。确认无构建后停用独立服务，保留迁移 009，按旧版本重启 APK 服务。不要删除已有版本或共享容器存储，不运行全局清理命令。
