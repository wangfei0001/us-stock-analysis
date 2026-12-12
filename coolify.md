# 部署到 Coolify VPS（us-stocks.jackywang.me）

目标机器：Hetzner VPS `65.108.87.1`，Coolify + Traefik（Let's Encrypt
自动续期），见 Playground 根目录 `NEW_VPS_RUNTIME_INVENTORY.md`。

> 原则（Playground `AGENTS.md`）：不在生产机上开发、调试代码。
> 先在本地改好、验证好，再把镜像部署上去。服务器端只做配置、
> 部署和生产验证。

## 前置条件（Jacky 要做的）

1. **把本项目推到一个 Git 仓库**（Coolify 从 Git 部署）。
   Mac 上没有给 Banjo 的 shell，所以这一步得 Jacky 自己在 Mac 上做：
   ```sh
   cd /Users/jacky/Playground/us-stocks
   git init && git add -A && git commit -m "us-stocks v1.0.0"
   # 推到 GitHub（新建一个私有仓库 us-stocks），按 GitHub 给的命令 push
   ```
   或用 GitHub Desktop 图形操作。仓库可以是私有的，Coolify 支持
   GitHub App / Deploy Key 拉取。
2. 确认 `us-stocks.jackywang.me` 的 DNS 目前指向 Cloudflare Pages
   （CNAME 到 `us-stocks-4af.pages.dev`，之前部署的静态版）。
   切换到 VPS 时才改 DNS（见第 5 步），部署验证前不要动。

## Coolify 里建应用

1. 打开 Coolify（VPS 上的管理面板），新建 Project（例如 `us-stocks`），
   添加 Resource → **Public / Private Repository**，选刚才的仓库。
2. Build Pack 选 **Dockerfile**（本项目根目录有 `Dockerfile`），
   Port 填 `3000`。
3. **Domains** 填 `us-stocks.jackywang.me`。Coolify 会让 Traefik
   自动做路由和 Let's Encrypt 证书，不用手动配。
4. **Environment Variables**（按 `.env.example`）：
   - `TZ=Australia/Sydney`
   - `PORT=3000`
   - `FRED_API_KEY=`（可选，免费 key；不填也行，走 `fredgraph.csv`）
   - `EDGAR_USER_AGENT=us-stocks-jackywang/1.0 (contact: us-stocks.jackywang.me)`
   - `REFRESH_ON_START=false`（默认 false：先用种子快照，等 08:00
     定时刷新；想立即验证可临时设 `true` 部署一次，验证完改回）
5. **Persistent Storage**：加一个卷，挂载到 `/app/data`。
   快照和基本面缓存存在这里，容器重建、升级都不会丢。
   （即使不挂卷也能跑：镜像里烘了种子快照做兜底，但新快照会在
   容器重建时丢失，所以**一定要挂**。）
6. 点 **Deploy**。等构建完成、状态变绿。

## DNS 切换（部署验证通过后再做）

1. 先不改 DNS，用 Coolify 给的临时域名（或 `http://65.108.87.1:3000`
   若放行了端口）验证应用本身能跑（见下一节）。
2. 验证通过后，去 Cloudflare 把 `us-stocks` 的记录改成：
   - **A 记录** `us-stocks` → `65.108.87.1`，
   - 代理状态先设 **DNS only（灰云）**，确认 Traefik 的 Let's Encrypt
     证书签发成功、HTTPS 能打开后，再改回 Proxied（橙云）也可以。
     （橙云下 Cloudflare 到源站要用 Full (strict)，Traefik 的证书
     是正规 Let's Encrypt 证书，满足 strict。不要用 Flexible。）
3. 旧的 Cloudflare Pages 项目 `us-stocks` 可以保留不动（回滚用），
   也可以在确认新站稳定一周后删除。**不要动 `jackywang.me` /
   `www.jackywang.me`**（WordPress 主站，同一台 VPS 上的另一个容器）。

## 部署后验证清单（逐项打勾）

- [ ] `https://us-stocks.jackywang.me/api/health` 返回 `{"ok":true}`
- [ ] 首页打开正常渲染（不是源码），顶部显示数据日与风险分
- [ ] Coolify 日志里能看到 `[server] listening` 与
      `[scheduler] next daily refresh at ...`（应为次日 08:00 悉尼时间）
- [ ] **第一次真实刷新**：等次日 08:00 悉尼时间后，看日志出现
      `[refresh] done: <日期> score=...`，且首页数据日变成新的一天。
      或立即验证：把 `REFRESH_ON_START=true` 重新部署一次，
      看日志里 `stocksOk=113`、`excluded=ANT`。
- [ ] **FRED / SEC 连通性**：第一次刷新日志里**没有**
      `FRED failed` 与 `SEC ticker map failed`。如果有，说明 VPS
      出口也被 FRED/SEC 挡了：宏观会沿用旧值、基本面会空白——
      功能不崩，但要记下来修（换 FRED API key 方式、或给 EDGAR
      换 User-Agent / 出口 IP）。
- [ ] **事件保护实盘**：2026-12-07（周一）首页应显示事件保护横幅，
      等级比原始分降一档（FOMC 12 月 9 日）；12 月 8 日 FOMC + CPI
      重叠也只降一档；12 月 10 日 CPI 当天恢复。
- [ ] 手机（iPhone Safari）打开一次，确认表格可横滑、无错乱。

## 回滚

- 应用有问题：Coolify 里 Redeploy 上一个版本；或把 DNS 指回
  Cloudflare Pages（CNAME `us-stocks` → `us-stocks-4af.pages.dev`），
  静态版立即恢复（注意静态版有 Content-Type 问题，见项目历史）。
- 数据问题：快照都在持久卷 `/app/data/snapshots/` 里，删掉某天的
  `<日期>.json` 并重启，服务会回落到 `latest.json` / 种子快照。

## 不碰的东西

- **共享 `jackywang-mysql`**：本项目不用 MySQL，不要给它建库建表。
- **`jackywang.me` / `www`**：主站 WordPress，与本项目无关。
- **VPS 上的其他容器**（Tabisnap、PriceKoala 等）：部署本项目不重启
  它们；Coolify 部署只影响 `us-stocks` 一个应用。

## 备选：不用 Coolify，直接 Docker + Traefik

如果 Coolify 面板不方便，VPS 上已有 Traefik（`web` 网络、
`letsencrypt` 解析器），也可以：

```sh
git clone <仓库> us-stocks && cd us-stocks
docker compose -f docker-compose.prod.yml up -d --build
```

域名与证书由 `docker-compose.prod.yml` 里的 Traefik 标签处理。
其余验证步骤同上。
