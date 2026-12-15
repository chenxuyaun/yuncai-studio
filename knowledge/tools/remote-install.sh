#!/usr/bin/env bash
# yuncai-knowledge 服务器端安装（由本地 deploy.mjs 经 ssh 调起；不要手工跑半截）。
# 前置：/tmp/yuncai-knowledge-stage/ 已就位（docs/ wiki/ meta/ corpus/ service/）。
set -euo pipefail

WEBROOT=/var/www/openmuse/assets/resources
APPDIR=/opt/yuncai-knowledge
STAGE=/tmp/yuncai-knowledge-stage
SERVICE_NAME=yuncai-knowledge
NODE22="$(ls -d "$HOME"/.nvm/versions/node/v22*/bin 2>/dev/null | sort -V | tail -1)"
if [ -z "$NODE22" ] || [ ! -x "$NODE22/node" ]; then
  echo "FAIL: 没找到 nvm node v22" >&2
  exit 1
fi
echo "node22 = $NODE22/node ($("$NODE22/node" -v))"

# ── 1. web 根：docs / wiki / meta（root 属主，manifest 清单清理）─────────
sudo -n mkdir -p "$WEBROOT/docs" "$WEBROOT/wiki" "$WEBROOT/meta"
sudo -n cp "$STAGE"/docs/*.md "$WEBROOT/docs/"
sudo -n cp "$STAGE"/wiki/*.md "$WEBROOT/wiki/"
sudo -n cp "$STAGE"/meta/health.json "$WEBROOT/meta/health.json"
# 清理：服务器上不在 git 清单里的 md 一律移除（清单即真相）。
for f in $(cd "$WEBROOT/docs" && ls *.md 2>/dev/null); do
  grep -qxF "$f" "$STAGE/manifest-docs.txt" || { echo "  移除多余 docs/$f"; sudo -n rm -f "$WEBROOT/docs/$f"; }
done
for f in $(cd "$WEBROOT/wiki" && ls *.md 2>/dev/null); do
  grep -qxF "$f" "$STAGE/manifest-wiki.txt" || { echo "  移除多余 wiki/$f"; sudo -n rm -f "$WEBROOT/wiki/$f"; }
done
sudo -n chmod 644 "$WEBROOT"/docs/*.md "$WEBROOT"/wiki/*.md "$WEBROOT"/meta/health.json
echo "web 根就绪：$(ls "$WEBROOT/docs" | wc -l) docs / $(ls "$WEBROOT/wiki" | wc -l) wiki"

# ── 1b. index.json 并入 wiki 条目（幂等：先移除旧 wiki 条目再按模板合成）────
# 桌面端「项目文档」页清单来自这个索引；wiki 页不进索引就永远显示不出来。
NODE_BIN="$NODE22/node"
sudo -n cp "$WEBROOT/index.json" "$WEBROOT/index.json.bak-knowledge"
sudo -n cp "$WEBROOT/index.json" /tmp/index-knowledge-work.json
sudo -n chown ubuntu:ubuntu /tmp/index-knowledge-work.json
"$NODE_BIN" - <<'NODE_SCRIPT'
const fs = require("fs");
const path = "/tmp/index-knowledge-work.json";
const list = JSON.parse(fs.readFileSync(path, "utf8"));
const withoutWiki = list.filter((e) => !(e.kind === "doc" && String(e.id).startsWith("DOC-WIKI-")));
const wikiFiles = fs.readdirSync("/tmp/yuncai-knowledge-stage/wiki").filter((f) => f.toLowerCase().endsWith(".md"));
const maxMtime = Math.max(
  0,
  ...withoutWiki.filter((e) => e.kind === "doc").map((e) => Number(e.mtime) || 0),
);
const entries = wikiFiles.map((file, index) => {
  const stem = file.replace(/\.md$/i, "");
  const stat = fs.statSync(`/tmp/yuncai-knowledge-stage/wiki/${file}`);
  const body = fs.readFileSync(`/tmp/yuncai-knowledge-stage/wiki/${file}`, "utf8");
  const firstHeading = /^#\s+(.+)$/m.exec(body);
  return {
    id: `DOC-WIKI-${stem}`,
    title: `项目文档 · ${firstHeading ? firstHeading[1] : stem}`,
    cat: "项目文档",
    kind: "doc",
    thumb: `/resources/wiki/${file}`,
    full: `/resources/wiki/${file}`,
    bytes: Buffer.byteLength(body),
    mtime: Math.floor(stat.mtimeMs / 1000) || maxMtime,
    bodyLength: body.replace(/\r\n/g, "\n").length,
  };
});
// 保持 doc 组在前段顺序（插在最后一个 DOC- 条目之后）。
const lastDocIdx = withoutWiki.reduce((acc, e, i) => (e.kind === "doc" ? i : acc), -1);
const next = [...withoutWiki.slice(0, lastDocIdx + 1), ...entries, ...withoutWiki.slice(lastDocIdx + 1)];
fs.writeFileSync(path, JSON.stringify(next));
console.log(`index.json: +${entries.length} wiki entries (total ${next.length})`);
NODE_SCRIPT
if [ -s /tmp/index-knowledge-work.json ]; then
  sudo -n cp /tmp/index-knowledge-work.json "$WEBROOT/index.json"
  sudo -n chown root:root "$WEBROOT/index.json"
  sudo -n chmod 644 "$WEBROOT/index.json"
fi
rm -f /tmp/index-knowledge-work.json
echo "index.json 已并入 wiki 条目（备份：index.json.bak-knowledge）"

# ── 2. 检索服务落位 /opt（ubuntu 属主，服务以 ubuntu 跑）────────────────
sudo -n rm -rf "$APPDIR"
sudo -n mkdir -p "$APPDIR"
sudo -n cp -r "$STAGE"/service/. "$APPDIR/"
# 语料布局必须与服务期望一致（corpus.mjs loadAll：ROOT/raw/*.md + ROOT/wiki/*.md）。
sudo -n mkdir -p "$APPDIR/raw" "$APPDIR/wiki"
sudo -n cp "$STAGE"/corpus/raw/*.md "$APPDIR/raw/"
sudo -n cp "$STAGE"/corpus/wiki/*.md "$APPDIR/wiki/"
sudo -n chown -R ubuntu:ubuntu "$APPDIR"
chmod 644 "$APPDIR"/server.mjs "$APPDIR"/lib/*.mjs "$APPDIR"/yuncai-knowledge.service 2>/dev/null || true

# ── 3. systemd 服务（对照 muse2api.service 风格；MemoryMax=300M 保内存）──
sudo -n cp "$APPDIR/yuncai-knowledge.service" /etc/systemd/system/"$SERVICE_NAME".service
sudo -n sed -i "s#ExecStart=.*#ExecStart=$NODE22/node /opt/yuncai-knowledge/server.mjs /opt/yuncai-knowledge#" /etc/systemd/system/"$SERVICE_NAME".service
sudo -n systemctl daemon-reload
sudo -n systemctl enable "$SERVICE_NAME".service >/dev/null
sudo -n systemctl restart "$SERVICE_NAME".service
for i in $(seq 1 15); do
  if curl -fsS "http://127.0.0.1:18700/health" >/dev/null 2>&1; then
    echo "service up: $(curl -fsS http://127.0.0.1:18700/health)"
    break
  fi
  [ "$i" = 15 ] && { echo "FAIL: 服务 15 次探测未就绪" >&2; sudo -n journalctl -u "$SERVICE_NAME" -n 30 --no-pager >&2; exit 1; }
  sleep 1
done

# ── 4. nginx：/knowledge/ 反代（存在则跳过；插入失败自动回滚）────────────
NGX=/etc/nginx/sites-enabled/yuncai.site
# 备份必须放 include 目录之外：sites-enabled/ 整目录被加载，备份放里面会
# 重复声明 default server（nginx -t emerg）。统一放 /etc/nginx/.bak-knowledge/。
BAKDIR=/etc/nginx/.bak-knowledge
sudo -n mkdir -p "$BAKDIR"
# 清理早期版本误留在 sites-enabled/ 里的备份（nginx -t 因此报 duplicate default server）。
sudo -n sh -c 'rm -f /etc/nginx/sites-enabled/yuncai.site.bak-knowledge-* /etc/nginx/sites-available/yuncai.site.bak-knowledge-* 2>/dev/null || true'
if sudo -n grep -q 'location ^~ /knowledge/' "$NGX"; then
  echo "nginx /knowledge/ 已存在，跳过"
else
  BAKFILE="$BAKDIR/yuncai.site.bak-$(date +%Y%m%d-%H%M%S)"
  sudo -n cp "$NGX" "$BAKFILE"
  sudo -n tee /etc/nginx/sites-available/yuncai-knowledge.conf >/dev/null <<'NGINX_BLOCK'
# AKOS 知识库检索反代（2026-11-20，一期）。/knowledge/ → 127.0.0.1:18700。
# 注意：必须插在 server{} 内、且位于通用正则 location 之前（^~ 前缀匹配优先于正则，
# 但为了直观仍放 /muse/ 系列附近）。由 deploy 流程自动插入；手工改动请同步回仓库。
location ^~ /knowledge/ {
    proxy_pass http://127.0.0.1:18700;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    add_header Cache-Control "no-cache" always;
    access_log off;
}
NGINX_BLOCK
  # 插入点：/muse/ 系列 location 前面（server 块内、在首个 ^~ /muse/ 之前一行）。
  sudo -n awk '
    /^location \^~ \/muse\/ \{/ && !done {
      while ((getline line < "/etc/nginx/sites-available/yuncai-knowledge.conf") > 0) print line;
      close("/etc/nginx/sites-available/yuncai-knowledge.conf");
      done=1; print ""; print "# ── yuncai-knowledge（AKOS 一期）──"; print "";
    }
    { print }
  ' "$NGX" | sudo -n tee "$NGX.new" >/dev/null
  if ! sudo -n grep -q 'location ^~ /knowledge/' "$NGX.new"; then
    echo "FAIL: nginx 插入失败（未找到 /muse/ 锚点）" >&2
    sudo -n rm -f "$NGX.new"
    exit 1
  fi
  sudo -n cp "$NGX.new" "$NGX"
  sudo -n rm -f "$NGX.new"
fi
if ! sudo -n nginx -t 2>&1; then
  echo "nginx -t 失败 → 回滚" >&2
  sudo -n cp "$BAKFILE" "$NGX" 2>/dev/null || true
  exit 1
fi
sudo -n systemctl reload nginx
echo "nginx ok"

# ── 5. 本机回环自测（nginx 层）─────────────────────────────────────────
sleep 1
curl -fsS "http://127.0.0.1/knowledge/health" >/dev/null || { echo "FAIL: 本机 /knowledge/health 不通" >&2; exit 1; }
echo "本机 /knowledge/health OK"
curl -fsS "http://127.0.0.1/knowledge/search?q=%E5%9C%BA%E6%99%AF" >/dev/null || { echo "FAIL: 本机 /knowledge/search 不通" >&2; exit 1; }
echo "本机 /knowledge/search OK"
echo "REMOTE-INSTALL-DONE"
