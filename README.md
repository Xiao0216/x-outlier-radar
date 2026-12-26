# 🎯 X 低粉爆赞选题捕手（X Outlier Radar）

> **English TL;DR**: A **zero-dependency** (`Node >= 20`, no `npm install`), **zero-login**, **zero-paid-API-key** local X (Twitter) outlier topic radar & Chrome MV3 Side Panel extension. Catch low-follower viral tweets (`≤3,000 followers` with `≥30K / 300K+ views`) on your For You feed, scan any X profile to expose `≥10x` abnormal spike posts against the author's real median baseline, and track black-horse creators in a local watchlist. **Strictly read-only & X-compliant (powered by public FxTwitter v2 API).**

---

> ### ⚠️ X 平台合规与安全声明（Read-Only & Zero-Login）
> 本工具**严格遵守 X 平台规则**：
> - ❌ **绝不**模拟登录、绝不读取或上传你的任何 Cookie / 账号密码
> - ❌ **绝不**自动点赞、自动转发、自动关注、自动回复或刷量
> - ❌ **绝不**使用伪造浏览器标识静默爬虫
> - ✅ 全部公开曝光与粉丝数据均通过开源公共只读通道（FxTwitter v2，自定义标识 `X-Outlier-Radar/1.0`）获取，所有选题与观察列表仅保存在你本机 `data/` 目录。

---

## 为什么做这个工具？（低粉爆赞第一原则）

普通小号做内容，最容易踩的坑就是闭门造车猜「大家想看什么」。
其实市场每天都在替你免费做测试——**只要一个粉丝很少的账号写出高曝光帖子，或者一个平时几百浏览的博主突然爆出几万/几十万浏览，说明这个选题本身踩中了真实需求**。

本工具把「低粉爆赞」拆成两个开箱即用的实战场景：

| 场景 | 触发门槛（可在看板自由调节） | 你怎么用 |
| --- | --- | --- |
| **场景一：刷「为你推荐」抓低粉爆赞** | 粉丝 `≤ 3,000` 且曝光 `≥ 3 万`（`≥ 30 万` 为 S 级超级爆款）；软档位 `≤ 1 万粉` 且曝光达粉丝 `≥ 10 倍` | 在 X 时间线看到低粉高爆帖，直接点推文旁的 **`🎯 选题`**（兼容读取 XpandMax 显示的粉丝数），自动算倍率并收入本地选题池 |
| **场景二：逛「博主主页」扫异常起爆** | 自动过滤回复与转推，算出博主平时原帖曝光中位数；单帖曝光达到平时 `≥ 10 倍` 且 `≥ 1 万播` 立即标红 | 打开任意博主主页点 **`🔍 扫主页爆款`**（或在本地看板 / 终端输入 `@handle`），3 秒揪出「平时几百 → 突然几万/几十万」的黑马爆款帖 |

> **实测避坑彩蛋**：很多公开数据流会把小号转推的大 V 几千万曝光帖子混进主页列表，且不带 `RT @` 前缀，极容易把大 V 爆款误判成小号自己的低粉爆赞。本工具在底层按**原作者用户名严格核对过滤**，确保算出的平时中位数与爆款帖 100% 属于该博主本人原创。

---

## 实机界面截图

### 1. 本地暗黑玻璃风选题看板（`http://127.0.0.1:4320`）
![X Outlier Radar Web Dashboard](docs/web_dashboard.png)

### 2. 博主主页异常起爆实测（实时扫描 `@swyx`：平时中位 2.1 万播 → 揪出 55.7 万播 27x 起爆帖）
![Profile Baseline Spike Scan Demo](docs/profile_scan_demo.png)

---

## 3 步快速上手（30 秒跑起来，零 `npm install`）

### 第 1 步：下载并启动本地雷达（需 Node.js >= 20）

```bash
git clone https://github.com/Xiao0216/x-outlier-radar.git
cd x-outlier-radar
npm start
```

启动后浏览器打开 **`http://127.0.0.1:4320`**，即可使用完整可视化看板（零第三方依赖、无需安装任何包、无需填任何付费 Key）。

### 第 2 步：加载 Chrome / Arc / Edge 侧边栏插件（可选，强烈推荐）

1. 浏览器地址栏打开 `chrome://extensions/`
2. 打开右上角 **开发者模式（Developer Mode）**
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本仓库下的 `chrome-extension/` 文件夹
4. 打开 `https://x.com`：
   - 每条推文右下角会出现 **`🎯 选题`** 按钮，点一下直接测算是否命中低粉爆赞并收入本地选题池；
   - 打开任意博主主页会出现 **`🔍 扫主页爆款`** 按钮，点一下立刻在右侧边栏列出 TA 平时中位曝光与所有起爆帖；
   - 如果你同时装了 XpandMax 等粉丝数展示插件，本插件会自动兼容读取页面上的粉丝数做兜底补全。

### 第 3 步：也可以直接在终端一键扫博主主页

```bash
# 扫描任意公开博主主页的异常起爆帖
npm run scan -- @swyx

# 也支持直接传主页链接
npm run scan -- https://x.com/dotey

# 检测单条推文是否命中低粉爆赞
npm run scan -- --tweet https://x.com/swyx/status/2047217611880984935

# 自定义阈值 + 输出原始 JSON
npm run scan -- @swyx --max-followers=5000 --min-views=20000 --min-spike=8 --json
```

---

## 功能清单

- **单帖低粉爆赞检测**：输入推文链接（支持短推、长文 X Article、连载帖），自动计算粉丝倍率与平时基线倍率，自动评出 `S / A / B` 三档并写入本地 `data/topics.json`。
- **博主主页异常起爆扫描**：自动剔除回复、`RT @` 转推以及无前缀的异主转推，计算稳健的中位数曝光基线，一眼锁定异常起爆帖。
- **黑马观察池**：把发现的低粉高潜博主一键加入观察池，支持一键批量巡检并自动把新爆款收入选题池。
- **自定义阈值 & 一键导出**：看板支持自定义低粉上限、爆赞门槛、起爆倍率，并支持一键复制 Markdown 选题表或导出 JSON。
- **本地安全守卫**：默认仅绑定 `127.0.0.1:4320`，所有写操作内置跨域 CSRF 拦截（仅放行本机看板与 `chrome-extension://`）。

---

## 目录结构

```text
x-outlier-radar/
├── package.json            # 零依赖配置 (Node >= 20, MIT)
├── server.mjs              # 本地 HTTP 服务 (127.0.0.1:4320) + CORS/CSRF 守卫
├── lib/
│   ├── fxtwitter.mjs       # 纯净版 FxTwitter v2 只读客户端 (UA: X-Outlier-Radar/1.0)
│   ├── outlier.mjs         # 低粉爆赞 + 主页基线起爆算法 + CLI 入口
│   └── store.mjs           # 原子读写 data/topics.json 与 data/watchlist.json
├── public/                 # 暗黑玻璃风独立 Web 看板
├── chrome-extension/       # 专注版 MV3 插件（🎯 选题 + 🔍 扫主页爆款 + 独立侧边栏）
├── tests/
│   └── outlier.test.mjs    # node:test 单元测试 + HTTP 路由与 CSRF 集成测试
└── docs/                   # 实机运行截图
```

---

## 运行测试

```bash
npm test
```

测试完全使用本地 Mock，不依赖外网，覆盖 URL/用户名解析、S/A/B 分级算法、异主转推过滤、自定义 UA 校验、原子读写与 HTTP/CSRF 403 安全拦截。

---

## 作者与开源协议

本项目采用 **MIT License** 开源，由 **Hush-Ai（[@Jinshen0716](https://x.com/Jinshen0716)）** 在「X · 90 天手搓公开实验」Day 22 开源发布。

如果这个免费小工具帮你挖到了好选题、少走了闭门造车的弯路，欢迎点个 **Star ⭐** 支持！
