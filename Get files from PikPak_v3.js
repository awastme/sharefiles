// ==UserScript==
// @name         Get files from PikPak (UI + Restore Support)
// @namespace    http://tampermonkey.net/
// @version      V3
// @description  导出/恢复 PikPak 目录结构与文件，自动创建带时间戳根文件夹并映射层级 ID
// @author       You
// @match        *://mypikpak.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=mypikpak.com
// @grant GM_xmlhttpRequest
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_addStyle
// @grant GM_registerMenuCommand
// ==/UserScript==

(function () {
    console.log("PikPak 助手已加载");

    // --- 并发控制 ---
    const CONCURRENCY_LIMIT = 15;
    let active = 0;
    const queue = [];
    let isRunning = false;
    let cancelRequested = false;

    function limit(fn) {
        return new Promise(resolve => {
            queue.push({ fn, resolve });
            runQueue();
        });
    }

    function runQueue() {
        if (active >= CONCURRENCY_LIMIT || queue.length === 0) return;
        const { fn, resolve } = queue.shift();
        active++;
        fn().then(resolve).finally(() => {
            active--;
            runQueue();
        });
    }

    // ============================
    // Dynamic Header Resolution
    // ============================
    function getHeaders() {
        // 1. 解析 Device ID: 截取 wdi10. 与 xxxxxxxxx... 之间的 32 位 MD5
        let deviceid = "";
        const rawDeviceStr = localStorage.getItem("deviceid") || "";
        const devMatch = rawDeviceStr.match(/^wdi10\.(.*?)x/);
        if (devMatch && devMatch[1]) {
            deviceid = devMatch[1];
        } else {
            deviceid = rawDeviceStr.replace(/^wdi10\./, "").replace(/x+$/, "");
        }

        // 2. 解析 Access Token
        let token = "";
        try {
            const creds = JSON.parse(localStorage.getItem("credentials_YUMx5nI8ZU8Ap8pm") || "{}");
            token = creds.access_token || "";
        } catch (e) {
            console.error("读取 credentials 失败:", e);
        }

        // 3. 解析 Captcha Token
        let captchaToken = "";
        try {
            const captcha = JSON.parse(localStorage.getItem("captcha_YUMx5nI8ZU8Ap8pm") || "{}");
            captchaToken = captcha.captcha_token || "";
        } catch (e) {
            console.error("读取 captcha 失败:", e);
        }

        return {
            "authority": "api-drive.mypikpak.com",
            "authorization": token ? `Bearer ${token}` : "",
            "content-type": "application/json",
            "x-captcha-token": captchaToken,
            "x-device-id": deviceid
        };
    }

    // ============================
    // UI & Style Injection
    // ============================
    const style = document.createElement('style');
    style.innerHTML = `
        #pikpak-panel {
            position: fixed;
            top: 40px;
            right: 20px;
            width: 400px;
            background: #1f1f1f;
            color: #e0e0e0;
            border-radius: 12px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            z-index: 999999;
            border: 1px solid #333;
            overflow: hidden;
            user-select: none;
        }
        .pk-header {
            padding: 12px 16px;
            background: #2a2a2a;
            display: flex;
            justify-content: space-between;
            align-items: center;
            cursor: move;
            border-bottom: 1px solid #333;
            font-weight: bold;
            font-size: 14px;
        }
        .pk-close-btn {
            background: none;
            border: none;
            color: #888;
            font-size: 18px;
            cursor: pointer;
            line-height: 1;
            padding: 0 4px;
        }
        .pk-close-btn:hover { color: #ff4d4f; }
        .pk-tabs {
            display: flex;
            background: #181818;
            border-bottom: 1px solid #333;
        }
        .pk-tab {
            flex: 1;
            padding: 10px;
            text-align: center;
            font-size: 13px;
            cursor: pointer;
            color: #888;
            border-bottom: 2px solid transparent;
        }
        .pk-tab.active {
            color: #1677ff;
            border-bottom-color: #1677ff;
            background: #222;
            font-weight: bold;
        }
        .pk-body { padding: 16px; }
        .pk-field {
            margin-bottom: 12px;
            display: flex;
            flex-direction: column;
            gap: 6px;
        }
        .pk-field label { font-size: 12px; color: #aaa; }
        .pk-field select, .pk-field input[type="file"] {
            background: #2a2a2a;
            border: 1px solid #444;
            color: #fff;
            padding: 8px;
            border-radius: 6px;
            font-size: 12px;
            outline: none;
        }
        .pk-stats {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
            background: #141414;
            padding: 10px;
            border-radius: 6px;
            margin: 12px 0;
            font-size: 12px;
            text-align: center;
        }
        .pk-stats-val {
            font-size: 16px;
            font-weight: bold;
            color: #1677ff;
        }
        .pk-actions { display: flex; gap: 8px; }
        .pk-btn {
            flex: 1;
            padding: 10px;
            border: none;
            border-radius: 6px;
            font-weight: bold;
            cursor: pointer;
            transition: all 0.2s;
            font-size: 13px;
        }
        .pk-btn-primary { background: #1677ff; color: #fff; }
        .pk-btn-primary:hover { background: #4096ff; }
        .pk-btn-danger { background: #ff4d4f; color: #fff; }
        .pk-btn-danger:hover { background: #ff7875; }
        .pk-btn:disabled { background: #444; color: #888; cursor: not-allowed; }

        .pk-console {
            height: 140px;
            background: #0a0a0a;
            border: 1px solid #262626;
            border-radius: 6px;
            padding: 8px;
            font-family: monospace;
            font-size: 11px;
            overflow-y: auto;
            color: #4af626;
            white-space: pre-wrap;
            word-break: break-all;
        }
        .pk-console-toolbar {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            margin-top: 6px;
        }
        .pk-link-btn {
            background: none;
            border: none;
            color: #888;
            font-size: 11px;
            cursor: pointer;
            text-decoration: underline;
        }
        .pk-link-btn:hover { color: #fff; }
    `;
    document.head.appendChild(style);

    let panelEl, logEl, fileCountEl, folderCountEl, modeSelect, exportUrlSelect, startBtn, cancelBtn;
    let tabScan, tabRestore, viewScan, viewRestore, restoreFileInput, restoreBtn;

    function createUI() {
        if (document.getElementById('pikpak-panel')) return;

        panelEl = document.createElement('div');
        panelEl.id = 'pikpak-panel';
        panelEl.innerHTML = `
            <div class="pk-header" id="pk-header-drag">
                <span>📦 PikPak 导出与恢复助手</span>
                <div>
                    <span style="font-size:11px; color:#666; margin-right:8px;">v3.2</span>
                    <button class="pk-close-btn" id="pk-close" title="关闭面板">×</button>
                </div>
            </div>
            <div class="pk-tabs">
                <div class="pk-tab active" id="pk-tab-scan">扫描导出</div>
                <div class="pk-tab" id="pk-tab-restore">JSON 还原</div>
            </div>
            <div class="pk-body">
                <div id="pk-view-scan">
                    <div class="pk-field">
                        <label>扫描起点范围</label>
                        <select id="pk-mode">
                            <option value="current">从当前文件夹开始</option>
                            <option value="root">从根目录 (Root) 开始</option>
                        </select>
                    </div>
                    <div class="pk-field">
                        <label>下载链接选项</label>
                        <select id="pk-export-url">
                            <option value="yes">包含源下载链接 (耗时稍长)</option>
                            <option value="no">仅导出文件列表与 Hash (速度快)</option>
                        </select>
                    </div>
                </div>

                <div id="pk-view-restore" style="display:none;">
                    <div class="pk-field">
                        <label>选择 JSON 备份文件</label>
                        <input type="file" id="pk-restore-file" accept=".json" />
                    </div>
                </div>

                <div class="pk-stats">
                    <div>文件夹 Count<div class="pk-stats-val" id="pk-stat-folders">0</div></div>
                    <div>文件 Count<div class="pk-stats-val" id="pk-stat-files">0</div></div>
                </div>

                <div class="pk-field">
                    <label>运行日志</label>
                    <div class="pk-console" id="pk-console">Ready. 请选择功能面板...\n</div>
                    <div class="pk-console-toolbar">
                        <button class="pk-link-btn" id="pk-clear-log">清屏</button>
                        <button class="pk-link-btn" id="pk-copy-log">复制日志</button>
                    </div>
                </div>

                <div class="pk-actions">
                    <button class="pk-btn pk-btn-primary" id="pk-start">开始扫描导出</button>
                    <button class="pk-btn pk-btn-primary" id="pk-restore-start" style="display:none;">开始还原恢复</button>
                    <button class="pk-btn pk-btn-danger" id="pk-cancel" disabled>取消</button>
                </div>
            </div>
        `;
        document.body.appendChild(panelEl);

        logEl = panelEl.querySelector('#pk-console');
        fileCountEl = panelEl.querySelector('#pk-stat-files');
        folderCountEl = panelEl.querySelector('#pk-stat-folders');
        modeSelect = panelEl.querySelector('#pk-mode');
        exportUrlSelect = panelEl.querySelector('#pk-export-url');
        startBtn = panelEl.querySelector('#pk-start');
        restoreBtn = panelEl.querySelector('#pk-restore-start');
        cancelBtn = panelEl.querySelector('#pk-cancel');
        restoreFileInput = panelEl.querySelector('#pk-restore-file');

        tabScan = panelEl.querySelector('#pk-tab-scan');
        tabRestore = panelEl.querySelector('#pk-tab-restore');
        viewScan = panelEl.querySelector('#pk-view-scan');
        viewRestore = panelEl.querySelector('#pk-view-restore');

        makeDraggable(panelEl, panelEl.querySelector('#pk-header-drag'));
        panelEl.querySelector('#pk-close').onclick = () => panelEl.style.display = 'none';

        tabScan.onclick = () => switchTab('scan');
        tabRestore.onclick = () => switchTab('restore');

        startBtn.onclick = startScanning;
        restoreBtn.onclick = startRestoring;
        cancelBtn.onclick = () => {
            cancelRequested = true;
            appendLog("⚠️ 正在请求中断，请稍候...");
        };
        panelEl.querySelector('#pk-clear-log').onclick = () => logEl.innerText = '';
        panelEl.querySelector('#pk-copy-log').onclick = () => {
            navigator.clipboard.writeText(logEl.innerText);
            appendLog("📋 日志已复制到剪贴板");
        };

        GM_registerMenuCommand("打开 PikPak 助手面板", () => {
            panelEl.style.display = 'block';
        });
    }

    function switchTab(type) {
        if (isRunning) return;
        if (type === 'scan') {
            tabScan.classList.add('active');
            tabRestore.classList.remove('active');
            viewScan.style.display = 'block';
            viewRestore.style.display = 'none';
            startBtn.style.display = 'block';
            restoreBtn.style.display = 'none';
        } else {
            tabRestore.classList.add('active');
            tabScan.classList.remove('active');
            viewScan.style.display = 'none';
            viewRestore.style.display = 'block';
            startBtn.style.display = 'none';
            restoreBtn.style.display = 'block';
        }
    }

    function appendLog(msg) {
        const time = new Date().toLocaleTimeString();
        logEl.innerText += `[${time}] ${msg}\n`;
        logEl.scrollTop = logEl.scrollHeight;
    }

    function makeDraggable(el, handle) {
        let pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;
        handle.onmousedown = dragMouseDown;
        function dragMouseDown(e) {
            if (e.target.tagName === 'BUTTON') return;
            e.preventDefault();
            pos3 = e.clientX;
            pos4 = e.clientY;
            document.onmouseup = closeDragElement;
            document.onmousemove = elementDrag;
        }
        function elementDrag(e) {
            e.preventDefault();
            pos1 = pos3 - e.clientX;
            pos2 = pos4 - e.clientY;
            pos3 = e.clientX;
            pos4 = e.clientY;
            el.style.top = (el.offsetTop - pos2) + "px";
            el.style.left = (el.offsetLeft - pos1) + "px";
            el.style.right = 'auto';
        }
        function closeDragElement() {
            document.onmouseup = null;
            document.onmousemove = null;
        }
    }

    function getInitialFolderId() {
        const url = location.href;
        const idx = url.indexOf("/all");
        if (idx === -1) return "";
        let rest = url.slice(idx + 4);
        if (rest === "" || rest === "/" || rest.startsWith("?") || rest.startsWith("#")) return "";
        if (rest.startsWith("/")) rest = rest.slice(1);
        return rest.split(/[?#/]/)[0] || "";
    }

    async function getPikPakFileUrl(id) {
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: "GET",
                url: `https://api-drive.mypikpak.com/drive/v1/files/${id}`,
                headers: getHeaders(),
                onload: (res) => {
                    try { resolve(JSON.parse(res.responseText).params?.url || null); }
                    catch (e) { resolve(null); }
                },
                onerror: () => resolve(null)
            });
        });
    }

    async function getPikPakFile(id) {
        return new Promise((resolve) => {
            const url = `https://api-drive.mypikpak.com/drive/v1/files?thumbnail_size=SIZE_MEDIUM&limit=5000&parent_id=${id}&with_audit=true&filters=%7B%22phase%22%3A%7B%22eq%22%3A%22PHASE_TYPE_COMPLETE%22%7D%2C%22trashed%22%3A%7B%22eq%22%3Afalse%7D%7D`;
            GM_xmlhttpRequest({
                method: "GET",
                url: url,
                headers: getHeaders(),
                onload: (res) => {
                    try {
                        const json = JSON.parse(res.responseText).files || [];
                        resolve(json.map(item => [item.kind, item.name, item.id, item.thumbnail_link, item.size, item.hash]));
                    } catch (e) { resolve([]); }
                },
                onerror: () => resolve([])
            });
        });
    }

    async function postPikPakFiles(payload) {
        return new Promise((resolve) => {
            GM_xmlhttpRequest({
                method: "POST",
                url: "https://api-drive.mypikpak.com/drive/v1/files",
                headers: getHeaders(),
                data: JSON.stringify(payload),
                onload: (res) => {
                    try {
                        resolve(JSON.parse(res.responseText));
                    } catch (e) { resolve({}); }
                },
                onerror: () => resolve({})
            });
        });
    }

    // ============================
    // 功能 1：扫描导出
    // ============================
    async function startScanning() {
        if (isRunning) return;

        isRunning = true;
        cancelRequested = false;
        startBtn.disabled = true;
        cancelBtn.disabled = false;
        modeSelect.disabled = true;
        exportUrlSelect.disabled = true;

        fileCountEl.innerText = '0';
        folderCountEl.innerText = '0';

        const isExportUrl = exportUrlSelect.value === "yes";
        const scanMode = modeSelect.value;
        let startId = scanMode === 'current' ? getInitialFolderId() : '';
        let initialPath = scanMode === 'current' && startId ? `FOLDER_${startId}` : "ROOT";

        appendLog(`🚀 启动扫描... 起点: [${initialPath}] | 导出链接: [${isExportUrl ? '是' : '否'}]`);

        const database = { folders: [], files: [] };
        let folderCount = 0;
        let fileCount = 0;

        async function scan(folderId = "", path = initialPath) {
            if (cancelRequested) return;

            folderCount++;
            folderCountEl.innerText = folderCount;
            appendLog(`📁 扫描目录: ${path}`);

            const list = await getPikPakFile(folderId);
            const currentFolderId = folderId || "root";

            await Promise.all(list.map(async (item) => {
                if (cancelRequested) return;

                const [kind, name, id, thumbnail, size, hash] = item;

                if (kind === "drive#file") {
                    let url = null;
                    if (isExportUrl) {
                        url = await limit(() => getPikPakFileUrl(id));
                    }
                    fileCount++;
                    fileCountEl.innerText = fileCount;

                    database.files.push({
                        name, size, hash, id,
                        parent_id: currentFolderId,
                        url,
                        thumbnail: thumbnail || null
                    });
                    appendLog(`  📄 记录文件: ${name}`);
                }
                else if (kind === "drive#folder") {
                    database.folders.push({ id, name, parent_id: currentFolderId });
                    await scan(id, `${path}/${name}`);
                }
            }));
        }

        try {
            await scan(startId);

            if (cancelRequested) {
                appendLog("🛑 扫描已被用户中断，导出已获取部分...");
            } else {
                appendLog("✅ 扫描完成！生成 JSON 中...");
            }

            downloadJSON(database, `pikpak_export_${new Date().getTime()}.json`);
            window.__PIKPAK_DB__ = database;
            appendLog("🎉 导出下载触发成功！");
        } catch (err) {
            appendLog(`☢️ 运行时错误: ${err.message}`);
        } finally {
            isRunning = false;
            startBtn.disabled = false;
            cancelBtn.disabled = true;
            modeSelect.disabled = false;
            exportUrlSelect.disabled = false;
        }
    }
// 功能 2：JSON 还原 (带 3 次重试 & 失败项单独导出)
// ============================
    async function startRestoring() {
        if (isRunning) return;

        const file = restoreFileInput.files[0];
        if (!file) {
            alert("请先选择要还原的 JSON 文件！");
            return;
        }

        isRunning = true;
        cancelRequested = false;
        restoreBtn.disabled = true;
        cancelBtn.disabled = false;
        restoreFileInput.disabled = true;

        appendLog(`📂 读取本地文件: ${file.name}...`);

        // 辅助工具：带 3 次重试机制的 POST 请求
        async function postWithRetry(payload, maxRetries = 3) {
            for (let attempt = 1; attempt <= maxRetries; attempt++) {
                if (cancelRequested) return { success: false, reason: "canceled" };

                const res = await postPikPakFiles(payload);
                if (res && res.file && res.file.id) {
                    return { success: true, res };
                }

                if (attempt < maxRetries) {
                    appendLog(`  ⚠️ 尝试失败 (${attempt}/${maxRetries})，1.5秒后重试...`);
                    await new Promise(r => setTimeout(r, 1500));
                }
            }
            return { success: false, reason: "exceeded_max_retries" };
        }

        try {
            const text = await file.text();
            const data = JSON.parse(text);

            data.folders = data.folders || [];
            data.files = data.files || [];

            // 1. 自动寻找原始根 ID (Old Root ID)
            const allFolderIds = new Set(data.folders.map(f => f.id));
            const possibleRootIds = new Set();

            data.folders.forEach(f => {
                if (f.parent_id && !allFolderIds.has(f.parent_id)) possibleRootIds.add(f.parent_id);
            });
            data.files.forEach(f => {
                if (f.parent_id && !allFolderIds.has(f.parent_id)) possibleRootIds.add(f.parent_id);
            });

            appendLog(`🔍 分析层级关系... 识别到原始根节点: [${Array.from(possibleRootIds).join(', ') || 'root'}]`);

            // 2. 创建恢复顶层根文件夹
            const now = new Date();
            const timeStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
            const rootFolderName = `恢复文件夹_${timeStr}`;

            appendLog(`🛠️ 正在网盘根目录创建顶层文件夹: [${rootFolderName}]...`);

            const rootFolderRes = await postPikPakFiles({
                kind: "drive#folder",
                parent_id: "",
                name: rootFolderName
            });

            const topRootId = rootFolderRes.file?.id;
            if (!topRootId) {
                appendLog("❌ 创建恢复顶层文件夹失败，任务中断。");
                isRunning = false;
                restoreBtn.disabled = false;
                cancelBtn.disabled = true;
                restoreFileInput.disabled = false;
                return;
            }

            appendLog(`✅ 新顶层根文件夹创建成功，ID: ${topRootId}`);

            // 3. 替换顶层 ID
            possibleRootIds.forEach(oldRootId => {
                data.folders.forEach(f => { if (f.parent_id === oldRootId) f.parent_id = topRootId; });
                data.files.forEach(f => { if (f.parent_id === oldRootId) f.parent_id = topRootId; });
            });
            data.folders.forEach(f => { if (!f.parent_id || f.parent_id === 'root') f.parent_id = topRootId; });
            data.files.forEach(f => { if (!f.parent_id || f.parent_id === 'root') f.parent_id = topRootId; });

            let successFolders = 0;
            let successFiles = 0;

            folderCountEl.innerText = `${successFolders}/${data.folders.length}`;
            fileCountEl.innerText = `${successFiles}/${data.files.length}`;

            // 4. 按层级重建文件夹 (包含 3 次重试)
            appendLog("\n--- 步骤 1: 创建文件夹架构 (自动重试 3 次) ---");

            let hasCreatedInLoop = true;
            while (hasCreatedInLoop && !cancelRequested) {
                hasCreatedInLoop = false;

                for (const folder of data.folders) {
                    if (cancelRequested) break;
                    if (folder.status === 'success' || folder.status === 'failed') continue;

                    const isParentReady = (folder.parent_id === topRootId) ||
                        data.folders.some(f => f.status === 'success' && f.new_id === folder.parent_id);

                    if (!isParentReady) continue;

                    const old_id = folder.id;
                    const folder_payload = {
                        kind: "drive#folder",
                        parent_id: folder.parent_id,
                        name: folder.name
                    };

                    const result = await postWithRetry(folder_payload, 3);

                    if (result.success) {
                        const new_id = result.res.file.id;
                        folder.status = 'success';
                        folder.new_id = new_id;
                        hasCreatedInLoop = true;

                        // 映射更新后续关联子节点
                        data.folders.forEach(subFolder => {
                            if (subFolder.parent_id === old_id) subFolder.parent_id = new_id;
                        });
                        data.files.forEach(fileItem => {
                            if (fileItem.parent_id === old_id) fileItem.parent_id = new_id;
                        });

                        successFolders++;
                        folderCountEl.innerText = `${successFolders}/${data.folders.length}`;
                        appendLog(`📁 创建成功: [${folder.name}]`);
                    } else {
                        folder.status = 'failed';
                        appendLog(`❌ 文件夹重试 3 次仍失败: ${folder.name}`);
                    }
                }
            }

            // 5. 文件秒传恢复 (包含 3 次重试)
            if (!cancelRequested) {
                appendLog("\n--- 步骤 2: 文件秒传恢复 (自动重试 3 次) ---");
                const fileTasks = data.files.filter(f => f.status !== 'success');

                await Promise.all(fileTasks.map(item => limit(async () => {
                    if (cancelRequested) return;

                    const post_dict = {
                        "hash": item.hash || "",
                        "name": item.name,
                        "size": String(item.size || "0"),
                        "kind": "drive#file",
                        "id": "",
                        "parent_id": item.parent_id,
                        "upload_type": "UPLOAD_TYPE_RESUMABLE",
                        "folder_type": "NORMAL",
                        "resumable": { "provider": "PROVIDER_ALIYUN" }
                    };

                    const result = await postWithRetry(post_dict, 3);

                    if (result.success) {
                        item.status = 'success';
                        successFiles++;
                        fileCountEl.innerText = `${successFiles}/${data.files.length}`;
                        appendLog(`  ✅ 秒传成功: ${item.name}`);
                    } else {
                        item.status = 'failed';
                        appendLog(`  ❌ 秒传失败 (已被多次重试): ${item.name}`);
                    }
                })));
            }

            // 6. 处理失败项并单独导出
            const failedFolders = data.folders.filter(f => f.status !== 'success');
            const failedFiles = data.files.filter(f => f.status !== 'success');

            if (failedFolders.length === 0 && failedFiles.length === 0 && !cancelRequested) {
                appendLog("\n🎉 全部文件及文件夹完美还原！");
            } else {
                appendLog(`\n⚠️ 恢复完成，仍有 ${failedFolders.length} 个文件夹、${failedFiles.length} 个文件未成功。`);

                // 构建单独的失败 JSON 数据包（其 parent_id 均已修正为最新 ID）
                const failedJSON = {
                    folders: failedFolders.map(f => {
                        const { status, new_id, ...rest } = f; // 移除运行状态标记
                        return rest;
                    }),
                    files: failedFiles.map(f => {
                        const { status, ...rest } = f;
                        return rest;
                    })
                };

                const failedFileName = `pikpak_failed_items_${new Date().getTime()}.json`;
                downloadJSON(failedJSON, failedFileName);
                appendLog(`📄 已自动导出失败项 JSON: [${failedFileName}]，可直接重新导入此文件挂载重试！`);
            }

        } catch (err) {
            appendLog(`☢️ 运行时崩溃: ${err.message}`);
            console.error(err);
        } finally {
            isRunning = false;
            restoreBtn.disabled = false;
            cancelBtn.disabled = true;
            restoreFileInput.disabled = false;
        }
    }

    function downloadJSON(obj, fileName) {
        const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
        const downloadUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = downloadUrl;
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(downloadUrl);
    }

    // 初始化运行
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", createUI);
    } else {
        createUI();
    }
})();