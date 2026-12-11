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
- 工作台和 APK 构建进程使用同一数据库与产物目录。工作台只需读取产物。构建进程单独运行 `npm run apk:worker`，配置 JDK 17、Android SDK Platform 35 和固定的签名密钥。APK 签名环境变量仅提供给构建进程。
- 产物站点保留访问时的 `Host`，向环回端口转发时添加内部 `/promptship` 前缀。代理丢弃发送到产物域名的 Cookie，应用自身也只在该域名开放预览和发布路由。
- 发布接口验证统一产物域名的 HTTPS 和路由后切换发布版本。所有产物共用该证书与 Nginx 路由。每个项目的公开 ID 由数据库一次性分配。

## 发布

在项目仓库执行下列命令。SSH 账号需要有权限操作 PromptShip 的发布目录和 systemd 服务。

```sh
bash deploy/deploy.sh SSH_HOST main
```

脚本归档指定提交，在操作机执行完整检查和构建，再将产物上传到服务器。激活脚本对 PromptShip 加锁，在新目录准备依赖并检查健康响应。同一健康版本可重复部署。首次部署健康后，执行 `systemctl enable promptship.service` 将服务加入开机启动。

当 `nginx-workbench-path.conf` 有改动时，同步到 PromptShip 专用的 Nginx include，保留原文件作为回退点。用 `nginx -t` 检查后平滑重载。工作台反代等待时间应覆盖服务端模型时限和版本保存。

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

部署失败的自动回退与手动回退均作用于 `promptship.service`。若需要撤回 Nginx 接入，只移除 PromptShip 的子路径配置和专属产物站点，检查语法后平滑重载。
