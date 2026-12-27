# ascii-ghost

字符拼成的鬼域：灰黑的墓地、枯树和低伏的雾，幽灵在页面上四处飘荡、忽隐忽现。指针停太久，它们会转过头来看你；点一下，就吓跑了。

在线：<https://ghost.deawie.com>。第一句话说的是幽灵此刻真在做的事；往下滚就进到土里，做过的项目按日期一层层埋着，越深越早。

- 纯 ES Module + 单个 `<canvas>`，无构建、无依赖
- `src/scene.js` 场景、渲染与幽灵的来去；`src/wraith.js` 幽灵的形状（密度场，脸是挖空的）；`src/glyphs.js` 用显卡批量画字符；`src/util.js` 噪声与工具函数
- 页面自己的两样：`src/tell.js` 把幽灵的状态（`debug()` 里的心情、位置）说成两句话，并决定什么时候换：一句话至少留 2 秒，只有和你有关的事能提前插进来；数目错了先改数目，两句不互相矛盾；`src/soil.js` 用字符画地下的土层、树根和每个项目的「出土物」，都是静止的文字，只在尺寸变化时重画
- 本站的场景在 Web Worker 里画（OffscreenCanvas），页面主线程不用等它，机器再慢，点击和滚动也不卡：`src/realm.js` 在页面侧转发画布大小、文字位置和指针，`src/realm-worker.js` 在 worker 里原样运行 `scene.js`。浏览器不支持、worker 起不来，或是 Safari 时，自动回到主线程画
- 幽灵数量随时间起伏：会从边缘飘进来、淡入、游荡，再溶解或飘走；移动时留下残影，闪烁时字符行会错位
- 墓碑和枯树在最前面，幽灵从它们后面飘过，被光衬出剪影，轮廓上有一道很淡的光；雾会漫过墓碑，到山脊为止，不盖住泥土；闪电只照亮天空，剪影仍是黑的
- 脸长在头的圆面上，跟着头一起转；眼和嘴除了在字符里挖空，还补一层柔边的空洞，头只有几个字符宽时两只眼也分得开；幽灵散去时，眼和嘴比身体先消失
- 天空、墓碑和暗角每个主题只绘制一次，雾叠在上面一起保留，每秒分条重算 12 遍
- 一帧的全部字符由 WebGL 一次画完，字形取自浏览器自己的 `fillText`，所以样子不变；没有显卡或不是 Chromium 时改用 `fillText`
- 光晕先在小画布上平滑放大 3 倍，再只贴到有幽灵的区域
- 实测（RTX 4060，165Hz 屏）：4K 从约 66fps 到 165fps，没有显卡时 1707×900@1.5 从约 36fps 到 60fps（都在 worker 里画）；用 `mount` 在主线程上画时，1707×900@1.5 每帧的主线程和显卡进程合计约 2.4ms，之前约 6.2ms
- 明暗主题切换在场景内逐帧平滑过渡配色，并与页面 CSS 颜色同步；尊重 `prefers-reduced-motion`
- 两套主题的静态层和一帧半深半浅的过渡画面在页面空闲时预先画好，第一次切换也不卡；土里文字的颜色两套主题相同，切换时只重算地面以上的样式
- worker 要用的脚本由 `index.html` 开头的一段脚本提前一起请求，画面不用等它们一个接一个下载；`scene.js` 多用一个模块时，那份名单也要加上它，漏了快速检查会报错

## 用到它的地方

- [ghost.deawie.com](https://ghost.deawie.com)：本仓库本身
- [deawie.com](https://deawie.com)：首页背景
- [monitor-theme-Glyphscape](https://github.com/Ethan2258/monitor-theme-Glyphscape)：Monitor 探针主题的「幽灵鬼域」场景
- [Ethan2258](https://github.com/Ethan2258)：GitHub 个人主页动图

## 嵌入到别的页面

`src/` 可以直接拿去用，画布放在页面任何位置、任何大小都行（下面的 `mount` 在页面主线程上画）：

```js
import { mount } from "./src/scene.js";
const sky = mount(document.querySelector("canvas"), { theme: "dark" });
sky.setTheme(true, { duration: 560 }); // 换成浅色并平滑过渡配色；不传 duration 则立即切换
sky.measure();        // 页面布局变了（滚动、加载完数据）之后重新读取文字位置
sky.destroy();        // 停掉动画、观察器和所有事件监听
```

- 画布按自己的尺寸排版，尺寸变化时自动重排；滚出视野时暂停，不占 CPU
- `data-sky-avoid`：幽灵绕开这个元素（并在下面变淡），适合导航、按钮这类小块
- `data-sky-dim`：幽灵可以从文字下面飘过，只是逐行变淡、不被推开，适合大段正文和数字
- `data-sky-ignore`：在这个元素上点击不会吓散幽灵
- `mount(canvas, { leftTree: false })`：不画左边那棵小枯树，适合文字靠左排、会被树压住的页面
- `mount(canvas, { fps: 30 })`：每秒最多画几帧，来得太早的帧跳过、时间计入下一步；不传或 0 为跟随屏幕刷新
- `mount(canvas, { gpu: false })`：不用 WebGL，字符一律用 `fillText` 画；默认在 Chromium 且有显卡时用 WebGL，`sky.stats().renderer` 返回当前用的是 `webgl` 还是 `2d`
- `mount(canvas, { maxDpr: 1 })`：最高按几倍像素密度绘制，默认 2；也可以传函数，每次尺寸变化时重新读取，例如手机上取 1 省电

## 往土里埋一个项目

在 `index.html` 的 `.soil` 里照着现有的 `<li>` 加一条：`datetime` 写仓库的创建日期，`--days` 是和上一层隔了多少天，`--below` 是比同层第一件早几天，`data-find` 选一件 `src/soil.js` 里 `FINDS` 画好的东西（或自己写一个：输入 -1 到 1 的坐标，返回 0 到 1 的浓度）。地面上那行字里的件数也要改。

改了页面或 `src/tell.js` 里的字，运行 `python3 tools/font.py ZhuqueFangsong-Regular.ttf` 重新裁字体，再把 `index.html` 里字体的 `?v=` 加一，不然新字会显示成别的字体。

本地预览：

```bash
python -m http.server 8899
```

快速检查：`node tools/check.mjs`。它不开浏览器，一秒内确认脚本语法、模块之间的导入导出和 `index.html` 链接的文件都对得上。改完先跑它。

改了 `src/` 就运行 `node tools/version.mjs`，它更新脚本地址里的 `?v=`。浏览器和 Cloudflare 会把脚本缓存几小时，版本号让访客拿到的要么全是旧文件，要么全是新文件。忘了运行时，快速检查会报错。部署时先把全部文件传到旁边的目录，再整目录一次替换；逐个覆盖会让 Cloudflare 把旧内容缓存在新地址下。

完整检查：起好上面的本地服务后运行 `node tools/smoke.mjs`（需要 `playwright-core` 和 Chromium，`CHROME=` 指定浏览器路径）。它在真实浏览器里确认页面能画出来（在 worker 里，用对字体；worker 被拦截时退回主线程）、没有控制台报错、主题切换正常、能进到土里再回来、第一句话和幽灵的状态对得上、数目最多滞后 3 秒、台词留得够久又不过时、开场的幽灵不压字、脸长在头里且两眼分得开、墓碑和天空分得清、地面以上的字对比度至少 4.5、嵌入选项 `fps`、`maxDpr` 和 `destroy()` 有效、改尺寸不闪空白、幽灵也不跑出画面、雾里的字在手机上不断在边上、WebGL 和 `fillText` 画出的字符一致、录制模式首尾帧能接上、缩到 README 的宽度时树还看得见。看时间的部分一项接一项跑，其余最多六项同时跑，本机约两分钟。每次推送和 PR 由 GitHub Actions 自动跑。

录制主页动图：先 `node tools/record.mjs http://localhost:8899/ frames/dark "dark&embed"` 逐帧取 PNG，再 `python tools/encode.py frames/dark ghost-dark.webp` 编码为无缝循环的 WebP；浅色把 `dark` 换成 `light`。`embed` 换成 GitHub 的底色和专门的构图（三只幽灵，五官更大，枝条更粗）；第四个参数是 `宽,高,帧数,帧率[,像素倍率]`，默认 `1320,450,240,24`。

场景的思路最初参考 [stqfdyr/ascii-pond](https://github.com/stqfdyr/ascii-pond)。字体 Geist Mono 和[朱雀仿宋](https://github.com/TrionesType/zhuque)（都是 SIL OFL 1.1，见 `fonts/`）。
