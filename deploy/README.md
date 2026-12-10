# PromptShip 部署与回退

## 首次准备

确认服务器为 Ubuntu，`/usr/local/bin/node` 为 Node.js 24，并有 npm、Nginx、systemd、curl 和 flock。确认 `127.0.0.1:3217` 可用，并记录共享服务器上现有应用的健康检查结果。

将 `promptship.service` 安装到 `/etc/systemd/system/`，执行 `systemctl daemon-reload`。应用绑定环回地址，由现有 Nginx 提供公网入口。

为 PromptShip 准备指向此服务器的专用域名。在两个 Nginx 模板中将 `__PROMPTSHIP_DOMAIN__` 替换为该域名。先将 HTTP 配置安装为 `/etc/nginx/conf.d/promptship-http.conf`，执行 `nginx -t` 后平滑重载。

使用 [lego 5 的官方发行版](https://github.com/go-acme/lego/releases) 并核对下载包校验和。将客户端安装在 `/opt/promptship/bin/lego`，用以下命令签发第一张证书，其中 `PROMPTSHIP_DOMAIN` 是已解析到本机的站点域名。

```sh
install -d -m 755 /var/lib/promptship/acme-http
install -d -m 700 /var/lib/promptship/acme
/opt/promptship/bin/lego run --accept-tos --account-id promptship \
  --domains "$PROMPTSHIP_DOMAIN" --path /var/lib/promptship/acme \
  --http --http.webroot /var/lib/promptship/acme-http --http-timeout 15
```

将 HTTPS 模板安装为 `/etc/nginx/conf.d/promptship-https.conf` 后，执行 `nginx -t` 并平滑重载。将 `reload-nginx.sh` 安装为 `/opt/promptship/bin/reload-nginx.sh`，将证书 service 和 timer 安装到 `/etc/systemd/system/`。在 `/etc/promptship/tls.env` 中写入 `PROMPTSHIP_DOMAIN=你的站点域名`，再执行 `systemctl daemon-reload` 和 `systemctl enable --now promptship-cert.timer`。证书续期时，钩子先检查 Nginx 配置，再平滑重载。

## 发布

在项目仓库执行下列命令。SSH 账号需要有权限操作 PromptShip 的发布目录和 systemd 服务。

```sh
bash deploy/deploy.sh SSH_HOST main
```

脚本归档指定提交，在操作机执行完整检查和构建，再将产物上传到服务器。激活脚本对 PromptShip 加锁，在新目录准备依赖并检查健康响应。同一健康版本可重复部署。首次部署健康后，执行 `systemctl enable promptship.service` 将服务加入开机启动。

验证时从服务器外访问站点，并确认 HTTPS 证书校验、首页和健康端点全部通过。

```sh
curl -fsS https://YOUR_PROMPTSHIP_DOMAIN/
curl -fsS https://YOUR_PROMPTSHIP_DOMAIN/healthz
```

平滑重载 Nginx 后再次请求共享服务器上其他项目的原健康地址，并与部署前的结果比较。

## 回退

选择 `/opt/promptship/releases/` 中已部署的提交 SHA。从本机将该 SHA 交给激活脚本，沿用相同的健康检查。

```sh
ssh SSH_HOST bash -s -- PREVIOUS_COMMIT < deploy/activate.sh
```

部署失败的自动回退与手动回退均作用于 `promptship.service`。若 Nginx 站点配置需要撤回，只撤回 `promptship-http.conf` 和 `promptship-https.conf`，检查语法后平滑重载。
