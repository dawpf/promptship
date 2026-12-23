#!/usr/bin/env bash
# Run as an unprivileged user on the deployment host with the web service up.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
cleanup() {
  if [[ -s $tmp/nginx.pid ]]; then nginx -p "$tmp" -c nginx.conf -s quit; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
# A missing socket reproduces the refusal without stopping any real service.
# The real workbench on 3217 acts as the healthy peer for this private listener.
{
  echo "pid nginx.pid; error_log error.log; events {} http {"
  echo 'access_log off; client_body_temp_path body; proxy_temp_path proxy; fastcgi_temp_path fastcgi; uwsgi_temp_path uwsgi; scgi_temp_path scgi;'
  sed "s|127.0.0.1:3217|unix:$tmp/missing.sock|;s|127.0.0.1:3218|127.0.0.1:3217|" nginx-upstream.conf
  echo 'server { listen 127.0.0.1:13217; server_name kaduor.com www.kaduor.com;'
  cat nginx-workbench-path.conf
  echo '}'
  sed -e 's/listen 443 ssl;/listen 127.0.0.1:13217;/' -e '/listen .*\[::\]/d' -e '/^    ssl_/d' \
    -e 's/__PROMPTSHIP_DOMAIN__/apps.kaduor.com/g' nginx-apps-https.conf.template
  echo '}'
} > "$tmp/nginx.conf"
nginx -e stderr -p "$tmp" -c nginx.conf
probe() {
  local result
  result=$(curl --max-time 5 -sS -o /dev/null -w '%{response_code} %{redirect_url}' \
    -X "$1" -H "Host: $2" "http://127.0.0.1:13217$3")
  echo "$1 $2$3 -> $result"
  [[ $result == "$4 ${5:-}" ]]
}
probe GET kaduor.com /promptship 200
probe GET kaduor.com /promptship/healthz 200
probe GET www.kaduor.com /promptship 308 https://kaduor.com/promptship
probe GET apps.kaduor.com / 302 https://kaduor.com/promptship
probe GET apps.kaduor.com /promptship 302 https://kaduor.com/promptship
probe POST apps.kaduor.com / 404
probe GET apps.kaduor.com /promptship/api/projects 404
probe GET apps.kaduor.com /.well-known/promptship-ready 204
grep -q 'missing.sock' "$tmp/error.log"
