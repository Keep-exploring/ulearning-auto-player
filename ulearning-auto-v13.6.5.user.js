// ==UserScript==
// @name         优学院自动助手（v13.6.5 · 莞工 · 只刷可多次答题的题目）
// @namespace    https://github.com/Keep-exploring/ulearning-auto-player
// @version      13.6.5
// @author       Keep-exploring
// @homepageURL  https://github.com/Keep-exploring/ulearning-auto-player
// @supportURL   https://github.com/Keep-exploring/ulearning-auto-player/issues
// @updateURL    https://raw.githubusercontent.com/Keep-exploring/ulearning-auto-player/main/ulearning-auto-v13.6.5.user.js
// @downloadURL  https://raw.githubusercontent.com/Keep-exploring/ulearning-auto-player/main/ulearning-auto-v13.6.5.user.js
// @license      MIT
// @description  面向东莞理工学院（莞工）优学院 learnCourse 的自动化辅助脚本；仅供学习交流与技术研究，使用前请阅读仓库免责声明，谨慎使用，风险自担。
// @match        *://*.ulearning.cn/learnCourse/*
// @match        *://*.dgut.edu.cn/learnCourse/*
// @run-at       document-end
// @grant        unsafeWindow
// ==/UserScript==

/*
 * 优学院自动助手 v13.6.5
 * 作者 / 官方仓库：Keep-exploring
 * GitHub：https://github.com/Keep-exploring/ulearning-auto-player
 *
 * 声明：非官方项目，仅供学习交流与个人自动化技术研究。
 * 使用前请阅读仓库 README.md、DISCLAIMER.md 和 SECURITY.md。
 * 自动化脚本可能违反学校、课程或平台规则，使用风险自担。
 */
/* ==================== v13.6.5 核心规则 ====================
 *
 * 【刷题策略：先判断，再动手】
 *   1. 可重复刷（不限次数）       → 自动作答；若后台答案没取全，先提交当前已填内容，
 *                                      等批改后再取答案 → 重做 → 重新填写 → 提交；未满分时也可重做。
 *   2. 限制次数，但至少还能答两次 → 自动作答；未满分且仍有两遍机会时重做。
 *   3. 只能作答一次 / 已用完次数   → 直接跳过：不取答案、不选择、不提交。
 *   4. 读不到重复次数 → 按一次性处理并跳过；限次题拿不到答案 → 暂停，不拿有限次数试探。
 *
 * 【怎么判断能否重复刷】
 *   读取页面 Knockout 数据模型里的 questionManyChance、questionLimitChance、
 *   pageElement.usedSubmitChance，以及页面上的「重做」按钮。
 *   只有平台明确允许重做时才自动作答。
 *
 * 【页面类型】
 *   视频页：自动静音、调速、播放；视频完成后才处理同页练习或翻页。
 *   纯文字页：直接下一页。
 *   题目页：兼容练习嵌在图文页里的情况（如“先看资料，下面 1~5 道练习”）。
 *   章节边界：平台“下一页 / 继续下一章”会落到被老师隐藏的章节；v13.1+ 会读取
 *   课程树，跳过 isHide 的章节/小节/页面，直接切到后面最近的可学习章节。
 *   倍速保持：v13.6.5 同时监听 play/playing/ratechange/loadedmetadata/seeked 等事件，
 *   并在每个主循环重新校准 defaultPlaybackRate 与 playbackRate，防止平台播放器把倍速重置为 1x。
 * ======================================================== */

(function () {
    'use strict';

    var W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

    // ========== 日志 ==========
    var LOG_PREFIX = '[优学院v13] ';
    var logHistory = [];
    var currentStatusText = '初始化中...';

    function log(msg) {
        var line = LOG_PREFIX + msg;
        logHistory.push(line);
        if (logHistory.length > 160) logHistory.splice(0, logHistory.length - 160);
        try { console.log(line); } catch (e) { /* ignore */ }
    }
    function error(msg) {
        var line = '[优学院v13错误] ' + msg;
        logHistory.push(line);
        if (logHistory.length > 160) logHistory.splice(0, logHistory.length - 160);
        try { console.error(line); } catch (e) { /* ignore */ }
    }
    function statusTone(text) {
        var s = String(text || '');
        if (/已暂停|失败|错误|异常|未找到/.test(s)) return 'error';
        if (/✅|全部答对|已满分|本轮.*结束/.test(s)) return 'success';
        if (/跳过|一次性|不重做|隐藏|结束/.test(s)) return 'skip';
        if (/正在|读取|获取|重做|跳到|运行中|已填/.test(s)) return 'busy';
        return 'info';
    }

    function setStatus(text) {
        currentStatusText = text;
        try {
            var el = document.getElementById('UL_StatusText');
            if (el) el.textContent = text;
            var box = document.getElementById('UL_StatusBox');
            if (box) box.setAttribute('data-tone', statusTone(text));
        } catch (e) { /* ignore */ }
        try { if (W.__UL_V13__) W.__UL_V13__.status = text; } catch (e) { /* ignore */ }
    }
    try {
        W.__UL_V13__ = { version: '13.6.5', logs: logHistory, status: currentStatusText, config: null, debugReadVisibleAnswer: readVisibleAnswer };
    } catch (e) { /* ignore */ }

    // ========== 配置 ==========
    var DEFAULT_SPEED = 1.5;
    var CHECK_INTERVAL = 1500;
    var NAV_TIMEOUT = 8000;
    var NAV_MAX_STALL = 2;
    var POLICY_GRACE_MS = 2500;
    var RESULT_TIMEOUT = 9000;
    var MAX_REDO_PER_PAGE = 2;
    var CONFIG_KEY = 'UL_Config_v13';

    var config = {
        autoPlay: true,
        autoMute: true,
        autoChangeRate: true,
        speed: DEFAULT_SPEED,
        autoStart: true,
        darkMode: false,

        autoAnswer: true,          // 自动作答总开关（只对可重复刷的题生效）
        autoShowAnswer: true,      // 作答前在题目旁显示正确答案
        autoAnswerChoices: true,
        autoAnswerJudges: true,
        autoAnswerFills: true,
        autoRedoWrong: true        // 已提交但未满分，且平台允许重做 → 自动重做并重刷
    };

    // ========== 状态 ==========
    var mainLoopTimer = null;
    var scriptPaused = false;
    var courseCompleted = false;
    var pauseBtn = null;
    var bannerTimer = null;

    var completeAttempts = 0;
    var navKey = '';
    var navAt = 0;
    var navStalls = 0;

    var pageKey = '';
    var pageEpoch = 0;
    var unknownSince = 0;
    var lastLoggedSig = '';
    var lastJumpKey = '';
    var lastJumpAt = 0;

    var quizBusy = false;
    var jobToken = 0;
    var pendingLeave = false;
    var pendingLeaveKey = '';
    var pendingLeaveReason = '';
    var redoCountByKey = Object.create(null);
    var answerCache = new Map();

    // ========== 基础工具 ==========
    function delay(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    function textOf(el) {
        return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
    }

    function cleanIconText(s) {
        return String(s || '').replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim();
    }

    function isVisible(el) {
        if (!el || !el.isConnected) return false;
        try {
            var r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            var s = W.getComputedStyle(el);
            return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
        } catch (e) {
            try { return el.offsetParent !== null; } catch (e2) { return false; }
        }
    }

    async function waitFor(fn, timeout, interval) {
        var deadline = Date.now() + timeout;
        var step = interval || 250;
        while (Date.now() < deadline) {
            try { if (fn()) return true; } catch (e) { /* ignore */ }
            await delay(step);
        }
        try { return !!fn(); } catch (e) { return false; }
    }

    function un(v) {
        try { return typeof v === 'function' ? v() : v; } catch (e) { return undefined; }
    }

    function arr(v) {
        var x = un(v);
        return Array.isArray(x) ? x : [];
    }

    // ========== Knockout / 页面数据模型 ==========
    var koRef;
    function getKO() {
        if (koRef !== undefined) return koRef;
        koRef = null;
        try {
            if (W.require) {
                var k = W.require('knockout');
                if (k && typeof k.dataFor === 'function' && typeof k.contextFor === 'function') koRef = k;
            }
        } catch (e) { koRef = null; }
        return koRef;
    }
    function koData(el) {
        var k = getKO();
        if (!k || !el) return null;
        try { return k.dataFor(el) || null; } catch (e) { return null; }
    }
    function koContext(el) {
        var k = getKO();
        if (!k || !el) return null;
        try { return k.contextFor(el) || null; } catch (e) { return null; }
    }

    // ========== 当前页面识别 ==========
    function activePageItem() {
        var names = document.querySelectorAll('.page-item .page-name.active');
        for (var i = 0; i < names.length; i++) {
            var it = names[i].closest ? names[i].closest('.page-item') : names[i].parentElement;
            if (it) return it;
        }
        return null;
    }
    function currentPageKey() {
        var it = activePageItem();
        if (it && it.id) return it.id;
        var pe = document.querySelector('.page-element');
        if (pe && pe.id) return pe.id;
        return location.hash || '';
    }
    function currentPageId() {
        var it = activePageItem();
        if (it && it.id) {
            var m = it.id.match(/\d+/);
            if (m) return m[0];
        }
        return '';
    }
    function currentPageName() {
        var n = document.querySelector('.page-item .page-name.active');
        return n ? cleanIconText(n.textContent) : '';
    }

    function refreshPageContext() {
        var key = currentPageKey();
        if (key !== pageKey) {
            pageKey = key;
            pageEpoch++;
            jobToken++;
            quizBusy = false;
            pendingLeave = false;
            pendingLeaveKey = '';
            pendingLeaveReason = '';
            unknownSince = 0;
            completeAttempts = 0;
            navKey = '';
            navAt = 0;
            navStalls = 0;
            lastLoggedSig = '';
            lastJumpKey = '';
            lastJumpAt = 0;
            log('切换页面：' + (currentPageName() || key || '未知页面'));
        }
    }

    // ========== 横幅 / 暂停 / 完成 ==========
    function showBanner(text, color, duration) {
        var el = document.getElementById('UL_Banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'UL_Banner';
            el.style.cssText =
                'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);' +
                'z-index:100000;padding:18px 32px;border-radius:8px;color:#fff;' +
                'font-size:16px;text-align:center;font-family:Arial,sans-serif;' +
                'max-width:580px;line-height:1.6;box-shadow:0 6px 24px rgba(0,0,0,.35);' +
                'white-space:pre-line;pointer-events:none;';
            document.body.appendChild(el);
        }
        el.style.background = color || 'rgba(0,0,0,.85)';
        el.textContent = text;
        clearTimeout(bannerTimer);
        bannerTimer = setTimeout(function () { if (el && el.parentNode) el.remove(); }, duration || 8000);
    }

    function pauseScript(reason) {
        if (scriptPaused) return;
        scriptPaused = true;
        if (pauseBtn) pauseBtn.textContent = '已暂停，点击恢复';
        log('脚本已暂停：' + reason);
        setStatus('已暂停：' + reason);
        showBanner('⏸ 脚本已暂停\n' + reason, 'rgba(180,60,60,.92)', 14000);
    }

    function markCourseComplete(reason) {
        if (courseCompleted) return;
        courseCompleted = true;
        scriptPaused = true;
        if (pauseBtn) pauseBtn.textContent = '已暂停，点击恢复';
        completeAttempts = 0;
        navKey = '';
        navAt = 0;
        navStalls = 0;
        log('判定本轮结束：' + reason);
        setStatus('✅ 本轮学习结束');
        showBanner('✅ 本轮学习结束\n' + reason + '\n\n脚本已自动暂停，可在面板点「恢复」继续。', 'rgba(20,120,60,.92)', 12000);
    }

    // ========== 特殊章节：平台“下一章”会进入被隐藏章节，这里按课程树找下一个可学习页面 ==========
    function getCourseVm() {
        try { return W.koLearnCourseViewModel || null; } catch (e) { return null; }
    }

    function sortNum(v, fallback) {
        var n = Number(un(v));
        return Number.isFinite(n) ? n : (fallback || 0);
    }

    /** 当前页面/所属章节/小节是否被老师隐藏、锁定或不可学习 */
    function currentPageHiddenReason() {
        var vm = getCourseVm();
        if (vm) {
            try {
                var cp = un(vm.currentPage);
                var ch = un(vm.currentChapter);
                var sec = un(vm.currentSection);
                if (cp && flagTrue(un(cp.isHide))) return '页面被隐藏';
                if (ch && flagTrue(un(ch.isHide))) return '章节被隐藏';
                if (sec && flagTrue(un(sec.isHide))) return '小节被隐藏';
            } catch (e) { /* fall through to DOM hint */ }
        }
        try {
            if (/内容已被老师隐藏[，,]?\s*暂时无法学习/.test(document.body.innerText || '')) return '页面提示被老师隐藏';
        } catch (e2) { /* ignore */ }
        return '';
    }

    /**
     * 按 (chapter.sort, section.sort, page.sort) 遍历课程树，
     * 跳过 chapter/section/page 任一层 isHide 的项，返回当前页之后的第一个可学习页面。
     */
    function findNextAccessibleTarget() {
        var vm = getCourseVm();
        if (!vm) return null;
        var course = un(vm.course);
        if (!course) return null;
        var curPage = un(vm.currentPage);
        var curSec = un(vm.currentSection);
        var curCh = un(vm.currentChapter);
        if (!curPage || !curSec || !curCh) return null;
        var curTuple = [sortNum(curCh.sort, 0), sortNum(curSec.sort, 0), sortNum(curPage.sort, 0)];
        var chapters = arr(course.chapters).slice().sort(function (a, b) {
            return sortNum(a ? a.sort : 0, 0) - sortNum(b ? b.sort : 0, 0);
        });

        for (var ci = 0; ci < chapters.length; ci++) {
            var ch = chapters[ci];
            if (!ch || flagTrue(un(ch.isHide))) continue;
            var chSort = sortNum(ch.sort, 0);
            var secs = arr(ch.sections).slice().sort(function (a, b) {
                return sortNum(a ? a.sort : 0, 0) - sortNum(b ? b.sort : 0, 0);
            });
            for (var si = 0; si < secs.length; si++) {
                var sec = secs[si];
                if (!sec || flagTrue(un(sec.isHide))) continue;
                var secSort = sortNum(sec.sort, 0);
                var pages = arr(sec.pages).slice().sort(function (a, b) {
                    return sortNum(a ? a.sort : 0, 0) - sortNum(b ? b.sort : 0, 0);
                });
                for (var pi = 0; pi < pages.length; pi++) {
                    var pg = pages[pi];
                    if (!pg || flagTrue(un(pg.isHide))) continue;
                    var pgSort = sortNum(pg.sort, 0);
                    var after = chSort > curTuple[0] ||
                        (chSort === curTuple[0] && (secSort > curTuple[1] ||
                            (secSort === curTuple[1] && pgSort > curTuple[2])));
                    if (!after) continue;
                    return {
                        page: pg, section: sec, chapter: ch,
                        pageId: String(un(pg.id) || ''),
                        pageName: cleanIconText(un(pg.name) || '') || ('页面' + un(pg.id)),
                        chapterName: cleanIconText(un(ch.name) || '')
                    };
                }
            }
        }
        return null;
    }

    function selectCourseTarget(target) {
        var vm = getCourseVm();
        if (!vm || !target || typeof vm.selectPage !== 'function') return false;
        try {
            vm.selectPage(target.page, target.section, target.chapter);
            return true;
        } catch (e) {
            error('selectPage 切换失败：' + e);
            return false;
        }
    }

    /** 跳转到当前页之后最近的、未被隐藏的可学习章节页面 */
    function jumpToNextAccessible(reason) {
        var key = currentPageKey();
        var now = Date.now();
        if (lastJumpKey === key && now - lastJumpAt < 5000) return false; // 等待上一次跳转生效

        var target = findNextAccessibleTarget();
        if (!target) {
            log('后面没有找到可学习的章节（其余章节被隐藏/没有内容）');
            markCourseComplete('后面没有可学习的章节（隐藏/锁定章节已跳过）');
            return false;
        }

        lastJumpKey = key;
        lastJumpAt = now;
        pendingLeave = false;
        pendingLeaveKey = '';
        pendingLeaveReason = '';
        navKey = '';
        navAt = 0;
        navStalls = 0;
        log('⏭ ' + reason + '：从「' + (currentPageName() || '当前页') + '」跳到下一个可学习章节「' + target.chapterName + ' / ' + target.pageName + '」');
        setStatus('跳到下一个可学习章节：' + target.pageName);
        if (!selectCourseTarget(target)) {
            pauseScript('找到了下一可学习章节，但切换失败：' + target.pageName);
            return false;
        }
        return true;
    }

    // ========== 翻页 ==========
    function btnDisabled(btn) {
        return !!btn.disabled ||
            btn.classList.contains('disabled') ||
            btn.getAttribute('aria-disabled') === 'true';
    }

    function findNextBtn() {
        var sels = ['.next-page-btn', '.mobile-next-page-btn'];
        for (var si = 0; si < sels.length; si++) {
            var list = document.querySelectorAll(sels[si]);
            for (var i = 0; i < list.length; i++) {
                if (isVisible(list[i])) return list[i];
            }
        }
        var all = document.querySelectorAll('a, button, span, div');
        for (var j = 0; j < all.length; j++) {
            var el = all[j];
            if (el.closest && el.closest('#UL_Panel')) continue;
            if (el.children && el.children.length === 0 && isVisible(el)) {
                var t = cleanIconText(el.textContent);
                if (t === '下一页') return el;
            }
        }
        return null;
    }

    function goToNextPage(reason, opts) {
        opts = opts || {};
        if (!config.autoPlay || scriptPaused || courseCompleted) return false;
        if (opts.leaveQuiz) {
            pendingLeave = true;
            pendingLeaveKey = currentPageKey();
            pendingLeaveReason = reason;
        }

        var key = currentPageKey();
        var now = Date.now();
        if (lastJumpKey === key && now - lastJumpAt < 5000) return false; // 正在跳到下一个可学习章节

        if (navKey === key) {
            if (now - navAt < NAV_TIMEOUT) return false; // 等待页面响应
            navStalls++;
            navKey = '';
            navAt = 0;
            log('点击「下一页」后页面未变化（第 ' + navStalls + ' 次）');
            if (navStalls >= NAV_MAX_STALL) {
                markCourseComplete('连续 ' + navStalls + ' 次点击「下一页」后页面没有变化（已到最后一页）');
                return false;
            }
        }

        var btn = findNextBtn();
        if (!btn) {
            completeAttempts++;
            log('未找到翻页按钮（第 ' + completeAttempts + ' 次，来源：' + reason + '）');
            if (completeAttempts >= 3) markCourseComplete('连续 3 次找不到「下一页」按钮');
            return false;
        }
        completeAttempts = 0;

        if (btnDisabled(btn)) {
            markCourseComplete('「下一页」按钮已不可用（已到最后一页）');
            return false;
        }

        var btnText = cleanIconText(btn.textContent);
        if (!opts.leaveQuiz && /本章统计/.test(btnText)) {
            // 平台在章节最后一页把“下一页”改成“本章统计”：点击只会弹统计框，
            // 即使点“继续下一章”也会进入被隐藏章节。这里直接按课程树跳。
            log('检测到下一页按钮是「本章统计」，不点平台下一章，改为寻找下一个可学习章节');
            return jumpToNextAccessible('本章最后一页');
        }

        navKey = key;
        navAt = now;
        btn.click();
        log('点击下一页（来源：' + reason + '，当前页：' + (currentPageName() || key) + '）');
        return true;
    }

    // ========== 视频 ==========
    function videoNodes() {
        return Array.prototype.slice.call(document.querySelectorAll('mediaelementwrapper video:first-child'));
    }

    var lastRateFixLogAt = 0;

    /**
     * 把配置里的静音/倍速重新压到 video 元素上。
     * 优学院的播放器在切源、拖动进度、缓冲恢复、重新播放等时机会把 playbackRate 重置回 1.0；
     * 只监听一次 play 不够，所以 v13.6.5 在多个媒体事件和主循环里都调用这里校准。
     */
    function applyVideoPreferences(v, initial) {
        if (!v) return;
        try {
            if (config.autoMute && !v.muted) v.muted = true;
            if (!config.autoChangeRate) return;

            var target = Number(config.speed);
            if (!Number.isFinite(target) || target <= 0) return;
            if (target > 15) target = 15;
            if (target < 0.25) target = 0.25;

            // 平台切源/load 时可能恢复 defaultPlaybackRate，一并设成目标值
            try {
                if (Math.abs(Number(v.defaultPlaybackRate) - target) > 0.001) v.defaultPlaybackRate = target;
            } catch (eDefault) { /* ignore */ }

            var before = Number(v.playbackRate);
            if (!Number.isFinite(before) || Math.abs(before - target) > 0.001) {
                try { v.playbackRate = target; } catch (eSet) { /* ignore */ }
                // 某些播放器会在本次事件回调结束后才把值改回来，这里再补一次
                if (!Number.isFinite(Number(v.playbackRate)) || Math.abs(Number(v.playbackRate) - target) > 0.001) {
                    try { v.playbackRate = target; } catch (eSet2) { /* ignore */ }
                }
                var now = Date.now();
                if (now - lastRateFixLogAt > 2500) {
                    lastRateFixLogAt = now;
                    if (initial) {
                        log('已设置倍速：' + target + 'x（并锁定 defaultPlaybackRate）');
                    } else if (Number.isFinite(before) && Math.abs(before - target) > 0.001) {
                        log('检测到倍速被平台重置为 ' + before + 'x，已恢复为 ' + target + 'x');
                    }
                }
            }
        } catch (e) {
            /* 媒体元素处于切换瞬间时可能抛错，下一轮或下一次事件会重试 */
        }
    }

    function attachVideoGuards(v) {
        if (!v || v._inited) return;
        v._inited = true;
        var enforce = function () { applyVideoPreferences(v, false); };
        // 平台可能在 play 之后才重置速率；ratechange/timeupdate/loadedmetadata/seeked 等全部兜住
        ['play', 'playing', 'pause', 'waiting', 'ratechange', 'loadedmetadata', 'loadeddata',
            'canplay', 'canplaythrough', 'seeked', 'seeking', 'volumechange', 'durationchange',
            'progress', 'timeupdate'].forEach(function (evt) {
            try { v.addEventListener(evt, enforce); } catch (e) { /* ignore */ }
        });
        v.addEventListener('ended', function () {
            this.dataset.finished = 'true';
            log('视频播放结束');
        });
        applyVideoPreferences(v, true);
        log('初始化视频：已绑定倍速/静音保护');
    }

    function enforceAllVideos() {
        videoNodes().forEach(function (v) {
            if (v && v.isConnected) applyVideoPreferences(v, false);
        });
    }

    function handleVideoPlayback(videos, visible) {
        try {
            var statusSpans = document.querySelectorAll('.video-bottom span:first-child');
            var statusOf = new Map();
            if (statusSpans.length === videos.length) {
                videos.forEach(function (v, i) {
                    var bind = statusSpans[i].getAttribute('data-bind') || '';
                    if (bind.indexOf('finished') >= 0) statusOf.set(v, 'finished');
                    else if (bind.indexOf('viewed') >= 0) statusOf.set(v, 'viewed');
                    else if (bind.indexOf('unviewed') >= 0) statusOf.set(v, 'unviewed');
                });
            }

            completeAttempts = 0;

            // [fix 2026-12-24] 平台同一页可能纵向排多个视频，且播放器同一时间只允许一个视频播放：
            // 若对所有可见视频都调用 play()，会互相把对方暂停（启动一个→平台 pause 另一个→全部停住）。
            // 改为每轮只驱动“第一个还没完成的视频”，它结束后下一轮再驱动下一个。
            var isVideoDone = function (v) {
                return v.dataset.finished === 'true' || v.ended || statusOf.get(v) === 'finished';
            };

            visible.forEach(function (v) {
                if (statusOf.get(v) === 'finished') {
                    if (!v.dataset.finished) {
                        v.dataset.finished = 'true';
                        log('平台标记该视频已完成，跳过');
                    }
                }

                if (!v._inited) attachVideoGuards(v);
                else applyVideoPreferences(v, false); // 每轮主循环都重新校准，防止播放器悄悄改回 1x

                var duration = v.duration;
                if (duration > 0 && v.currentTime >= duration - 0.5 && !v.dataset.finished) {
                    v.dataset.finished = 'true';
                    log('视频完成（进度检测）');
                }
            });

            var activeVideo = visible.find(function (v) { return !isVideoDone(v); }) || null;
            if (activeVideo && activeVideo.paused) {
                var p = activeVideo.play();
                if (p && p.catch) p.catch(function (e) {
                    if (!activeVideo._playErrLogged) {
                        activeVideo._playErrLogged = true;
                        error('视频 play() 被拒绝：' + (e && e.name || e) + '：' + (e && e.message || ''));
                    }
                });
            }

            var allFinished = visible.length > 0 && visible.every(function (v) { return isVideoDone(v); });
            if (allFinished) log('本页视频已全部完成');
            return allFinished;
        } catch (e) {
            error('handleVideoPlayback 异常：' + e);
            return false;
        }
    }


    // ========== 题目规则：能否重复刷 ==========
    function flagTrue(v) {
        if (typeof v === 'number') return v > 0;
        if (typeof v === 'boolean') return v;
        if (typeof v === 'string') {
            var s = v.trim().toLowerCase();
            return s === 'true' || s === '1' || s === 'yes';
        }
        return false;
    }

    function readPolicy(container) {
        var manyRaw;
        var limitRaw;
        var usedRaw = 0;
        var source = '';
        var qv = koData(container);

        if (qv && (('questionManyChance' in qv) || ('questionLimitChance' in qv))) {
            manyRaw = un(qv.questionManyChance);
            limitRaw = un(qv.questionLimitChance);
            var pe = qv.pageElement ? un(qv.pageElement) : null;
            if (pe) usedRaw = un(pe.usedSubmitChance);
            source = 'question-view';
        } else {
            var w = container.querySelector ? container.querySelector('.question-wrapper') : null;
            var c = w ? koContext(w) : null;
            if (c && c.$data) manyRaw = un(c.$data.questionManyChance);
            source = 'question-context';
        }

        var limit = (limitRaw === null || limitRaw === undefined || limitRaw === '') ? null : Number(limitRaw);
        var hasLimit = Number.isFinite(limit) && limit > 0;
        var used = Number(usedRaw);
        if (!Number.isFinite(used) || used < 0) used = 0;
        var many = flagTrue(manyRaw);
        var valid = !((manyRaw === undefined || manyRaw === null) && !hasLimit);
        var remaining = hasLimit ? Math.max(0, limit - used) : Infinity;
        var canRepeat = false;
        var modeLabel;

        if (!valid) {
            modeLabel = '无法读取重复次数（按一次性处理）';
        } else if (hasLimit) {
            // 平台逻辑：有限次数时，剩余 = 限制 - 已用。
            // 只有还剩至少 2 次，才把它当“可重复刷”，避免用掉唯一一次机会。
            canRepeat = remaining >= 2;
            modeLabel = '限制 ' + limit + ' 次，已用 ' + used + ' 次，剩余 ' + remaining + ' 次' +
                (canRepeat ? '（可重复刷）' : '（不足两次，按一次性处理）');
        } else if (many) {
            canRepeat = true;
            modeLabel = '可重复刷（不限次数）';
        } else {
            canRepeat = false;
            modeLabel = '只能作答一次（不可重复）';
        }

        return {
            valid: valid, source: source,
            manyRaw: manyRaw, limitRaw: limitRaw,
            many: many, hasLimit: hasLimit, limit: limit, used: used, remaining: remaining,
            canRepeat: canRepeat, isUnlimited: valid && !hasLimit && many, modeLabel: modeLabel
        };
    }

    // [fix 2026-12-24] 自动重做前对 usedSubmitChance 做二次确认：
    // 平台提交后可能稍晚才刷新已用次数，单次读到“剩余次数足够”可能是旧值。
    // 间隔读取直到连续两次一致（最多读 4 次），再按最新规则决定能否重做。
    async function confirmRedoPolicy(view, label) {
        var prev = readPolicy(view);
        var cur = prev;
        for (var attempt = 0; attempt < 3; attempt++) {
            await delay(attempt === 0 ? 350 : 450);
            cur = readPolicy(view);
            if (prev.valid && cur.valid &&
                Number(prev.used) === Number(cur.used) &&
                prev.limit === cur.limit &&
                prev.many === cur.many &&
                prev.hasLimit === cur.hasLimit) {
                break;
            }
            prev = cur;
        }
        if (cur.valid && cur.hasLimit) {
            log((cur.canRepeat ? '✅ ' : '⛔ ') + label + '：二次确认 usedSubmitChance=' + cur.used +
                '（' + cur.modeLabel + '），' + (cur.canRepeat ? '允许自动重做' : '不自动重做'));
        }
        return cur;
    }

    function getQuestionWrappers(container) {
        return Array.prototype.slice.call(container.querySelectorAll('.question-wrapper')).filter(isVisible);
    }

    function getQuizContainers() {
        var views = Array.prototype.slice.call(document.querySelectorAll('.question-view')).filter(function (v) {
            return isVisible(v) && v.querySelector('.question-wrapper');
        });
        if (!views.length) {
            var ws = Array.prototype.slice.call(document.querySelectorAll('.question-wrapper')).filter(isVisible);
            if (ws.length) {
                ws.forEach(function (w) {
                    var p = (w.closest && (w.closest('.question-view') || w.closest('.page-element'))) || w.parentElement;
                    if (p && views.indexOf(p) < 0) views.push(p);
                });
            }
        }
        return views;
    }

    function hasVisibleSubmit(view) {
        return Array.prototype.slice.call(view.querySelectorAll('.btn-submit')).some(function (b) {
            return isVisible(b) && /提交/.test(textOf(b));
        });
    }

    function isViewFinished(view) {
        var ws = getQuestionWrappers(view);
        // 实测：20 题的大型练习题在全部题目显示 finished/right 后，pageElement.isQuestionComplete() 仍可能返回 false。
        // 因此先以逐题 DOM 状态为准；只有未全部 finished 时才参考 pageElement。
        if (ws.length && ws.every(function (w) { return w.classList.contains('finished'); })) return true;
        try {
            var qv = koData(view);
            var pe = qv && qv.pageElement ? un(qv.pageElement) : null;
            if (pe && typeof pe.isQuestionComplete === 'function') {
                var val = pe.isQuestionComplete();
                if (val === true) return true;
            }
        } catch (e) { /* fallback DOM */ }

        if (ws.length && ws.every(function (w) { return w.classList.contains('finished'); })) return true;

        var hasRedo = Array.prototype.slice.call(view.querySelectorAll('.btn-redo')).some(isVisible);
        return !hasVisibleSubmit(view) && hasRedo;
    }

    function viewAllCorrect(view) {
        var ws = getQuestionWrappers(view);
        return ws.length > 0 && ws.every(function (w) {
            return w.classList.contains('finished') && w.classList.contains('right') && !w.classList.contains('wrong');
        });
    }

    function findVisibleSubmit(view) {
        var btns = Array.prototype.slice.call(view.querySelectorAll('.btn-submit')).filter(function (b) {
            return isVisible(b) && /提交/.test(textOf(b));
        });
        return btns.find(function (b) {
            return /submitQuiz/.test(b.getAttribute('data-bind') || '');
        }) || btns[0] || null;
    }

    function findRedoButton(view) {
        var btns = Array.prototype.slice.call(view.querySelectorAll('.btn-redo')).filter(isVisible);
        return btns.find(function (b) {
            return /redoQuiz/.test(b.getAttribute('data-bind') || '');
        }) || btns[0] || null;
    }

    // ========== 答案读取与格式转换 ==========
    function getApiParentId(q) {
        var pid = currentPageId();
        if (pid) return pid;
        try {
            var mid = q ? un(q.pageId) : null;
            if (mid !== null && mid !== undefined && String(mid).trim()) {
                var m = String(mid).match(/\d+/);
                if (m) return m[0];
            }
        } catch (e) { /* ignore */ }
        return '';
    }

    async function fetchJson(url, timeoutMs) {
        var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = setTimeout(function () {
            try { if (controller) controller.abort(); } catch (e) { /* ignore */ }
        }, timeoutMs);
        try {
            var fn = (W.fetch ? W.fetch.bind(W) : fetch);
            var opts = {
                method: 'GET',
                credentials: 'include',
                headers: { 'Accept': 'application/json, text/plain, */*' }
            };
            if (controller) opts.signal = controller.signal;
            var resp = await fn(url, opts);
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            var txt = await resp.text();
            if (!txt || !txt.trim()) throw new Error('空响应');
            return JSON.parse(txt);
        } finally {
            clearTimeout(timer);
        }
    }

    async function getCorrectAnswer(qid, q) {
        // [fix 2026-12-24] 缓存保存 { ans, src }：src 记录来源（api / model / visible）。
        // 错题只失效对应题的缓存，不整表清空；从批改页抄到的 visible 答案在重做前保留。
        var cachedAnswer = answerCache.get(qid);
        if (cachedAnswer) {
            if (cachedAnswer && typeof cachedAnswer === 'object' && !Array.isArray(cachedAnswer) && 'ans' in cachedAnswer) return cachedAnswer.ans;
            return cachedAnswer;
        }

        var result = null;
        var resultSource = '';
        var errs = [];
        var parentId = getApiParentId(q);
        var urls = [];
        if (parentId) {
            urls.push(location.origin + '/uaapi/questionAnswer/' + encodeURIComponent(qid) + '?parentId=' + encodeURIComponent(parentId));
        }
        urls.push('https://api.ulearning.cn/questionAnswer/' + encodeURIComponent(qid) +
            (parentId ? '?parentId=' + encodeURIComponent(parentId) : ''));

        for (var ui = 0; ui < urls.length && !result; ui++) {
            for (var attempt = 0; attempt < 2 && !result; attempt++) {
                try {
                    var j = await fetchJson(urls[ui], 8000);
                    var list = j ? j.correctAnswerList : null;
                    if (Array.isArray(list) && list.length) {
                        result = list;
                        resultSource = 'api';
                    } else if (list !== null && list !== undefined && typeof list !== 'object' && String(list).trim() !== '') {
                        result = [list];
                        resultSource = 'api';
                    } else if (j && j.correctReply !== null && j.correctReply !== undefined && String(j.correctReply).trim() !== '') {
                        result = [j.correctReply];
                        resultSource = 'api';
                    }
                    if (!result) errs.push('空答案');
                } catch (e) {
                    errs.push(String(e && e.message || e));
                }
                if (!result) await delay(350 * (attempt + 1));
            }
        }

        if (!result && q) {
            var vmAns = un(q.correctAnswer);
            if (Array.isArray(vmAns) && vmAns.length) result = vmAns;
            else if (vmAns !== null && vmAns !== undefined && vmAns !== '' && typeof vmAns !== 'object') result = [vmAns];
            else if (typeof vmAns === 'boolean') result = [vmAns];
        }

        if (result && !resultSource) resultSource = 'model';
        if (result) {
            answerCache.set(qid, { ans: result, src: resultSource || 'model' });
            return result;
        }
        error('获取答案失败（' + qid + '）：' + errs.slice(-2).join(' | '));
        return null;
    }

    // [fix 2026-12-24] 提交后未全部答对时调用：只让“错题/未答对题”的答案缓存失效，答对的题保留；
    // src === 'visible'（批改后从页面抄到的正确答案）不删，避免打断“先提交→抄答案→重做”的兜底链。
    function invalidateWrongAnswerCache(view) {
        var ws = getQuestionWrappers(view);
        var removed = [];
        var keptVisible = 0;
        for (var i = 0; i < ws.length; i++) {
            var w = ws[i];
            var ok = w.classList.contains('right') && !w.classList.contains('wrong');
            if (ok) continue;
            var q = getQuestionModel(w);
            var qid = getQuestionId(w, q);
            if (!qid) continue;
            var hit = answerCache.get(qid);
            if (!hit) continue;
            var src = (hit && typeof hit === 'object' && !Array.isArray(hit) && 'ans' in hit) ? hit.src : 'unknown';
            if (src === 'visible') { keptVisible++; continue; }
            answerCache.delete(qid);
            removed.push(qid + '(' + src + ')');
        }
        if (removed.length || keptVisible) {
            log('🧹 错题缓存失效：清除 ' + removed.length + ' 条' + (removed.length ? '（' + removed.join('、') + '）' : '') +
                (keptVisible ? '，保留批改页答案 ' + keptVisible + ' 条' : ''));
        }
    }

    function flattenAnswerValues(ans) {
        var out = [];
        (function walk(v) {
            if (v === null || v === undefined) return;
            if (Array.isArray(v)) {
                v.forEach(walk);
                return;
            }
            if (typeof v === 'object') {
                var keys = ['value', 'text', 'answer', 'content'];
                for (var i = 0; i < keys.length; i++) {
                    if (keys[i] in v) { walk(v[keys[i]]); return; }
                }
                return;
            }
            out.push(v);
        })(ans);
        return out;
    }

    function stripHtml(value) {
        var s = String(value === null || value === undefined ? '' : value).replace(/\\r\\n|\\n|\\r/g, ' ');
        var div = document.createElement('div');
        div.innerHTML = s;
        return String(div.textContent || div.innerText || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function parseChoiceLetters(ans) {
        var vals = flattenAnswerValues(ans);
        var set = new Set();
        vals.forEach(function (raw) {
            var s = stripHtml(raw).toUpperCase().replace(/\s+/g, '');
            if (!s) return;
            if (/^[A-Z]$/.test(s)) {
                set.add(s);
            } else if (/^[A-Z](?:[,，、;；/|][A-Z])+$/.test(s)) {
                s.split(/[^A-Z]+/).forEach(function (x) { if (x) set.add(x); });
            }
        });
        return Array.from(set).sort();
    }

    function parseJudgeValue(ans) {
        var vals = flattenAnswerValues(ans);
        if (!vals.length) return null;
        var v = vals[0];
        if (typeof v === 'boolean') return v;
        var s = String(v).trim().toLowerCase().replace(/[\s。.!！]/g, '');
        if (['true', '1', 't', 'yes', 'y', '对', '正确', '是', '√', 'right'].indexOf(s) >= 0) return true;
        if (['false', '0', 'f', 'no', 'n', '错', '错误', '否', '×', 'wrong'].indexOf(s) >= 0) return false;
        return null;
    }

    function parseFillValues(ans) {
        var vals = flattenAnswerValues(ans).map(stripHtml).filter(function (s) { return s !== ''; });
        return vals;
    }

    // 提交后页面会展示“正确答案：...”，当接口和模型都取不到时从可见区域兜底读取。
    function readVisibleAnswer(wrapper, kind) {
        try {
            var areas = Array.prototype.slice.call(wrapper.querySelectorAll('.correct-answer-area'));
            var area = areas.find(isVisible) || areas[0];
            if (!area) return null;
            var raw = String(area.innerText || area.textContent || '').replace(/\u00a0/g, ' ');
            var text = raw.replace(/^\s*正确答案\s*[:：]\s*/, '').replace(/\s+/g, ' ').trim();
            if (!text || /^(null|undefined)$/i.test(text)) return null;

            if (kind === 'single' || kind === 'multi') {
                var letters = parseChoiceLetters([text]);
                if (!letters.length) {
                    // 兜底：提交后正确选项的 .checkbox 会带 right 类（优学院当前页面实测）。
                    var items = Array.prototype.slice.call(wrapper.querySelectorAll('.choice-item')).filter(isVisible);
                    items.forEach(function (it, idx) {
                        var mark = it.querySelector('.checkbox.right, .right');
                        if (!mark || !isVisible(mark)) return;
                        var op = it.querySelector('.option');
                        var s = cleanIconText(textOf(op)).toUpperCase().replace(/[^A-Z]/g, '');
                        if (s.length > 1) s = s.charAt(0);
                        if (!s) s = String.fromCharCode(65 + idx);
                        letters.push(s);
                    });
                    letters = Array.from(new Set(letters)).sort();
                }
                return letters.length ? letters : null;
            }

            if (kind === 'judge') {
                var jv = parseJudgeValue([text]);
                if (jv === null) {
                    var yes = /(正确|答对|^对$|^是$|true|√)/i.test(text);
                    var no = /(错误|答错|^错$|^否$|false|×)/i.test(text);
                    if (yes && !no) jv = true;
                    else if (no && !yes) jv = false;
                }
                return jv === null ? null : [jv];
            }

            if (kind === 'fill') {
                var vals = parseFillValues([text]);
                if (!vals.length) return null;
                var inputs = wrapper.querySelectorAll('textarea, input.blank-input, input[type="text"], input:not([type]), [contenteditable="true"]');
                if (inputs.length > 1 && vals.length === 1) {
                    var parts = String(vals[0]).split(/\s*(?:\|\|\||;|；|\n)\s*/).map(function (x) { return x.trim(); }).filter(function (x) { return x !== ''; });
                    if (parts.length === inputs.length) return parts;
                }
                return vals;
            }
            return null;
        } catch (e) {
            error('读取页面可见答案异常：' + (e && e.message || e));
            return null;
        }
    }

    function valueOfInput(el) {
        return String(el && el.value !== undefined && el.value !== null ? el.value : '');
    }

    function setNativeValue(el, text) {
        try {
            var proto = Object.getPrototypeOf(el);
            var desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, text);
            else el.value = text;
        } catch (e) {
            el.value = text;
        }
    }

    // ========== 填答案 ==========
    function isChoiceSelected(item) {
        var cb = item.querySelector('.checkbox');
        if (cb) {
            if (cb.classList.contains('selected') || cb.classList.contains('checked')) return true;
            if ((cb.getAttribute('aria-label') || '').indexOf('已选中') >= 0) return true;
        }
        if (item.classList.contains('selected')) return true;
        return false;
    }

    function clickChoice(item) {
        var target = item.querySelector('.checkbox') || item.querySelector('.choice-btn') || item;
        target.click();
    }

    async function applyChoiceAnswer(wrapper, letters, kind) {
        // [fix 2026-12-24] 页面刚重做/重绘或题目在视口外时，选项可能短暂无尺寸或尚未渲染。
        // 先等待选项可见；仍不可见时把题目滚入视口再试，避免偶发“没有找到可见选项”。
        var items = [];
        for (var lookA = 0; lookA < 8; lookA++) {
            items = Array.prototype.slice.call(wrapper.querySelectorAll('.choice-item')).filter(isVisible);
            if (items.length) break;
            if (lookA === 1 && wrapper.scrollIntoView) {
                try { wrapper.scrollIntoView({ block: 'center' }); } catch (eScroll) { try { wrapper.scrollIntoView(); } catch (eScroll2) { /* ignore */ } }
            }
            await delay(200);
        }
        if (!items.length) return { ok: false, reason: '没有找到可见选项' };

        var infos = items.map(function (it, idx) {
            var op = it.querySelector('.option');
            var l = cleanIconText(textOf(op)).toUpperCase().replace(/[^A-Z]/g, '');
            if (l.length > 1) l = l.charAt(0);
            if (!l) l = String.fromCharCode(65 + idx);
            return { item: it, letter: l };
        });
        var byLetter = {};
        infos.forEach(function (x) { byLetter[x.letter] = x.item; });
        for (var i = 0; i < letters.length; i++) {
            if (!byLetter[letters[i]]) return { ok: false, reason: '选项中没有 ' + letters[i] };
        }

        if (kind === 'single') {
            if (letters.length !== 1) return { ok: false, reason: '单选题答案不是单个字母：' + letters.join(',') };
            var target = byLetter[letters[0]];
            if (!isChoiceSelected(target)) {
                clickChoice(target);
                await delay(200);
            }
            if (!isChoiceSelected(target)) {
                await delay(250);
                if (!isChoiceSelected(target)) clickChoice(target);
                await delay(250);
            }
            if (!isChoiceSelected(target)) return { ok: false, reason: '点击后选项 ' + letters[0] + ' 仍未选中' };
            return { ok: true };
        }

        // 多选题 / 不定项：精确选成「应选的都选、不应选的都不选」
        var wanted = new Set(letters);
        for (var pass = 0; pass < 2; pass++) {
            for (var j = 0; j < infos.length; j++) {
                var want = wanted.has(infos[j].letter);
                var sel = isChoiceSelected(infos[j].item);
                if (want !== sel) {
                    clickChoice(infos[j].item);
                    await delay(130);
                }
            }
            await delay(180);
            var okNow = infos.every(function (x) { return isChoiceSelected(x.item) === wanted.has(x.letter); });
            if (okNow) return { ok: true };
        }
        var bad = infos.filter(function (x) { return isChoiceSelected(x.item) !== wanted.has(x.letter); })
            .map(function (x) { return x.letter + (wanted.has(x.letter) ? '(未选中)' : '(多选了)'); });
        return { ok: false, reason: '选项状态不对：' + bad.join('、') };
    }

    function isBtnSelected(btn) {
        return btn.classList.contains('selected') || btn.classList.contains('active') ||
            btn.getAttribute('aria-pressed') === 'true' || btn.getAttribute('aria-checked') === 'true' ||
            /已选中/.test(btn.getAttribute('aria-label') || '');
    }

    async function applyJudgeAnswer(wrapper, wantTrue) {
        // [fix 2026-12-24] 同 applyChoiceAnswer：等待选项可见，必要时把题目滚入视口再检测。
        var btns = [];
        for (var lookJ = 0; lookJ < 8; lookJ++) {
            btns = Array.prototype.slice.call(wrapper.querySelectorAll('.choice-btn')).filter(isVisible);
            if (btns.length >= 2) break;
            if (lookJ === 1 && wrapper.scrollIntoView) {
                try { wrapper.scrollIntoView({ block: 'center' }); } catch (eScrollJ) { try { wrapper.scrollIntoView(); } catch (eScrollJ2) { /* ignore */ } }
            }
            await delay(200);
        }
        if (btns.length >= 2) {
            var texts = btns.map(function (b) { return cleanIconText(b.textContent); });
            var ti = -1, fi = -1;
            texts.forEach(function (t, idx) {
                if (ti < 0 && /^(正确|对|是|true|√|t)$/i.test(t)) ti = idx;
                if (fi < 0 && /^(错误|错|否|false|×|x|f)$/i.test(t)) fi = idx;
            });
            if (ti < 0 || fi < 0) { ti = 0; fi = 1; }
            var target = btns[wantTrue ? ti : fi];
            if (!isBtnSelected(target)) {
                target.click();
                await delay(200);
            }
            if (!isBtnSelected(target)) {
                await delay(250);
                if (!isBtnSelected(target)) target.click();
                await delay(250);
            }
            if (!isBtnSelected(target)) return { ok: false, reason: '点击后判断选项仍未选中' };
            return { ok: true };
        }

        // 兼容：判断题也渲染成 .choice-item 的站点
        var items = [];
        for (var lookJ3 = 0; lookJ3 < 5; lookJ3++) {
            items = Array.prototype.slice.call(wrapper.querySelectorAll('.choice-item')).filter(isVisible);
            if (items.length) break;
            if (lookJ3 === 1 && wrapper.scrollIntoView) {
                try { wrapper.scrollIntoView({ block: 'center' }); } catch (eScrollJ3) { /* ignore */ }
            }
            await delay(200);
        }
        if (items.length) {
            var trueItem = items.find(function (it) { return /(正确|^对$|^是$|true|√)/i.test(cleanIconText(textOf(it))); });
            var falseItem = items.find(function (it) { return /(错误|^错$|^否$|false|×)/i.test(cleanIconText(textOf(it))); });
            if (trueItem && falseItem) {
                var tItem = wantTrue ? trueItem : falseItem;
                if (!isChoiceSelected(tItem)) { clickChoice(tItem); await delay(220); }
                if (isChoiceSelected(tItem)) return { ok: true };
            }
        }
        return { ok: false, reason: '未找到判断题选项（.choice-btn / .choice-item）' };
    }

    async function applyFillAnswer(wrapper, values) {
        var inputs = Array.prototype.slice.call(
            wrapper.querySelectorAll('textarea, input.blank-input, input[type="text"], input:not([type])')
        ).filter(function (el) { return isVisible(el) && !el.disabled && !el.readOnly; });

        if (!inputs.length) {
            var editables = Array.prototype.slice.call(wrapper.querySelectorAll('[contenteditable="true"]')).filter(isVisible);
            if (editables.length && values.length) {
                for (var e = 0; e < editables.length; e++) {
                    if (e >= values.length) break;
                    editables[e].textContent = values[e];
                    try { editables[e].dispatchEvent(new Event('input', { bubbles: true })); } catch (err) { /* ignore */ }
                    try { editables[e].dispatchEvent(new Event('change', { bubbles: true })); } catch (err2) { /* ignore */ }
                    await delay(90);
                }
                return { ok: true };
            }
            return { ok: false, reason: '没有找到可见的填空输入框' };
        }

        var vals = values.slice();
        if (inputs.length > 1 && vals.length === 1) {
            var parts = String(vals[0]).split(/\s*(?:\|\|\||;|；)\s*/).filter(function (x) { return x !== ''; });
            if (parts.length === inputs.length) vals = parts;
        }
        if (vals.length < inputs.length) {
            return { ok: false, reason: '答案数量(' + vals.length + ')少于填空数(' + inputs.length + ')' };
        }

        for (var i = 0; i < inputs.length; i++) {
            var el = inputs[i];
            var text = String(vals[i]);
            setNativeValue(el, text);
            try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (err) { /* ignore */ }
            try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (err) { /* ignore */ }
            try { el.dispatchEvent(new Event('keyup', { bubbles: true })); } catch (err) { /* ignore */ }
            try { el.dispatchEvent(new Event('blur', { bubbles: true })); } catch (err) { /* ignore */ }
            await delay(100);
            if (valueOfInput(el) !== text) {
                setNativeValue(el, text);
                try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (err) { /* ignore */ }
                try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (err) { /* ignore */ }
                await delay(100);
            }
            if (valueOfInput(el) !== text) return { ok: false, reason: '第 ' + (i + 1) + ' 个空写入后校验失败' };
        }
        return { ok: true };
    }

    function classifyQuestion(q, wrapper) {
        var typeVal = q ? un(q.type) : undefined;
        var type = Number(typeVal);
        var tagEl = wrapper.querySelector('.question-type-tag');
        var tag = tagEl ? cleanIconText(tagEl.textContent) : '';

        if (type === 1 || /单选/.test(tag)) return 'single';
        if (type === 2 || /多选/.test(tag)) return 'multi';
        if (type === 4 || /判断/.test(tag)) return 'judge';
        if (type === 3 || type === 5 || /填空|简答|问答|计算|论述|名词解释/.test(tag)) return 'fill';

        if (wrapper.querySelector('.choice-btn')) return 'judge';
        if (wrapper.querySelector('.choice-item')) {
            return wrapper.querySelector('.checkbox.radio') ? 'single' : 'multi';
        }
        if (wrapper.querySelector('textarea, .blank-input, input[type="text"]')) return 'fill';
        return 'unknown';
    }

    function typeEnabled(kind) {
        if (kind === 'single' || kind === 'multi') return !!config.autoAnswerChoices;
        if (kind === 'judge') return !!config.autoAnswerJudges;
        if (kind === 'fill') return !!config.autoAnswerFills;
        return false;
    }

    function getQuestionModel(wrapper) {
        var c = koContext(wrapper);
        if (c && c.$data) return un(c.$data.question) || null;
        return null;
    }

    function getQuestionId(wrapper, q) {
        try {
            if (q) {
                var id = un(q.id);
                if (id !== null && id !== undefined && String(id).trim() !== '') return String(id).trim();
            }
        } catch (e) { /* ignore */ }
        var m = String(wrapper.id || '').match(/^question(.+)$/);
        return m ? m[1] : '';
    }

    function showAnswerHint(wrapper, qid, text) {
        try {
            var id = 'ul-ans-' + qid;
            if (document.getElementById(id)) return;
            var title = wrapper.querySelector('.question-title-html') || wrapper.querySelector('.question-title-text');
            if (!title) return;
            var span = document.createElement('span');
            span.id = id;
            span.style.cssText = 'color:#e53935;font-weight:600;margin-left:8px;';
            span.textContent = '答案：' + text;
            if (title.parentNode) title.parentNode.insertBefore(span, title.nextSibling);
        } catch (e) { /* ignore */ }
    }

    async function applyAllAnswers(view, policy, epoch, token) {
        var wrappers = getQuestionWrappers(view);
        if (!wrappers.length) return { ok: false, reason: '没有找到可见题目' };
        var todo = wrappers.filter(function (w) { return !w.classList.contains('finished'); });
        if (!todo.length) return { ok: false, reason: '没有待作答的题目' };

        // [fix 2026-12-24] 混合状态：题组里已有部分题被批改过（例如历史提交留下的 wrong 题），
        // 而另一部分还没作答。此时若只补未完成的题再提交，旧错题依然保留，必然“仍有错题”。
        // 平台允许重做时，先点「重做」把整组重置，再对整组重新作答。
        var alreadyGraded = wrappers.filter(function (w) { return w.classList.contains('finished'); });
        if (alreadyGraded.length && policy && policy.canRepeat) {
            var firstW0 = wrappers[0];
            var redoKey0 = currentPageKey() + '|' + (firstW0 ? firstW0.id : '');
            var usedRedo0 = redoCountByKey[redoKey0] || 0;
            var redoBtn0 = findRedoButton(view);
            if (redoBtn0 && usedRedo0 < MAX_REDO_PER_PAGE) {
                var confirmed0 = await confirmRedoPolicy(view, '混合状态重做');
                if (token !== jobToken || epoch !== pageEpoch || scriptPaused) {
                    return { ok: false, canceled: true, reason: '任务已取消' };
                }
                if (!confirmed0.valid || !confirmed0.canRepeat) {
                    return { ok: false, reason: '重做前二次确认 usedSubmitChance 未通过（' +
                        (confirmed0.valid ? confirmed0.modeLabel : '无法读取重复次数') + '），不自动重做' };
                }
                var gradedWrong0 = alreadyGraded.filter(function (w) {
                    return !(w.classList.contains('right') && !w.classList.contains('wrong'));
                }).length;
                redoCountByKey[redoKey0] = usedRedo0 + 1;
                log('♻ 题组中有 ' + alreadyGraded.length + ' 题已是已批改状态（其中错题 ' + gradedWrong0 +
                    ' 题），先点击「重做」重置整组，本页第 ' + (usedRedo0 + 1) + ' 次');
                setStatus('检测到题组部分题已批改，正在重做并重刷整组...');
                redoBtn0.click();
                var resetOk0 = await waitFor(function () {
                    return token !== jobToken || epoch !== pageEpoch || scriptPaused ||
                        (!isViewFinished(view) && !!findVisibleSubmit(view));
                }, 6000, 250);
                if (token !== jobToken || epoch !== pageEpoch || scriptPaused) {
                    return { ok: false, canceled: true, reason: '任务已取消' };
                }
                if (!resetOk0) return { ok: false, reason: '点击「重做」后题目没有恢复到可作答状态' };
                await delay(500);
                var policyAfter0 = readPolicy(view);
                if (policyAfter0.valid && !policyAfter0.canRepeat) {
                    return { ok: false, reason: '重做后平台规则不再是可重复刷，已停止以免消耗次数' };
                }
                wrappers = getQuestionWrappers(view);
                todo = wrappers.filter(function (w) { return !w.classList.contains('finished'); });
                if (!todo.length) return { ok: false, reason: '重做后没有待作答的题目' };
            }
        }

        var done = [];
        for (var wi = 0; wi < todo.length; wi++) {
            if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return { ok: false, canceled: true, reason: '任务已取消' };
            var wrapper = todo[wi];
            var q = getQuestionModel(wrapper);
            var qid = getQuestionId(wrapper, q);
            if (!qid) return { ok: false, reason: '第 ' + (wi + 1) + ' 题无法读取题目 ID' };

            var kind = classifyQuestion(q, wrapper);
            if (kind === 'unknown') return { ok: false, reason: '题目 ' + qid + ' 题型无法识别' };
            if (!typeEnabled(kind)) return { ok: false, reason: '题型已在面板中关闭：' + kind + '（' + qid + '）' };

            var ans = await getCorrectAnswer(qid, q);
            if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return { ok: false, canceled: true, reason: '任务已取消' };
            if (!ans || (Array.isArray(ans) && ans.length === 0)) {
                return { ok: false, missingAnswer: true, missingQid: qid, filledCount: done.length, reason: '未获取到题目 ' + qid + ' 的正确答案' };
            }

            var res;
            var display = '';
            if (kind === 'single' || kind === 'multi') {
                var letters = parseChoiceLetters(ans);
                if (!letters.length) return { ok: false, reason: '题目 ' + qid + ' 的答案格式无法识别：' + JSON.stringify(ans) };
                display = letters.join(',');
                res = await applyChoiceAnswer(wrapper, letters, kind);
            } else if (kind === 'judge') {
                var jv = parseJudgeValue(ans);
                if (jv === null) return { ok: false, reason: '题目 ' + qid + ' 的判断题答案无法识别：' + JSON.stringify(ans) };
                display = jv ? '正确' : '错误';
                res = await applyJudgeAnswer(wrapper, jv);
            } else {
                var fv = parseFillValues(ans);
                if (!fv.length) return { ok: false, reason: '题目 ' + qid + ' 的填空/简答答案为空' };
                display = fv.join('；');
                res = await applyFillAnswer(wrapper, fv);
            }

            if (!res.ok) return { ok: false, reason: '第 ' + (wi + 1) + ' 题填写失败：' + res.reason };
            if (config.autoShowAnswer) showAnswerHint(wrapper, qid, display);
            log('已填第 ' + (wi + 1) + '/' + todo.length + ' 题（' + kind + '，' + qid + '）：' + display);
            done.push({ qid: qid, kind: kind });
            await delay(140);
        }

        if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return { ok: false, canceled: true, reason: '任务已取消' };
        await delay(300);

        var submitBtn = findVisibleSubmit(view);
        if (!submitBtn) return { ok: false, reason: '题目已填好，但没有找到可见的「提交」按钮，未提交' };
        log('点击「提交」（共 ' + done.length + ' 题，规则：' + policy.modeLabel + '）');
        submitBtn.click();

        var finished = await waitFor(function () {
            return token !== jobToken || epoch !== pageEpoch || scriptPaused || isViewFinished(view);
        }, RESULT_TIMEOUT, 300);
        if (token !== jobToken || epoch !== pageEpoch) return { ok: false, canceled: true, reason: '任务已取消' };
        if (scriptPaused) return { ok: false, canceled: true, reason: '脚本已暂停' };
        if (!finished) return { ok: false, reason: '提交后 ' + Math.round(RESULT_TIMEOUT / 1000) + ' 秒内没有等到批改结果，未继续操作' };

        await delay(300);
        var allRight = viewAllCorrect(view);
        if (!allRight) {
            var ws = getQuestionWrappers(view);
            var wrong = ws.filter(function (w) { return !(w.classList.contains('right') && !w.classList.contains('wrong')); }).length;
            return { ok: true, allRight: false, wrongCount: wrong, count: done.length };
        }
        return { ok: true, allRight: true, count: done.length };
    }

    // 不限次数题组的补答流程：提交本次已填内容 → 再取答案 → 重做 → 重新填写 → 重新提交
    async function recoverUnlimitedMissingAnswers(view, policy, epoch, token) {
        var firstW = getQuestionWrappers(view)[0];
        var redoKey = currentPageKey() + '|' + (firstW ? firstW.id : '');
        var usedRedo = redoCountByKey[redoKey] || 0;
        if (usedRedo >= MAX_REDO_PER_PAGE) {
            return { ok: false, reason: '不限次数补答：同一题组已自动重做 ' + usedRedo + ' 次仍未完成' };
        }

        var submitBtn = findVisibleSubmit(view);
        if (!submitBtn) {
            return { ok: false, reason: '不限次数补答：答案未获取全，且没有找到可见的「提交」按钮，未首次提交' };
        }

        log('♻ 不限次数补答：答案未获取全，先提交当前已填内容，等待批改后再取答案并重做');
        setStatus('可多次答题的题目：答案未获取全，先提交一次...');
        submitBtn.click();

        var finished = await waitFor(function () {
            return token !== jobToken || epoch !== pageEpoch || scriptPaused || isViewFinished(view);
        }, RESULT_TIMEOUT, 300);
        if (token !== jobToken || epoch !== pageEpoch) return { ok: false, canceled: true, reason: '任务已取消' };
        if (scriptPaused) return { ok: false, canceled: true, reason: '脚本已暂停' };
        if (!finished) return { ok: false, reason: '不限次数补答：首次提交后 ' + Math.round(RESULT_TIMEOUT / 1000) + ' 秒内没有等到批改结果' };

        await delay(400);
        if (viewAllCorrect(view)) {
            log('♻ 不限次数补答：首次提交后已判定全对，无需重做');
            return { ok: true, allRight: true, count: getQuestionWrappers(view).length, probeOnly: true };
        }

        // 按用户要求：第一次提交之后、点重做之前，再读取后台/页面答案。
        // [fix 2026-12-24] 先让本次提交判错的题目缓存失效（答对题与 visible 来源保留），重读时才能拿到新答案。
        invalidateWrongAnswerCache(view);
        var ws = getQuestionWrappers(view);
        var ready = 0;
        var fromVisible = 0;
        for (var i = 0; i < ws.length; i++) {
            if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return { ok: false, canceled: true, reason: '任务已取消' };
            var q = getQuestionModel(ws[i]);
            var qid = getQuestionId(ws[i], q);
            if (!qid) return { ok: false, reason: '不限次数补答：第 ' + (i + 1) + ' 题无法读取题目 ID' };
            var ans = await getCorrectAnswer(qid, q);
            if (!ans || (Array.isArray(ans) && ans.length === 0)) {
                var kind = classifyQuestion(q, ws[i]);
                var visible = readVisibleAnswer(ws[i], kind);
                if (visible) {
                    ans = visible;
                    answerCache.set(qid, { ans: ans, src: 'visible' });
                    fromVisible++;
                    log('👁 题目 ' + qid + ' 接口/模型仍取不到，已从提交后的可见页面读取正确答案：' + JSON.stringify(ans));
                }
            }
            if (!ans || (Array.isArray(ans) && ans.length === 0)) {
                return { ok: false, reason: '不限次数补答：首次提交后接口、模型和可见页面均未取到题目 ' + qid + ' 的正确答案' };
            }
            ready++;
        }
        log('♻ 首次提交后已获取到全部 ' + ready + ' 题答案（其中页面可见答案兜底 ' + fromVisible + ' 题），准备点击「重做」重新填写');

        var redoBtn = findRedoButton(view);
        if (!redoBtn) return { ok: false, reason: '不限次数补答：已获取到答案，但没有找到可见的「重做」按钮' };
        redoCountByKey[redoKey] = usedRedo + 1;
        log('🔁 不限次数补答：点击「重做」，本页第 ' + (usedRedo + 1) + ' 次');
        setStatus('可多次答题的题目：已获取答案，正在重做并重新填写...');
        redoBtn.click();

        var resetOk = await waitFor(function () {
            return token !== jobToken || epoch !== pageEpoch || scriptPaused ||
                (!isViewFinished(view) && !!findVisibleSubmit(view));
        }, 6000, 250);
        if (token !== jobToken || epoch !== pageEpoch) return { ok: false, canceled: true, reason: '任务已取消' };
        if (scriptPaused) return { ok: false, canceled: true, reason: '脚本已暂停' };
        if (!resetOk) return { ok: false, reason: '不限次数补答：点击「重做」后题目没有恢复到可作答状态' };

        await delay(500);
        var policyAfter = readPolicy(view);
        if (!policyAfter.valid || !policyAfter.isUnlimited) {
            return { ok: false, reason: '不限次数补答：重做后平台规则不再是「不限次数」，已停止以免消耗有限次数' };
        }

        var res2 = await applyAllAnswers(view, policyAfter, epoch, token);
        if (res2.ok && res2.allRight) {
            res2.recovered = true;
            log('✅ 不限次数补答成功：提交→获取答案→重做→重新填写→已满分');
        }
        return res2;
    }

    // ========== 每页题目主流程 ==========
    function noteDecision(key, d) {
        var first = getQuestionWrappers(d.view)[0];
        var sig = key + '|' + (first ? first.id : '') + '|' + d.finished + '|' + (d.correct ? 'right' : 'not-right') + '|' + d.policy.modeLabel;
        if (sig === lastLoggedSig) return;
        lastLoggedSig = sig;
        var stateText = d.finished ? (d.correct ? '已提交且全对' : '已提交但未满分') : '尚未完成';
        log('题目规则：' + d.policy.modeLabel + '；共 ' + getQuestionWrappers(d.view).length + ' 题；状态：' + stateText);
    }

    function handleQuizViews(views) {
        var key = currentPageKey();
        var now = Date.now();
        var decisions = views.map(function (view) {
            return { view: view, policy: readPolicy(view), finished: isViewFinished(view), correct: false };
        });
        decisions.forEach(function (d) {
            if (d.finished) d.correct = viewAllCorrect(d.view);
        });

        var invalid = decisions.filter(function (d) { return !d.policy.valid; });
        if (invalid.length) {
            if (!unknownSince) unknownSince = now;
            if (now - unknownSince < POLICY_GRACE_MS) {
                setStatus('正在读取题目重复次数...');
                return;
            }
        } else {
            unknownSince = 0;
        }

        decisions.forEach(function (d) { noteDecision(key, d); });

        var autoOn = !!config.autoAnswer;

        // 1) 未完成但不可重复 / 总开关关闭 → 直接跳过，绝不提交
        for (var i = 0; i < decisions.length; i++) {
            var d = decisions[i];
            if (!d.finished && !(autoOn && d.policy.canRepeat)) {
                var why = !autoOn ? '自动作答总开关关闭' : ('规则：' + d.policy.modeLabel);
                log('⏭ 跳过本页题目：不取答案、不选择、不提交（' + why + '）');
                setStatus('已跳过：' + d.policy.modeLabel);
                pendingLeave = true;
                pendingLeaveKey = key;
                pendingLeaveReason = '只能作答一次的题目';
                goToNextPage('跳过只能作答一次的题目', { leaveQuiz: true });
                return;
            }
        }

        // 2) 选目标：优先处理「已提交但未满分且可重做」的题组，其次处理未完成的题组
        var target = decisions.find(function (x) {
            return x.finished && !x.correct && x.policy.canRepeat && autoOn && config.autoRedoWrong;
        });
        if (!target) {
            target = decisions.find(function (x) { return !x.finished && x.policy.canRepeat && autoOn; });
        }

        if (!target) {
            var wrongNotFixed = decisions.filter(function (x) { return x.finished && !x.correct; });
            if (wrongNotFixed.length) {
                var wd = wrongNotFixed[0];
                var reasonNot = !wd.policy.canRepeat ? '平台已不允许重做' :
                    (!autoOn ? '自动作答总开关关闭' : (!config.autoRedoWrong ? '面板已关闭「未满分自动重做」' : '没有可用重做按钮'));
                log('本页练习未满分，但不自动重做（' + reasonNot + '），翻页');
                setStatus('未满分，按规则不重做');
                goToNextPage('未满分但不允许或未开启自动重做');
            } else {
                log('本页练习已全部答对，准备翻页');
                setStatus('✅ 本页练习全部答对');
                goToNextPage('题目已完成');
            }
            return;
        }

        if (quizBusy) return;

        quizBusy = true;
        var token = ++jobToken;
        var epoch = pageEpoch;

        (async function () {
            try {
                if (!target.finished) {
                    // 未完成的可重复题组：直接填 → 提交 → 验证满分
                    setStatus('可多次答题的题目：正在获取答案并作答...');
                    var res = await applyAllAnswers(target.view, target.policy, epoch, token);
                    if (token !== jobToken || epoch !== pageEpoch || res.canceled) return;
                    if (!res.ok && res.missingAnswer && target.policy.isUnlimited && autoOn && config.autoRedoWrong) {
                        log('♻ 不限次数题组答案未获取全（已填 ' + (res.filledCount || 0) + ' 题），启用「先提交→再取答案→重做→重新填」流程');
                        res = await recoverUnlimitedMissingAnswers(target.view, target.policy, epoch, token);
                        if (token !== jobToken || epoch !== pageEpoch || res.canceled) return;
                    }
                    if (!res.ok) {
                        error('自动作答中止：' + res.reason);
                        pauseScript('自动作答失败：' + res.reason);
                        return;
                    }
                    if (!res.allRight) {
                        error('提交后仍有 ' + res.wrongCount + ' 题未答对');
                        // [fix 2026-12-24] 只失效错题的答案缓存；并二次确认 usedSubmitChance 后再决定是否自动重做。
                        invalidateWrongAnswerCache(target.view);
                        var confirmed1 = await confirmRedoPolicy(target.view, '提交后未满分');
                        if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return;
                        var firstW1 = getQuestionWrappers(target.view)[0];
                        var redoKey1 = key + '|' + (firstW1 ? firstW1.id : '');
                        var usedRedo1 = redoCountByKey[redoKey1] || 0;
                        if (confirmed1.valid && confirmed1.canRepeat && autoOn && config.autoRedoWrong &&
                            findRedoButton(target.view) && usedRedo1 < MAX_REDO_PER_PAGE) {
                            log('↩ 提交后仍有 ' + res.wrongCount + ' 题未答对，但规则允许重做（已重做 ' + usedRedo1 + '/' +
                                MAX_REDO_PER_PAGE + ' 次），下一轮将自动点「重做」重刷整组');
                            setStatus('未满分，准备自动重做整组...');
                            return;
                        }
                        if (confirmed1.valid && !confirmed1.canRepeat) {
                            log('⛔ 提交后二次确认 usedSubmitChance：' + confirmed1.modeLabel + '，不自动重做');
                        }
                        pauseScript('提交后检测到仍有错题，已暂停以避免继续消耗尝试次数');
                        return;
                    }
                    if (res.recovered) {
                        log('✅ 不限次数补答完成：本题组重做后全部答对（' + res.count + ' 题）');
                        setStatus('✅ 重做后已满分，准备翻页');
                    } else if (res.probeOnly) {
                        log('✅ 不限次数题组首次提交后已全部答对（' + res.count + ' 题）');
                        setStatus('✅ 本题组已满分，准备翻页');
                    } else {
                        log('✅ 本题组全部答对（' + res.count + ' 题，规则：' + target.policy.modeLabel + '）');
                        setStatus('✅ 本题组已满分，准备翻页');
                    }
                    return;
                }

                // 已提交但未满分：必须平台明确允许重做，才点击「重做」并重刷
                var firstW = getQuestionWrappers(target.view)[0];
                var redoKey = key + '|' + (firstW ? firstW.id : '');
                var usedRedo = redoCountByKey[redoKey] || 0;
                if (usedRedo >= MAX_REDO_PER_PAGE) {
                    pauseScript('同一题组已自动重做 ' + usedRedo + ' 次仍未满分，已停止，请手动检查');
                    return;
                }
                var redoBtn = findRedoButton(target.view);
                if (!redoBtn) {
                    pauseScript('检测到未满分且规则允许重做，但没有找到可见的「重做」按钮');
                    return;
                }
                // [fix 2026-12-24] 点「重做」前二次确认 usedSubmitChance，避免提交后计数尚未刷新时误判还能重做。
                var confirmedRedo = await confirmRedoPolicy(target.view, '未满分自动重做');
                if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return;
                if (!confirmedRedo.valid || !confirmedRedo.canRepeat) {
                    log('⛔ 重做前二次确认 usedSubmitChance 未通过（' + (confirmedRedo.valid ? confirmedRedo.modeLabel : '无法读取重复次数') +
                        '），放弃自动重做并翻页');
                    setStatus('未满分，二次确认后不自动重做，翻页');
                    goToNextPage('二次确认后不允许自动重做');
                    return;
                }

                redoCountByKey[redoKey] = usedRedo + 1;
                log('🔁 检测到未满分，且平台允许重做（' + confirmedRedo.modeLabel + '）：点击「重做」，本页第 ' + (usedRedo + 1) + ' 次');
                setStatus('可多次答题的题目：未满分，正在重做...');
                redoBtn.click();

                var resetOk = await waitFor(function () {
                    return token !== jobToken || epoch !== pageEpoch || scriptPaused ||
                        (!isViewFinished(target.view) && !!findVisibleSubmit(target.view));
                }, 6000, 250);
                if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return;
                if (!resetOk) {
                    pauseScript('点击「重做」后题目没有恢复到可作答状态');
                    return;
                }
                await delay(500);
                if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return;

                // 重做后按最新规则再确认一次；用最新的用于记录次数
                var policyAfter = readPolicy(target.view);
                var res2 = await applyAllAnswers(target.view, policyAfter.valid ? policyAfter : target.policy, epoch, token);
                if (token !== jobToken || epoch !== pageEpoch || res2.canceled) return;
                if (!res2.ok) {
                    error('重做后自动作答中止：' + res2.reason);
                    pauseScript('重做后自动作答失败：' + res2.reason);
                    return;
                }
                if (!res2.allRight) {
                    error('重做提交后仍有 ' + res2.wrongCount + ' 题未答对');
                    invalidateWrongAnswerCache(target.view);
                    // [fix 2026-12-24] 重做后仍未满分：再次确认 usedSubmitChance，再决定是否继续自动重做。
                    var confirmed2 = await confirmRedoPolicy(target.view, '重做后仍未满分');
                    if (token !== jobToken || epoch !== pageEpoch || scriptPaused) return;
                    var usedRedo2 = redoCountByKey[redoKey] || 0;
                    if (confirmed2.valid && confirmed2.canRepeat && autoOn && config.autoRedoWrong && usedRedo2 < MAX_REDO_PER_PAGE) {
                        log('↩ 重做提交后仍有 ' + res2.wrongCount + ' 题未答对，已重做 ' + usedRedo2 + '/' +
                            MAX_REDO_PER_PAGE + ' 次，二次确认后下一轮继续自动重做');
                        setStatus('仍未满分，准备继续自动重做...');
                        return;
                    }
                    if (confirmed2.valid && !confirmed2.canRepeat) {
                        log('⛔ 重做后二次确认 usedSubmitChance：' + confirmed2.modeLabel + '，不再自动重做');
                    }
                    pauseScript('重做提交后检测到仍有错题，已暂停以免继续消耗次数');
                    return;
                }
                log('✅ 重做后已满分（' + res2.count + ' 题）');
                setStatus('✅ 重做后已满分，准备翻页');
            } catch (e) {
                error('自动答题异常：' + (e && e.stack || e));
                if (token === jobToken && !scriptPaused) pauseScript('自动答题异常：' + (e && e.message || e));
            } finally {
                if (token === jobToken) quizBusy = false;
            }
        })();
    }

    // ========== 页面分发 ==========
    function handlePage() {
        if (!config.autoPlay) return;
        if (quizBusy) return;

        var curKey = currentPageKey();
        if (lastJumpKey === curKey && Date.now() - lastJumpAt < 7000) return; // 等平台完成跨章节切换

        // 平台“下一页 / 继续下一章”可能把页面带到 isHide=1 的章节，显示“内容已被老师隐藏”。
        var hiddenReason = currentPageHiddenReason();
        if (hiddenReason) {
            jumpToNextAccessible('当前' + hiddenReason);
            return;
        }

        var videos = videoNodes();
        var visibleVideos = videos.filter(isVisible);
        if (visibleVideos.length) {
            var done = handleVideoPlayback(videos, visibleVideos);
            if (!done) return; // 视频尚未完成，不翻页
        }

        var views = getQuizContainers();
        if (views.length) {
            handleQuizViews(views);
            return;
        }

        if (visibleVideos.length) {
            goToNextPage('视频完成');
            return;
        }
        goToNextPage('纯文字页');
    }

    // ========== 弹窗 ==========
    function modalShown(el) {
        if (!el) return false;
        try {
            if (el.classList.contains('in') || el.classList.contains('show')) return true;
            var s = W.getComputedStyle(el);
            return s.display !== 'none' && s.visibility !== 'hidden';
        } catch (e) { return false; }
    }

    function handleModals() {
        try {
            // [fix 2026-12-24] 平台“计时学习已暂停/走神太久”弹窗：脚本自动作答时没有真实键鼠操作，
            // 可能弹出该提示并中断学习计时。发现可见的「继续学习」按钮就自动点掉。
            var idleBtns = Array.prototype.slice.call(document.querySelectorAll('button, a, [role="button"], .btn, div, span')).filter(function (el) {
                if (!isVisible(el)) return false;
                var t = cleanIconText(textOf(el));
                if (t !== '继续学习') return false;
                return el.children.length === 0 || el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button';
            });
            for (var ib = 0; ib < idleBtns.length; ib++) {
                var idleScope = idleBtns[ib].parentElement;
                for (var up = 0; up < 4 && idleScope && idleScope !== document.body; up++) {
                    var scopeText = cleanIconText(textOf(idleScope));
                    if (/计时学习|走神太久|中断学习/.test(scopeText)) break;
                    idleScope = idleScope.parentElement;
                }
                var idleCtx = cleanIconText(textOf(idleScope));
                if (/计时学习|走神太久|中断学习/.test(idleCtx)) {
                    idleBtns[ib].click();
                    log('检测到计时学习暂停提示，已点击「继续学习」');
                    return;
                }
            }

            var err = document.querySelector('.mobile-video-error');
            if (err && W.getComputedStyle(err).display !== 'none') {
                var again = err.querySelector('.try-again');
                if (again) { again.click(); log('视频加载失败，点击重试'); }
            }

            var stat = document.getElementById('statModal');
            if (stat && modalShown(stat)) {
                var statText = cleanIconText(stat.innerText || stat.textContent);
                var statBtns = Array.prototype.slice.call(stat.querySelectorAll('button, a.btn, .btn'));
                var statStay = statBtns.find(function (b) { return /留在本页|返回本页|关闭/.test(textOf(b)); });
                var statNext = statBtns.find(function (b) { return /继续下一章|下一章/.test(textOf(b)); });
                if (statNext || /继续下一章|本章成绩|完成本章的学习/.test(statText)) {
                    log('章节统计弹窗：不点平台的“继续下一章”（可能进入隐藏章节），按课程树寻找下一个可学习章节');
                    if (statStay) statStay.click(); // 先收起统计弹窗，真正的跳转由下面的课程树完成
                    jumpToNextAccessible('本章结束统计弹窗');
                    return;
                }
                if (statStay) statStay.click();
                else if (statBtns.length) statBtns[statBtns.length - 1].click();
                log('关闭 statModal');
            }

            var alertModal = document.getElementById('alertModal');
            if (!modalShown(alertModal)) return;

            var txt = cleanIconText(alertModal.innerText || alertModal.textContent);
            var buttons = Array.prototype.slice.call(alertModal.querySelectorAll('button, a.btn, .btn')).filter(isVisible);
            var leaveBtn = buttons.find(function (b) { return /确定离开|确认离开|继续离开|仍然离开/.test(textOf(b)); });
            var stayBtn = buttons.find(function (b) { return /留在本页|继续作答|继续答题|留在当前/.test(textOf(b)); });
            var isIncomplete = /还有题目没有完成|题目没有完成|确定要切换页面|还有.*未完成/.test(txt) ||
                (!!leaveBtn && /离开/.test(textOf(leaveBtn)));

            if (isIncomplete) {
                var key = currentPageKey();
                if (pendingLeave && pendingLeaveKey === key && leaveBtn) {
                    log('确认弹窗：点击「' + textOf(leaveBtn) + '」跳过本页题目（不提交）');
                    leaveBtn.click();
                    return;
                }
                if (stayBtn) {
                    log('确认弹窗：当前不离开，点击「' + textOf(stayBtn) + '」留在本页');
                    stayBtn.click();
                } else {
                    log('确认弹窗：没有找到「留在本页」按钮，保持不动');
                }
                return;
            }

            if (getQuizContainers().length > 0) {
                if (quizBusy) {
                    log('答题过程中出现提示弹窗，暂不代点：' + txt.slice(0, 100));
                    return;
                }
                pauseScript('题目页出现未知弹窗，请手动处理：' + txt.slice(0, 100));
                return;
            }

            var safe = buttons.find(function (b) {
                var t = textOf(b);
                if (!t) return false;
                if (/提交|交卷|确定|确认|离开|重做|删除/.test(t)) return false;
                return /继续|知道了|关闭|稍后|返回|我知道了/.test(t);
            });
            if (safe) {
                safe.click();
                log('关闭提示弹窗：' + textOf(safe));
            }
        } catch (e) {
            error('handleModals 异常：' + e);
        }
    }

    // ========== 主循环 ==========
    function mainLoop() {
        try { refreshPageContext(); } catch (e) { error('refreshPageContext 异常：' + e); }
        if (!scriptPaused && !courseCompleted) {
            try {
                handlePage();
                handleModals();
            } catch (e) {
                error('主循环异常：' + e);
            }
        }
        mainLoopTimer = setTimeout(mainLoop, CHECK_INTERVAL);
    }

    // ========== 防挂机 ==========
    function startAntiIdle() {
        setInterval(function () {
            try {
                var playing = document.querySelector('mediaelementwrapper video:not([paused])');
                if (playing) W.document.dispatchEvent(new Event('mousemove'));
            } catch (e) { /* ignore */ }
        }, 5000);
    }

    // ========== 控制面板（v13.6.5：保留 v13.1 简洁列表式 + 使用说明入口 + 自动保存） ==========
    function syncDependentControls(panel) {
        // 自动作答下面的选项始终显示且可提前设置；关闭总开关时脚本只是不执行自动作答。
        ['chkAutoRedoWrong', 'chkShowAnswer', 'chkAnswerChoice', 'chkAnswerJudge', 'chkAnswerFill'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.disabled = false;
        });
        var box = document.getElementById('UL_AnswerOptions');
        if (box) box.classList.remove('hidden');
        updateSummaryText();
    }

    /** 折叠状态下也能一眼看到每组的当前配置 */
    function updateSummaryText() {
        var el = function (id) { return document.getElementById(id); };
        var spEl = el('inputSpeed');
        var sv = spEl ? parseFloat(spEl.value) : config.speed;
        if (!Number.isFinite(sv)) sv = config.speed;
        var sumPlay = el('sumPlay');
        if (sumPlay) {
            sumPlay.textContent = el('chkAutoPlay') && el('chkAutoPlay').checked
                ? ((el('chkAutoMute') && el('chkAutoMute').checked ? '静音' : '外放') + ' · ' + (el('chkAutoRate') && el('chkAutoRate').checked ? sv + '×' : '原速'))
                : '已关闭';
        }
        var sumQuiz = el('sumQuiz');
        if (sumQuiz) {
            var autoOn = !!(el('chkAutoAnswer') && el('chkAutoAnswer').checked);
            sumQuiz.textContent = autoOn
                ? ('作答开 · ' + (el('chkAutoRedoWrong') && el('chkAutoRedoWrong').checked ? '未满分重刷开' : '未满分不重刷'))
                : '已关闭';
        }
        var sumOther = el('sumOther');
        if (sumOther) {
            sumOther.textContent = (el('chkAutoStart') && el('chkAutoStart').checked ? '立即启动' : '暂停进入') + ' · ' +
                (el('chkDarkMode') && el('chkDarkMode').checked ? '深色' : '浅色');
        }
    }

    function updateSpeedUI(panel) {
        updateSummaryText();
    }

    function applyConfigToUI(panel) {
        document.getElementById('chkAutoPlay').checked = !!config.autoPlay;
        document.getElementById('chkAutoMute').checked = !!config.autoMute;
        document.getElementById('chkAutoRate').checked = !!config.autoChangeRate;
        document.getElementById('inputSpeed').value = config.speed;
        document.getElementById('chkAutoStart').checked = config.autoStart !== false;
        document.getElementById('chkDarkMode').checked = !!config.darkMode;
        document.getElementById('chkAutoAnswer').checked = !!config.autoAnswer;
        document.getElementById('chkAutoRedoWrong').checked = !!config.autoRedoWrong;
        document.getElementById('chkShowAnswer').checked = !!config.autoShowAnswer;
        document.getElementById('chkAnswerChoice').checked = !!config.autoAnswerChoices;
        document.getElementById('chkAnswerJudge').checked = !!config.autoAnswerJudges;
        document.getElementById('chkAnswerFill').checked = !!config.autoAnswerFills;
        panel.classList.toggle('dark-mode', !!config.darkMode);
        var mask = document.getElementById('UL_HelpMask');
        if (mask) mask.classList.toggle('ul-dark', !!config.darkMode);
        syncDependentControls(panel);
        updateSpeedUI(panel);
    }

    function saveConfig() {
        try {
            localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
            if (W.__UL_V13__) W.__UL_V13__.config = config;
        } catch (e) { error('保存配置失败：' + e); }
    }

    /** 从界面读设置。autoAnswer 关闭时只收起并禁用细节，不覆盖用户原来的题型偏好。 */
    function readConfigFromUI(panel) {
        config.autoPlay = document.getElementById('chkAutoPlay').checked;
        config.autoMute = document.getElementById('chkAutoMute').checked;
        config.autoChangeRate = document.getElementById('chkAutoRate').checked;
        var sp = parseFloat(document.getElementById('inputSpeed').value);
        if (!Number.isFinite(sp)) sp = DEFAULT_SPEED;
        if (sp > 15) sp = 15;
        if (sp < 0.25) sp = 0.25;
        document.getElementById('inputSpeed').value = sp;
        config.speed = sp;
        config.autoStart = document.getElementById('chkAutoStart').checked;
        config.darkMode = document.getElementById('chkDarkMode').checked;
        config.autoAnswer = document.getElementById('chkAutoAnswer').checked;
        config.autoRedoWrong = document.getElementById('chkAutoRedoWrong').checked;
        config.autoShowAnswer = document.getElementById('chkShowAnswer').checked;
        config.autoAnswerChoices = document.getElementById('chkAnswerChoice').checked;
        config.autoAnswerJudges = document.getElementById('chkAnswerJudge').checked;
        config.autoAnswerFills = document.getElementById('chkAnswerFill').checked;
        panel.classList.toggle('dark-mode', !!config.darkMode);
        var mask = document.getElementById('UL_HelpMask');
        if (mask) mask.classList.toggle('ul-dark', !!config.darkMode);
    }

    function persistFromUI(panel, showToast, writeLog, hintText) {
        readConfigFromUI(panel);
        saveConfig();
        syncDependentControls(panel);
        updateSpeedUI(panel);
        enforceAllVideos(); // 改倍速/静音后立刻作用到当前视频，不用等下一次主循环
        if (writeLog) log('配置已保存：自动播放=' + config.autoPlay + '，自动作答=' + config.autoAnswer + '，未满分重做=' + config.autoRedoWrong + '，倍速=' + config.speed + 'x');
        if (showToast) showBanner('设置已保存', 'rgba(20,120,60,.9)', 1600);
        var hint = document.getElementById('UL_SaveHint');
        if (hint && hintText) hint.textContent = hintText;
    }

    function buildPanel() {
        try {
            var style = document.createElement('style');
            style.textContent = `
                #UL_Panel {
                    --ul-bg:#ffffff; --ul-card:#f7f9fc; --ul-text:#111827; --ul-muted:#64748b;
                    --ul-border:#dbe3ee; --ul-brand:#2563eb; --ul-brand-soft:#eff6ff;
                    --ul-green:#059669; --ul-green-soft:#ecfdf5; --ul-amber:#b45309; --ul-amber-soft:#fffbeb;
                    --ul-red:#dc2626; --ul-red-soft:#fef2f2; --ul-track:#cbd5e1;
                    position:fixed; top:18px; right:18px; z-index:99999;
                    width:352px; max-width:calc(100vw - 24px); max-height:calc(100vh - 36px);
                    display:flex; flex-direction:column; overflow:hidden;
                    background:var(--ul-bg); color:var(--ul-text); border:1px solid var(--ul-border); border-radius:16px;
                    box-shadow:0 14px 40px rgba(15,23,42,.22);
                    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",Arial,sans-serif;
                    font-size:13px; line-height:1.45; user-select:none; opacity:.97;
                    transition:opacity .15s;
                }
                #UL_Panel:hover { opacity:1; }
                #UL_Panel.dark-mode {
                    --ul-bg:#151922; --ul-card:#1d2330; --ul-text:#e5e7eb; --ul-muted:#94a3b8;
                    --ul-border:#2d3748; --ul-brand:#60a5fa; --ul-brand-soft:#1e293b;
                    --ul-green:#34d399; --ul-green-soft:#122a22; --ul-amber:#fbbf24; --ul-amber-soft:#2b2312;
                    --ul-red:#f87171; --ul-red-soft:#2c1717; --ul-track:#475569;
                    box-shadow:0 14px 40px rgba(0,0,0,.48);
                }
                #UL_Panel .title { display:flex; align-items:center; justify-content:space-between; gap:8px;
                    padding:12px 12px 10px 14px; border-bottom:1px solid var(--ul-border);
                    background:linear-gradient(135deg,var(--ul-brand-soft),transparent 78%); cursor:move; }
                #UL_Panel .ul-brand { display:flex; align-items:center; gap:10px; min-width:0; }
                #UL_Panel .ul-logo { width:34px; height:34px; flex-shrink:0; border-radius:10px; display:flex; align-items:center; justify-content:center;
                    background:linear-gradient(135deg,#2563eb,#38bdf8); color:#fff; font-weight:800; font-size:16px;
                    box-shadow:0 4px 12px rgba(37,99,235,.32); }
                #UL_Panel .ul-name { font-weight:700; font-size:14px; letter-spacing:.2px; white-space:nowrap; color:var(--ul-text); }
                #UL_Panel .ul-ver { font-size:10.5px; font-weight:700; color:var(--ul-brand); background:var(--ul-brand-soft);
                    border:1px solid var(--ul-border); border-radius:999px; padding:1px 6px; margin-left:3px; vertical-align:1px; }
                #UL_Panel .ul-sub { font-size:11px; color:var(--ul-muted); margin-top:1px; white-space:nowrap; }
                #UL_Panel .ul-header-actions { display:flex; align-items:center; gap:6px; flex-shrink:0; }
                #UL_Panel .ul-help-btn { border:1px solid var(--ul-border); background:var(--ul-bg); color:var(--ul-brand);
                    font-size:11.5px; font-weight:700; border-radius:999px; padding:4px 10px; cursor:pointer; font-family:inherit; transition:.12s; }
                #UL_Panel .ul-help-btn:hover { background:var(--ul-brand); color:#fff; border-color:var(--ul-brand); }
                #UL_Panel .ul-icon-btn { width:28px; height:28px; border-radius:8px; border:1px solid transparent; background:transparent;
                    color:var(--ul-muted); font-size:17px; line-height:1; cursor:pointer; font-family:inherit; display:flex; align-items:center; justify-content:center; }
                #UL_Panel .ul-icon-btn:hover { background:var(--ul-card); border-color:var(--ul-border); color:var(--ul-text); }
                #UL_Panel .content { padding:10px 12px 12px; overflow-y:auto; flex:1; min-height:0; display:flex; flex-direction:column;
                    scrollbar-width:thin; scrollbar-color:var(--ul-border) transparent; }
                #UL_Panel .ul-status { display:flex; align-items:flex-start; gap:8px; padding:8px 10px; margin-bottom:10px;
                    border-radius:10px; border:1px solid var(--ul-border); background:var(--ul-brand-soft);
                    font-size:12px; color:var(--ul-text); word-break:break-word; }
                #UL_Panel .ul-status-dot { width:8px; height:8px; border-radius:50%; margin-top:4px; flex-shrink:0; background:#3b82f6; box-shadow:0 0 0 3px rgba(59,130,246,.16); }
                #UL_Panel .ul-status[data-tone="busy"] .ul-status-dot { animation:ulPulse 1.2s ease-in-out infinite; }
                #UL_Panel .ul-status[data-tone="success"] { background:var(--ul-green-soft); border-color:var(--ul-green); }
                #UL_Panel .ul-status[data-tone="success"] .ul-status-dot { background:var(--ul-green); box-shadow:0 0 0 3px rgba(16,185,129,.16); animation:none; }
                #UL_Panel .ul-status[data-tone="skip"] { background:var(--ul-amber-soft); border-color:var(--ul-amber); }
                #UL_Panel .ul-status[data-tone="skip"] .ul-status-dot { background:var(--ul-amber); box-shadow:0 0 0 3px rgba(245,158,11,.16); animation:none; }
                #UL_Panel .ul-status[data-tone="error"] { background:var(--ul-red-soft); border-color:var(--ul-red); }
                #UL_Panel .ul-status[data-tone="error"] .ul-status-dot { background:var(--ul-red); box-shadow:0 0 0 3px rgba(239,68,68,.16); animation:none; }
                @keyframes ulPulse { 0%,100% { opacity:1; transform:scale(1); } 50% { opacity:.45; transform:scale(.8); } }
                #UL_Panel .ul-section { background:var(--ul-card); border:1px solid var(--ul-border); border-radius:12px; padding:9px 11px 8px; margin-bottom:9px; }
                #UL_Panel .ul-section-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:3px; }
                #UL_Panel .ul-section-title { font-size:12px; font-weight:700; letter-spacing:.2px; color:var(--ul-text); }
                #UL_Panel .ul-badge { flex-shrink:0; font-size:10px; font-weight:700; padding:1px 7px; border-radius:999px; color:var(--ul-brand);
                    background:var(--ul-brand-soft); border:1px solid var(--ul-border); }
                #UL_Panel .ul-badge.green { color:var(--ul-green); }
                #UL_Panel .ul-row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:4px 0; cursor:pointer; }
                #UL_Panel .ul-row-text { display:flex; flex-direction:column; min-width:0; }
                #UL_Panel .ul-row-title { font-size:12.5px; font-weight:600; color:var(--ul-text); transition:color .12s; }
                #UL_Panel .ul-row:hover .ul-row-title { color:var(--ul-brand); }
                #UL_Panel .ul-row-desc { font-size:10.5px; color:var(--ul-muted); line-height:1.4; margin-top:1px; }
                #UL_Panel .ul-toggle { position:relative; display:inline-flex; width:36px; height:20px; flex-shrink:0; }
                #UL_Panel .ul-toggle input { position:absolute; opacity:0; width:0; height:0; }
                #UL_Panel .ul-toggle-ui { position:absolute; inset:0; border-radius:999px; background:var(--ul-track); transition:.18s; cursor:pointer; }
                #UL_Panel .ul-toggle-ui::after { content:""; position:absolute; width:16px; height:16px; left:2px; top:2px; border-radius:50%;
                    background:#fff; box-shadow:0 1px 3px rgba(0,0,0,.25); transition:transform .18s; }
                #UL_Panel .ul-toggle input:checked + .ul-toggle-ui { background:var(--ul-brand); }
                #UL_Panel .ul-toggle input:checked + .ul-toggle-ui::after { transform:translateX(16px); }
                #UL_Panel .ul-toggle input:disabled + .ul-toggle-ui { opacity:.45; cursor:not-allowed; }
                #UL_Panel .ul-disabled { opacity:.48; }
                #UL_Panel .ul-disabled .ul-row-title { color:var(--ul-muted); }
                #UL_Panel .ul-speed-line { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:4px 0 3px; }
                #UL_Panel .ul-speed-controls { display:flex; align-items:center; gap:5px; }
                #UL_Panel input[type="number"] { width:64px; padding:4px 5px; border:1px solid var(--ul-border); border-radius:7px; outline:none;
                    background:var(--ul-bg); color:var(--ul-text); font-size:12px; text-align:center; font-family:Consolas,monospace; }
                #UL_Panel input[type="number"]:focus { border-color:var(--ul-brand); box-shadow:0 0 0 2px rgba(37,99,235,.16); }
                #UL_Panel .ul-speed-unit { font-size:11px; color:var(--ul-muted); }
                #UL_Panel .ul-chips { display:flex; flex-wrap:wrap; gap:5px; margin-top:3px; }
                #UL_Panel .ul-chip { border:1px solid var(--ul-border); background:var(--ul-bg); color:var(--ul-muted); border-radius:999px;
                    padding:2px 8px; font-size:11px; line-height:1.55; cursor:pointer; font-family:inherit; transition:.12s; }
                #UL_Panel .ul-chip:hover { border-color:var(--ul-brand); color:var(--ul-brand); }
                #UL_Panel .ul-chip.active { background:var(--ul-brand); border-color:var(--ul-brand); color:#fff; font-weight:700; }
                #UL_Panel .ul-policy { margin-top:6px; padding:7px 9px; border-radius:9px; background:var(--ul-green-soft); border:1px solid var(--ul-border);
                    font-size:11.5px; line-height:1.6; color:var(--ul-text); }
                #UL_Panel .ul-policy b { color:var(--ul-green); }
                #UL_Panel .ul-policy .dot { display:inline-block; width:6px; height:6px; border-radius:50%; margin-right:5px; vertical-align:1px; }
                #UL_Panel .ul-policy .dot.ok { background:var(--ul-green); }
                #UL_Panel .ul-policy .dot.no { background:var(--ul-amber); }
                #UL_Panel .ul-label { display:block; margin:7px 0 4px; font-size:10.5px; font-weight:600; color:var(--ul-muted); letter-spacing:.3px; }
                #UL_Panel .ul-type-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
                #UL_Panel .ul-type-pill { display:flex; align-items:center; gap:6px; padding:5px 8px; border-radius:8px; border:1px solid var(--ul-border);
                    background:var(--ul-bg); color:var(--ul-muted); font-size:11.5px; cursor:pointer; transition:.12s; }
                #UL_Panel .ul-type-pill input { width:13px; height:13px; margin:0; padding:0; accent-color:var(--ul-brand); }
                #UL_Panel .ul-type-pill.checked { color:var(--ul-text); border-color:var(--ul-brand); background:var(--ul-brand-soft); font-weight:600; }
                #UL_Panel .ul-btn { border:none; border-radius:9px; padding:8px 10px; font-size:12.5px; font-weight:700; cursor:pointer; transition:.12s; font-family:inherit; }
                #UL_Panel .ul-btn-primary { background:var(--ul-brand); color:#fff; }
                #UL_Panel .ul-btn-primary:hover { filter:brightness(1.08); }
                #UL_Panel .ul-btn-danger { background:var(--ul-red-soft); color:var(--ul-red); border:1px solid var(--ul-red); }
                #UL_Panel .ul-btn-danger:hover { background:var(--ul-red); color:#fff; }
                #UL_Panel .ul-footer { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:2px; }
                #UL_Panel .ul-save-hint { grid-column:1 / -1; text-align:center; font-size:10.5px; color:var(--ul-muted); margin-top:-1px; }

                /* ===== 使用说明弹窗 ===== */
                #UL_HelpMask { --uh-bg:#ffffff; --uh-card:#f7f9fc; --uh-text:#111827; --uh-muted:#64748b; --uh-border:#dbe3ee;
                    --uh-brand:#2563eb; --uh-brand-soft:#eff6ff; --uh-green:#059669; --uh-green-soft:#ecfdf5; --uh-red:#dc2626; --uh-red-soft:#fef2f2;
                    position:fixed; inset:0; z-index:2147483000; display:none; align-items:center; justify-content:center; padding:24px; box-sizing:border-box;
                    background:rgba(15,23,42,.56); backdrop-filter:blur(3px);
                    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",Arial,sans-serif; user-select:text; }
                #UL_HelpMask.ul-open { display:flex; }
                #UL_HelpMask.ul-dark { --uh-bg:#151922; --uh-card:#1d2330; --uh-text:#e5e7eb; --uh-muted:#94a3b8; --uh-border:#2d3748;
                    --uh-brand:#60a5fa; --uh-brand-soft:#1e293b; --uh-green:#34d399; --uh-green-soft:#122a22; --uh-red:#f87171; --uh-red-soft:#2c1717; }
                #UL_HelpMask .ul-help-panel { width:min(720px,calc(100vw - 32px)); max-height:min(84vh,780px); display:flex; flex-direction:column; overflow:hidden;
                    background:var(--uh-bg); color:var(--uh-text); border:1px solid var(--uh-border); border-radius:16px; box-shadow:0 24px 70px rgba(0,0,0,.38); }
                #UL_HelpMask .ul-help-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:16px 20px 14px;
                    border-bottom:1px solid var(--uh-border); background:linear-gradient(135deg,var(--uh-brand-soft),transparent 75%); flex-shrink:0; }
                #UL_HelpMask .ul-help-title { font-size:17px; font-weight:800; color:var(--uh-text); letter-spacing:.3px; }
                #UL_HelpMask .ul-help-sub { margin-top:2px; font-size:12px; color:var(--uh-muted); }
                #UL_HelpMask .ul-help-close { width:32px; height:32px; border-radius:9px; border:1px solid transparent; background:transparent; color:var(--uh-muted);
                    font-size:22px; line-height:1; cursor:pointer; font-family:inherit; }
                #UL_HelpMask .ul-help-close:hover { background:var(--uh-card); border-color:var(--uh-border); color:var(--uh-text); }
                #UL_HelpMask .ul-help-body { padding:4px 22px 18px; overflow-y:auto; font-size:13px; line-height:1.78; color:var(--uh-text); }
                #UL_HelpMask .ul-help-body h3 { font-size:14px; font-weight:800; margin:18px 0 6px; padding-left:9px; border-left:3px solid var(--uh-brand); color:var(--uh-text); }
                #UL_HelpMask .ul-help-body p { margin:5px 0; color:var(--uh-text); }
                #UL_HelpMask .ul-help-body ol, #UL_HelpMask .ul-help-body ul { margin:4px 0; padding-left:22px; }
                #UL_HelpMask .ul-help-body li { margin:3px 0; }
                #UL_HelpMask .ul-help-body b { color:var(--uh-text); }
                #UL_HelpMask code { font-family:Consolas,"Courier New",monospace; font-size:12px; padding:1px 5px; border-radius:4px;
                    background:var(--uh-card); border:1px solid var(--uh-border); color:var(--uh-brand); }
                #UL_HelpMask .ul-help-table { width:100%; border-collapse:collapse; margin:7px 0; font-size:12px; }
                #UL_HelpMask .ul-help-table th, #UL_HelpMask .ul-help-table td { border:1px solid var(--uh-border); padding:6px 8px; text-align:left; vertical-align:top; }
                #UL_HelpMask .ul-help-table th { background:var(--uh-card); font-weight:700; }
                #UL_HelpMask .ul-help-tip { margin:9px 0; padding:8px 11px; border-radius:8px; background:var(--uh-card); border:1px solid var(--uh-border);
                    border-left:3px solid var(--uh-brand); font-size:12px; line-height:1.7; }
                #UL_HelpMask .ul-help-tip.green { border-left-color:var(--uh-green); background:var(--uh-green-soft); }
                #UL_HelpMask .ul-help-tip.warn { border-left-color:#f59e0b; }
                #UL_HelpMask .ul-help-foot { display:flex; justify-content:space-between; align-items:center; gap:10px; padding:10px 20px; border-top:1px solid var(--uh-border); flex-shrink:0; }
                #UL_HelpMask .ul-help-foot-note { flex:1; font-size:11.5px; color:var(--uh-muted); }
                #UL_HelpMask .ul-help-copy { border:1px solid var(--uh-border); background:var(--uh-card); color:var(--uh-text); border-radius:9px; padding:7px 12px; font-size:12px; font-weight:600; cursor:pointer; font-family:inherit; white-space:nowrap; }
                #UL_HelpMask .ul-help-copy:hover { border-color:var(--uh-brand); color:var(--uh-brand); }
                #UL_HelpMask .ul-help-ok { border:none; border-radius:9px; padding:8px 20px; background:var(--uh-brand); color:#fff; font-size:12.5px; font-weight:700; cursor:pointer; font-family:inherit; }
                #UL_HelpMask .ul-help-ok:hover { filter:brightness(1.08); }
                #UL_HelpMask .ul-help-toc { display:flex; flex-wrap:wrap; gap:6px; margin:12px 0 2px; }
                #UL_HelpMask .ul-help-toc button { border:1px solid var(--uh-border); background:var(--uh-card); color:var(--uh-brand); border-radius:999px; padding:3px 10px; font-size:11.5px; cursor:pointer; font-family:inherit; }
                #UL_HelpMask .ul-help-toc button:hover { background:var(--uh-brand-soft); border-color:var(--uh-brand); }
                #UL_HelpMask .ul-help-body a { color:var(--uh-brand); text-decoration:underline; overflow-wrap:anywhere; }
            
                /* ===== v13.6.5 简洁模式：常用项一屏显示，自动作答开启时才展开细节 ===== */
                #UL_Panel { width:322px; max-width:calc(100vw - 24px); max-height:calc(100vh - 36px); padding:10px 13px; display:flex; flex-direction:column;
                    background:#fff; color:#333; border:2px solid #00aaff; border-radius:9px; box-shadow:0 2px 12px rgba(0,0,0,.3);
                    font-family:Arial,"Microsoft YaHei",sans-serif; font-size:13px; line-height:1.42; opacity:.97; }
                #UL_Panel:hover { opacity:1; }
                #UL_Panel.dark-mode { background:#1e1e1e; color:#ddd; border-color:#444; }
                #UL_Panel .title { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:0; border-bottom:none; background:none;
                    cursor:move; font-weight:700; font-size:13.6px; color:#1f2937; }
                #UL_Panel.dark-mode .title { color:#fff; }
                #UL_Panel .title-actions { display:flex; align-items:center; gap:8px; font-weight:400; flex-shrink:0; }
                #UL_Panel .help-btn { border:none; background:transparent; color:#0088dd; font-size:12.5px; font-weight:600; padding:0; cursor:pointer; font-family:inherit; }
                #UL_Panel .help-btn:hover { text-decoration:underline; }
                #UL_Panel .toggle-btn { color:#00aaff; font-weight:400; cursor:pointer; white-space:nowrap; }
                #UL_Panel .content { display:block; padding:0; margin-top:7px; overflow-y:auto; flex:1; min-height:0; }
                #UL_Panel label { display:flex; align-items:center; gap:6px; margin:4px 0; cursor:pointer; color:#333; }
                #UL_Panel.dark-mode label { color:#ddd; }
                #UL_Panel input[type="checkbox"] { width:14px; height:14px; margin:0; accent-color:#00aaff; cursor:pointer; }
                #UL_Panel.dark-mode input[type="checkbox"] { accent-color:#38bdf8; }
                #UL_Panel .sub { padding-left:20px; }
                #UL_Panel .inline-types { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; margin:4px 0 4px 20px; font-size:12.5px; color:#555; }
                #UL_Panel.dark-mode .inline-types { color:#bbb; }
                #UL_Panel .inline-types label { margin:0; font-size:12.5px; }
                #UL_Panel .answer-sub.hidden { display:none; }
                #UL_Panel .hint { color:#888; font-size:12px; margin-left:2px; }
                #UL_Panel hr { border:none; border-top:1px solid #e5e5e5; margin:7px 0; }
                #UL_Panel.dark-mode hr { border-color:#444; }
                #UL_Panel .policy { color:#176b3a; font-size:12px; background:#effaf2; border:1px dashed #8bc7a0; border-radius:4px; padding:5px 8px; margin:5px 0 6px; line-height:1.5; }
                #UL_Panel.dark-mode .policy { color:#9be3b5; background:#182a20; border-color:#3b6b4c; }
                #UL_Panel .ul-status { padding:4px 8px; margin-bottom:7px; border-radius:5px; font-size:12px; line-height:1.45; }
                #UL_Panel .actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:7px; }
                #UL_Panel .save-btn { background:#00aaff; color:#fff; border:none; padding:4px 12px; border-radius:4px; cursor:pointer; font-family:inherit; font-size:13px; }
                #UL_Panel .save-btn:hover { background:#0088dd; }
                #UL_Panel .pause-btn { background:#ff6b6b; color:#fff; border:none; padding:4px 12px; border-radius:4px; cursor:pointer; font-family:inherit; font-size:13px; }
                #UL_Panel .pause-btn:hover { background:#e55a5a; }
                #UL_Panel .ul-save-hint { color:#888; font-size:11px; margin-left:1px; }
                #UL_Panel input[type="number"] { width:62px; padding:3px 4px; border:1px solid #bbb; border-radius:4px; background:#fff; color:#333; font-family:inherit; font-size:13px; text-align:center; }
                #UL_Panel.dark-mode input[type="number"] { background:#333; color:#ddd; border-color:#555; }

                /* ===== v13.6.5 折叠栏：默认只看摘要，点哪一组展开哪一组 ===== */
                #UL_Panel details.ul-acc { border-top:1px solid #e5e5e5; margin:0; padding:0; }
                #UL_Panel details.ul-acc:last-of-type { border-bottom:1px solid #e5e5e5; }
                #UL_Panel.dark-mode details.ul-acc { border-color:#444; }
                #UL_Panel details.ul-acc > summary { list-style:none; display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 1px; cursor:pointer; font-weight:700; font-size:12.5px; color:#374151; user-select:none; }
                #UL_Panel details.ul-acc > summary::-webkit-details-marker { display:none; }
                #UL_Panel details.ul-acc > summary::marker { content:""; }
                #UL_Panel.dark-mode details.ul-acc > summary { color:#e5e7eb; }
                #UL_Panel details.ul-acc > summary:hover { color:#0077cc; }
                #UL_Panel.dark-mode details.ul-acc > summary:hover { color:#7cc4ff; }
                #UL_Panel details.ul-acc[open] > summary { color:#0077cc; }
                #UL_Panel.dark-mode details.ul-acc[open] > summary { color:#7cc4ff; }
                #UL_Panel .acc-title { display:inline-flex; align-items:center; gap:5px; flex-shrink:0; }
                #UL_Panel .acc-title::before { content:"▸"; display:inline-block; color:#00aaff; font-size:11px; line-height:1; transition:transform .15s; }
                #UL_Panel details.ul-acc[open] .acc-title::before { transform:rotate(90deg); }
                #UL_Panel .acc-summary { font-weight:400; font-size:11px; color:#888; text-align:right; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
                #UL_Panel.dark-mode .acc-summary { color:#9ca3af; }
                #UL_Panel .acc-body { padding:1px 2px 8px 15px; }
                #UL_Panel .actions { border-top:none; padding-top:0; }
                #UL_Panel .ul-save-hint { white-space:nowrap; }
`;
            document.head.appendChild(style);

            var panel = document.createElement('div');
            panel.id = 'UL_Panel';
            panel.innerHTML = `
                <div class="title">
                    <span>优学院自动助手 v13.6.5</span>
                    <span class="title-actions">
                        <button type="button" class="help-btn" id="btnHelp" title="查看使用说明与工作原理">使用说明</button>
                        <span class="toggle-btn" title="收起面板">收起</span>
                    </span>
                </div>
                <div class="content">
                    <div class="ul-status" id="UL_StatusBox" data-tone="info"><span class="ul-status-dot"></span><span id="UL_StatusText">初始化中...</span></div>
                    <label><input type="checkbox" id="chkAutoPlay" checked> 自动播放/翻页</label>
                    <label><input type="checkbox" id="chkAutoMute" checked> 自动静音</label>
                    <label><input type="checkbox" id="chkAutoRate" checked> 自动调速</label>
                    <label>速率: <input type="number" id="inputSpeed" value="1.50" step="0.25" min="0.25" max="15.00"><span class="hint">最高15倍</span></label>
                    <hr>
                    <label><input type="checkbox" id="chkAutoStart" checked> 进入页面立即启动</label>
                    <label><input type="checkbox" id="chkDarkMode"> 深色模式</label>
                    <hr>
                    <div class="policy"><b>只刷可多次答题的题目</b>：可重复→自动作答/重做；只能答一次→跳过，不选不提交。</div>
                    <label><input type="checkbox" id="chkAutoAnswer" checked> 自动作答（只答可多次答题的题目）</label>
                    <div id="UL_AnswerOptions" class="answer-sub">
                        <label class="sub"><input type="checkbox" id="chkAutoRedoWrong" checked> 未满分且可重做时自动重刷</label>
                        <label class="sub"><input type="checkbox" id="chkShowAnswer" checked> 显示正确答案</label>
                        <div class="inline-types">
                            <span>题型：</span>
                            <label><input type="checkbox" id="chkAnswerChoice" checked> 选择</label>
                            <label><input type="checkbox" id="chkAnswerJudge" checked> 判断</label>
                            <label><input type="checkbox" id="chkAnswerFill" checked> 填空/简答</label>
                        </div>
                    </div>
                    <div class="actions">
                        <button type="button" class="save-btn" id="btnSave">保存设置</button>
                        <button type="button" class="pause-btn" id="btnPause">暂停脚本</button>
                        <span class="ul-save-hint" id="UL_SaveHint">修改自动保存</span>
                    </div>
                </div>
`;
            document.body.appendChild(panel);
            pauseBtn = document.getElementById('btnPause');

            // ---------- 使用说明弹窗 ----------
            var helpMask = document.createElement('div');
            helpMask.id = 'UL_HelpMask';
            helpMask.setAttribute('aria-hidden', 'true');
            helpMask.innerHTML = `
                <div class="ul-help-panel" id="UL_HelpPanel" role="dialog" aria-modal="true" aria-label="优学院自动助手使用说明与原理">
                    <div class="ul-help-head">
                        <div><div class="ul-help-title">使用说明与工作原理</div><div class="ul-help-sub">优学院自动助手 v13.6.5 · 自动刷课 / 只刷可多次答题的题目 / 倍速锁定</div></div>
                        <button type="button" class="ul-help-close" id="UL_HelpClose" aria-label="关闭说明">×</button>
                    </div>
                    <div class="ul-help-body">
                        <div class="ul-help-toc">
                            <button type="button" data-target="ul-h-setup">安装准备</button>
                            <button type="button" data-target="ul-h-start">上手</button>
                            <button type="button" data-target="ul-h-policy">刷题规则</button>
                            <button type="button" data-target="ul-h-unlimited">不限补答</button>
                            <button type="button" data-target="ul-h-status">状态对照</button>
                            <button type="button" data-target="ul-h-faq">常见问题</button>
                            <button type="button" data-target="ul-h-privacy">数据隐私</button>
                            <button type="button" data-target="ul-h-author">作者反馈</button>
                            <button type="button" data-target="ul-h-disclaimer">免责声明</button>
                        </div>
                        <h3 id="ul-h-setup">安装前准备：开发者模式与允许用户脚本</h3>
                        <div class="ul-help-tip warn"><b>只安装 Tampermonkey 还不够。</b>首次使用前，必须在浏览器扩展管理里完成下面两步，否则 Tampermonkey 可能不会执行任何用户脚本。</div>
                        <ol>
                            <li><b>打开开发者模式：</b>在地址栏打开 <code>edge://extensions</code>（Chrome 为 <code>chrome://extensions</code>），打开「开发人员模式 / Developer mode」。</li>
                            <li><b>允许用户脚本：</b>找到 <b>Tampermonkey（篡改猴）→ 详细信息</b>，打开「允许用户脚本 / Allow user scripts」。</li>
                            <li><b>把 v13.6.5 安装进 Tampermonkey（新手照这里点）：</b>
                                <ol>
                                    <li>打开官方 GitHub 仓库，点击脚本文件 <code>ulearning-auto-v13.6.5.user.js</code>，进入代码页面后点击右上方的 <b>Raw</b>（原始文件）。</li>
                                    <li>正常情况下，浏览器会自动弹出 Tampermonkey 的「安装用户脚本」页面。核对脚本名、版本 <code>13.6.5</code>、作者 <code>Keep-exploring</code> 和来源是 GitHub 仓库后，点击页面上的 <b>安装</b> 按钮。成功后 Tampermonkey 管理面板会出现本脚本，并显示为启用状态。</li>
                                    <li><b>如果点 Raw 后只显示一大段代码，没有弹出安装页：</b>在代码页面按 <code>Ctrl+A</code> 全选、<code>Ctrl+C</code> 复制；点浏览器右上角 Tampermonkey 图标 →「管理面板」→ 点顶部「+」（添加新脚本）；在编辑器中按 <code>Ctrl+A</code> 全选并删除默认模板，再按 <code>Ctrl+V</code> 粘贴完整脚本，按 <code>Ctrl+S</code> 保存；最后确认该脚本在管理面板中已启用。</li>
                                    <li>如果拿到的是本地 <code>.user.js</code> 文件：右键用记事本打开 → <code>Ctrl+A</code> 全选复制，再按上一条粘贴到 Tampermonkey 的「+ 添加新脚本」中保存即可。</li>
                                    <li><b>如果拿到的是 Word 文档（.docx / .doc）：</b>用 Word 打开并确认里面是完整脚本代码，按 <code>Ctrl+A</code> 全选、<code>Ctrl+C</code> 复制；打开记事本按 <code>Ctrl+V</code> 粘贴成纯文本（去掉 Word 格式和弯引号影响），再 <code>Ctrl+A</code>、<code>Ctrl+C</code> 复制；然后按上一条粘贴到 Tampermonkey 的「+ 添加新脚本」中保存。若保存报错，说明文档代码不完整或被 Word 改坏，请改用官方 GitHub Raw 或原始 <code>.user.js</code>。</li>
                                </ol>
                            </li>
                            <li><b>打开课件确认：</b>安装完成后，从优学院课程章节列表点击「继续学习」重新进入课件（不要只刷新旧的已打开页面）。如果还没有看到助手面板，请检查：当前是不是 <code>learnCourse</code> 课件页、前两步开关是否打开、Tampermonkey 和本脚本是否都处于启用状态、是否同时启用了旧版优学院脚本。</li>
                        </ol>
                        <div class="ul-help-tip">前两步是浏览器和 Tampermonkey 的安全设置，脚本无权也不会替你自动打开；第三步必须由使用者亲自确认安装。请只从作者官方 GitHub 仓库获取脚本，不要安装陌生人发来的修改版。</div>

                        <h3 id="ul-h-start">一分钟上手</h3>
                        <ol>
                            <li>从课程章节列表点「继续学习」进入课件，脚本按面板设置自动运行。更新或重装脚本后，也请先返回章节列表再重新打开，不建议直接刷新学习页面。</li>
                            <li>右上角面板保持 v13.1 的简洁样式：所有常用开关直接可见，可拖动；点标题栏的 <b>收起</b> 可隐藏整块面板，点 <b>使用说明</b> 随时打开本页。自动作答下面的重刷、显示答案、题型选项始终保持显示，可随时设置。</li>
                            <li>状态条颜色：<b>蓝色</b>=运行/处理中，<b>绿色</b>=全对或本轮结束，<b>橙色</b>=按规则跳过，<b>红色</b>=暂停或异常。</li>
                            <li>需要停止时点「暂停脚本」；恢复时点「已暂停，点击恢复」。恢复后会重置“本轮结束”的暂停状态。</li>
                            <li>面板选项修改后<b>自动保存并立即生效</b>；底部「保存设置」只是手动确认并提示一次。</li>
                        </ol>

                        <h3 id="ul-h-what">它会自动做什么</h3>
                        <ul>
                            <li><b>视频页</b>：自动静音、按设定倍速播放；播放完成自动翻页。平台标记已完成的视频会跳过。</li>
                            <li><b>纯文字页</b>：自动点下一页。</li>
                            <li><b>题目页</b>：先判断是否允许重复刷，再决定自动作答、重做或跳过；不会对一次性题动手。</li>
                            <li><b>章节边界</b>：如果下一章被老师隐藏，会自动按课程树跳到后面最近的可学习章节，不会卡在「本章统计」弹窗。</li>
                        </ul>

                        <h3 id="ul-h-scope">适用范围与不支持的场景</h3>
                        <ul>
                            <li><b>适用</b>：优学院 <code>learnCourse</code> 课件页（<code>*.ulearning.cn/learnCourse/*</code>、<code>*.dgut.edu.cn/learnCourse/*</code>），包括嵌在图文或视频里的练习。</li>
                            <li><b>不适用</b>：独立的「作业」「考试」入口、其他非 <code>learnCourse</code> 页面，以及平台没有返回答案或答案格式无法识别的题目。</li>
                            <li>遇到未识别的特殊题型或异常时，脚本会暂停或跳过，不会乱选，也不会交白卷。</li>
                        </ul>

                        <h3 id="ul-h-config">三种常用配置</h3>
                        <table class="ul-help-table">
                            <tr><th>目标</th><th>建议设置</th></tr>
                            <tr><td><b>只刷课，不碰题</b></td><td>自动播放/翻页、自动静音、自动调速开；自动作答关。题目只按规则跳过。</td></tr>
                            <tr><td><b>刷课 + 刷可多次答题的题目（推荐）</b></td><td>自动播放/翻页、自动静音、自动调速开；自动作答开；未满分自动重刷开；题型全开。想页面更干净可关「显示正确答案」。倍速建议先用合理值试跑一轮。</td></tr>
                            <tr><td><b>只刷部分题型</b></td><td>自动作答开、未满分重刷开；题型只勾需要的（例如只勾选择、判断，关掉填空/简答）。遇到未勾选的题型时脚本会暂停，不会只交一部分。</td></tr>
                        </table>

                        <h3 id="ul-h-policy">刷题次数是怎么读取的</h3>
                        <p>脚本通过优学院页面的 Knockout 数据模型读取，不是猜按钮文字：</p>
                        <ul>
                            <li><code>questionManyChance</code>：是否允许多次作答（1/true 表示允许）</li>
                            <li><code>questionLimitChance</code>：总次数上限；没有限制时通常是 undefined</li>
                            <li><code>pageElement.usedSubmitChance</code>：已用次数；有限次数时剩余 = 上限 − 已用</li>
                        </ul>
                        <table class="ul-help-table">
                            <tr><th>读到的平台规则</th><th>脚本行为</th></tr>
                            <tr><td>允许重复、没有次数上限</td><td>自动作答；答案没取全时走「先提交→再取答案→重做→重新填」；未满分且可重做时也自动重做</td></tr>
                            <tr><td>限制 N 次，剩余 ≥ 2 次</td><td>按可多次答题的题目处理：自动作答，未满分可重做</td></tr>
                            <tr><td>只能一次 / 已用完 / 只剩最后 1 次</td><td><b>直接跳过</b>：不取答案、不选、不提交</td></tr>
                            <tr><td>读不到规则</td><td>等待约 2.5 秒重试；仍读不到按一次性跳过</td></tr>
                        </table>
                        <div class="ul-help-tip">遇到页面显示「限答1次」时，通常读到 <code>questionManyChance=0</code>、<code>usedSubmitChance=1</code>，重做按钮带 <code>disable</code>。这类页面即使已完成也不会被自动重做；未完成则跳过。</div>

                        <h3>未满分自动重刷</h3>
                        <ol>
                            <li>仅当题组已提交、但还有题没有答对时触发。</li>
                            <li>再次确认平台仍允许重做，并找到页面级可见的「重做」按钮（<code>redoQuiz</code>）。</li>
                            <li>点击「重做」→ 等题目恢复到未提交状态 → 重新填正确答案 → 提交 → 检查是否所有题都显示“回答正确”。</li>
                            <li>只有全部正确才翻页；同一题组每次打开页面最多自动重做 2 次，仍失败就暂停提示，避免无效循环。</li>
                        </ol>
                        <h3 id="ul-h-unlimited">不限次数题组的补答流程</h3>
                        <ol>
                            <li><b>触发条件：</b>平台规则为「不限次数可多次作答」、自动作答开启、未满分自动重刷开启，并且首轮取答案时至少有一题没拿到。</li>
                            <li><b>先提交：</b>脚本停止继续填写，直接点击本页「提交」，把当前已填的题（通常其余题留空）交给平台批改，并等待批改完成。</li>
                            <li><b>再取答案：</b>首次提交完成后，重新读取这一页全部题目的答案：先重试后台答案接口和题目模型；如果仍缺答案，就从提交后页面可见的「正确答案：…」区域读取（选择题取字母，判断题取正确/错误，填空/简答取显示文本）。</li>
                            <li><b>重做并重填：</b>确认全部答案都已取到后，点击「重做」并等待页面恢复；再次确认规则仍为不限次数，然后重新填写、提交并检查是否全对。</li>
                            <li><b>次数与兜底：</b>补答计入每页最多 2 次自动重做。若首次提交失败、提交后仍取不全答案、没有「重做」按钮、规则变成限次，或重新填写后仍未满分，脚本会暂停提示。</li>
                        </ol>
                        <div class="ul-help-tip warn"><b>仅限不限次数题组：</b>限次题即使剩余次数 ≥ 2，只要答案没取全仍然暂停，不会拿有限次数去试探提交；只能作答一次的题始终跳过，不取答案、不选、不提交。</div>
                        <div class="ul-help-tip green">安全兜底：填不进去、提交后仍错、或平台不允许重做时，脚本不会继续硬刷；未完成的只能作答一次的题目会走“跳过”，平台若弹“还有题目没有完成”，脚本点的是「确定离开」，不会提交。</div>

                        <h3 id="ul-h-status">状态提示对照表</h3>
                        <table class="ul-help-table">
                            <tr><th>看到的状态 / 日志</th><th>含义</th><th>建议处理</th></tr>
                            <tr><td>蓝色「运行中」</td><td>脚本正常工作</td><td>无需处理。</td></tr>
                            <tr><td>蓝色「可多次答题的题目：正在获取答案并作答… / 正在重做…」</td><td>正在自动答题或重刷</td><td>等待完成，期间不用重复点击。</td></tr>
                            <tr><td>蓝色「可多次答题的题目：答案未获取全，先提交一次… / 已获取答案，正在重做并重新填写…」</td><td>仅不限次数题组触发的补答流程：先提交→再取答案→重做→重新填</td><td>等待完成；若之后变红暂停，再按提示手动处理。</td></tr>
                            <tr><td>橙色「已跳过：只能作答一次 / 次数用完 / 规则不明」</td><td>平台不允许重复，脚本按规则保护</td><td>正常现象，不需要手动处理。</td></tr>
                            <tr><td>绿色「本题组已全部答对 / 重做后已满分」</td><td>本页题目已经满分</td><td>脚本会自动翻页。</td></tr>
                            <tr><td>绿色「本轮学习结束」</td><td>到了最后一页，或后面没有可学习的章节</td><td>不是报错，本轮已结束。</td></tr>
                            <tr><td>红色「已暂停：未获取到答案 / 答案格式无法识别」</td><td>题库没有返回答案或格式看不懂</td><td>手动检查题目或稍后重试，再点恢复。</td></tr>
                            <tr><td>红色「已暂停：提交后仍有错题 / 重做后仍有错」</td><td>平台批改没有全对，脚本停止继续消耗次数</td><td>检查题目、规则或答案，必要时手动处理。</td></tr>
                            <tr><td>红色「已暂停：题型已关闭」</td><td>遇到了在面板里被关掉的题型</td><td>打开对应题型开关后点恢复。</td></tr>
                            <tr><td>红色「已暂停：手动暂停 / 进入页面未自动启动」</td><td>你自己暂停了，或关了「进入页面立即启动」</td><td>点「已暂停，点击恢复」。</td></tr>
                        </table>

                        <h3 id="ul-h-faq">常见问题 FAQ</h3>
                        <ul>
                            <li><b>Q：自动作答开着，为什么不答题？</b><br>A：先看总开关和下面的题型有没有勾选；再看状态条是否显示「已跳过」（平台只允许一次或次数用完），以及脚本是否处于暂停状态。</li>
                            <li><b>Q：有错题，为什么没有自动重刷？</b><br>A：已经满分不会重做；没满分但平台没给可用「重做」按钮、次数已用完、剩余不足两次，或面板关了「未满分且可重做时自动重刷」，都不会重做。</li>
                            <li><b>Q：为什么答案没取全，脚本反而先提交了一次？</b><br>A：只有「不限次数」的题组才这样。脚本先把已填内容提交，让平台完成一次批改，再读取全部题目的答案（后台接口/模型仍缺时，会从页面显示的「正确答案」区域兜底读取），然后「重做」并重新填写。限次题不会这样试探；如果首次提交后接口、模型和可见页面都取不到，脚本会暂停。</li>
                            <li><b>Q：为什么显示「已跳过」也不提交？</b><br>A：这是保护规则。只能答一次或剩余不足两次的题，脚本不取答案、不选、不提交；平台若弹“还有题目没有完成”，脚本点「确定离开」。</li>
                            <li><b>Q：脚本暂停了怎么办？</b><br>A：先看红色状态说明；处理完原因后点「已暂停，点击恢复」。如果只是到了最后一页，绿色「本轮学习结束」不是错误。</li>
                            <li><b>Q：为什么视频没声音或速度很快？</b><br>A：检查「自动静音」「自动调速」和速率输入；想恢复原速，取消自动调速或把速率改成 1。</li>
                            <li><b>Q：改了设置什么时候生效？</b><br>A：修改任意选项立即自动保存并生效；当前视频的静音和倍速会立刻校准，其他规则从下一次判断开始使用新设置。</li>
                            <li><b>Q：为什么有时候不翻页？</b><br>A：视频还没播完、题目正在作答/重做，或已经到了最后可学习页面；看状态条和日志即可区分。</li>
                            <li><b>Q：平台改版或脚本没反应怎么办？</b><br>A：先在 Tampermonkey 暂停脚本，查看 F12 控制台 <code>[优学院v13]</code> 日志；更新/重装后要从章节列表重新打开。反馈问题时可用本页底部「复制诊断信息」。</li>
                        </ul>

                        <h3 id="ul-h-options">面板选项解释</h3>
                        <ul>
                            <li><b>自动播放/翻页、自动静音、自动调速与速率</b>：调速关闭后不会锁定倍速，自动静音和自动调速可单独开关。</li>
                            <li><b>自动作答</b>：总开关。下面的未满分重刷、显示答案、题型选项始终显示，可以单独调整；打开总开关时默认勾选全部子选项，关闭时所有题目按“不刷题”跳过。</li>
                            <li><b>未满分自动重刷</b>：只在自动作答开启且平台允许重做时生效；关闭后未满分的已提交题组不会重做，直接翻页。不限次数题组遇答案没取全时，也需要此开关开启才会进入「先提交→再取答案→重做→重新填」流程；关闭时按普通失败暂停。</li>
                            <li><b>显示正确答案</b>：只是把脚本读到的答案用红字提示出来，方便核对；不影响是否作答。</li>
                            <li><b>自动作答题型</b>：选择题、判断题、填空/简答。关掉某题型后若遇到该题型，脚本会暂停而不是只交一部分答案。</li>
                            <li><b>进入页面立即启动</b>：关闭后进入课件是暂停状态，需要手动恢复。</li>
                            <li><b>深色模式</b>：面板和本说明弹窗一起变深色。</li>
                        </ul>

                        <h3 id="ul-h-privacy">数据与隐私</h3>
                        <ul>
                            <li>脚本代码只在浏览器本地运行，不收集或上传你的账号密码、Cookie 给脚本作者或第三方。</li>
                            <li>面板设置只保存在当前站点的浏览器本地存储 <code>localStorage</code>（键名 <code>UL_Config_v13</code>），清除该站点数据或换浏览器后需要重新设置。</li>
                            <li>答案只从当前页面已加载的数据模型或平台页面/接口读取；脚本没有自己的远程服务器，不会把学习记录发送给作者。</li>
                            <li>运行日志只保存在当前页面内存 <code>window.__UL_V13__</code>，关闭或离开页面即清空；只有你主动点「复制诊断信息」时才会写入剪贴板。</li>
                        </ul>

                        <h3 id="ul-h-logs">排查与日志</h3>
                        <ul>
                            <li>页面按 <b>F12</b> → Console，过滤 <code>[优学院v13]</code>，可以看到每次页面切换、规则判定、作答/重做/跳过原因。</li>
                            <li>也可以在控制台查看 <code>window.__UL_V13__</code>：当前版本、status、最近日志、config。</li>
                            <li>暂停原因常见为：答案接口失败、答案格式无法识别、提交后仍有错、重做后状态异常、没有可学习章节。处理后可点面板恢复。</li>
                            <li>倍速过高可能被平台判定异常，建议按自己需要选择合理倍速；自动作答请结合课程规则自行评估使用。</li>
                        </ul>
                        <h3 id="ul-h-author">作者、来源与反馈</h3>
                        <ul>
                            <li><b>作者：</b>Keep-exploring</li>
                            <li><b>官方仓库：</b><a href="https://github.com/Keep-exploring/ulearning-auto-player" target="_blank" rel="noopener noreferrer">github.com/Keep-exploring/ulearning-auto-player</a></li>
                            <li><b>问题反馈 / 优化建议：</b>欢迎通过 <a href="https://github.com/Keep-exploring/ulearning-auto-player/issues" target="_blank" rel="noopener noreferrer">GitHub Issues</a> 联系作者；提交前请附脚本版本、浏览器版本、脱敏后的状态或日志、复现步骤。</li>
                            <li>请勿在反馈中发送账号密码、Cookie、Token、学号、姓名或未打码的成绩/课程截图。</li>
                            <li>请只从上述官方仓库获取和更新脚本；任何第三方修改、转载或二次打包版本均与作者无关。</li>
                        </ul>
                        <h3 id="ul-h-disclaimer">免责声明</h3>
                        <p>本脚本仅用于学习交流与个人自动化技术研究，不是优学院官方或授权产品。脚本按页面可读取的数据模型运行，不保证与平台后续版本兼容，也不保证作答结果、成绩或学习记录准确有效。使用自动化脚本可能违反学校、课程或平台的管理规定，由此产生的学习记录异常、成绩无效、账号受限等风险由使用者自行承担；请在使用前了解并遵守相关规则。</p>
                    </div>
                    <div class="ul-help-foot">
                        <span class="ul-help-foot-note">修改设置会自动保存 · 可随时点右上角「使用说明」再次查看</span>
                        <button type="button" class="ul-help-copy" id="UL_HelpCopy">复制诊断信息</button>
                        <button type="button" class="ul-help-ok" id="UL_HelpOk">我知道了</button>
                    </div>
                </div>
            `;
            document.body.appendChild(helpMask);
            function openHelp() {
                helpMask.classList.toggle('ul-dark', !!config.darkMode);
                helpMask.classList.add('ul-open');
                helpMask.setAttribute('aria-hidden', 'false');
            }
            function closeHelp() {
                helpMask.classList.remove('ul-open');
                helpMask.setAttribute('aria-hidden', 'true');
            }
            document.getElementById('btnHelp').addEventListener('click', function (e) { e.stopPropagation(); openHelp(); });
            document.getElementById('UL_HelpClose').addEventListener('click', closeHelp);
            document.getElementById('UL_HelpOk').addEventListener('click', closeHelp);
            helpMask.addEventListener('click', function (e) { if (e.target === helpMask) closeHelp(); });
            document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && helpMask.classList.contains('ul-open')) closeHelp(); });

            // 说明顶部快捷跳转
            Array.prototype.slice.call(helpMask.querySelectorAll('.ul-help-toc button[data-target]')).forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var target = document.getElementById(this.getAttribute('data-target'));
                    if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                });
            });

            // 复制诊断信息（仅用户主动点击时写入剪贴板）
            var copyDiagBtn = document.getElementById('UL_HelpCopy');
            copyDiagBtn.addEventListener('click', function () {
                var diag = {
                    time: new Date().toISOString(),
                    version: '13.6.5',
                    site: location.hostname,
                    status: currentStatusText,
                    config: {
                        autoPlay: config.autoPlay, autoMute: config.autoMute, autoChangeRate: config.autoChangeRate,
                        speed: config.speed, autoStart: config.autoStart, autoAnswer: config.autoAnswer,
                        autoRedoWrong: config.autoRedoWrong, autoShowAnswer: config.autoShowAnswer,
                        autoAnswerChoices: config.autoAnswerChoices, autoAnswerJudges: config.autoAnswerJudges,
                        autoAnswerFills: config.autoAnswerFills
                    },
                    logs: logHistory.slice(-60)
                };
                var text = JSON.stringify(diag, null, 2);
                function mark(ok) {
                    copyDiagBtn.textContent = ok ? '已复制 ✓' : '复制失败';
                    setTimeout(function () { copyDiagBtn.textContent = '复制诊断信息'; }, 1800);
                }
                function fallbackCopy() {
                    var ta = document.createElement('textarea');
                    ta.value = text;
                    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
                    document.body.appendChild(ta);
                    ta.select();
                    var ok = false;
                    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
                    ta.remove();
                    mark(ok);
                }
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        navigator.clipboard.writeText(text).then(function () { mark(true); }).catch(fallbackCopy);
                    } else fallbackCopy();
                } catch (e) { fallbackCopy(); }
            });

            // ---------- 折叠 / 拖动 ----------
            var content = panel.querySelector('.content');
            var toggleBtn = panel.querySelector('.toggle-btn');
            var collapsed = false;
            toggleBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                collapsed = !collapsed;
                content.style.display = collapsed ? 'none' : 'block';
                this.textContent = collapsed ? '展开' : '收起';
                this.title = collapsed ? '展开面板' : '收起面板';
            });

            pauseBtn.addEventListener('click', function () {
                scriptPaused = !scriptPaused;
                this.textContent = scriptPaused ? '已暂停，点击恢复' : '暂停脚本';
                log(scriptPaused ? '脚本已手动暂停' : '脚本已手动恢复');
                if (scriptPaused) {
                    setStatus('已手动暂停');
                } else {
                    if (courseCompleted) { courseCompleted = false; log('重置完成状态'); }
                    completeAttempts = 0;
                    navKey = '';
                    navAt = 0;
                    navStalls = 0;
                    pendingLeave = false;
                    unknownSince = 0;
                    lastLoggedSig = '';
                    lastJumpKey = '';
                    lastJumpAt = 0;
                    jobToken++;
                    quizBusy = false;
                    enforceAllVideos();
                    setStatus('运行中');
                }
            });

            // ---------- 读取/保存配置：首次使用默认全开，只继承旧版播放偏好 ----------
            (function loadConfig() {
                var raw = localStorage.getItem(CONFIG_KEY);
                if (raw) {
                    try {
                        var saved = JSON.parse(raw);
                        Object.keys(config).forEach(function (k) {
                            if (Object.prototype.hasOwnProperty.call(saved, k)) config[k] = saved[k];
                        });
                    } catch (e) { error('读取 v13 配置失败：' + e); }
                } else {
                    try {
                        var legacyRaw = localStorage.getItem('UL_Config_v121') || localStorage.getItem('UL_Config');
                        if (legacyRaw) {
                            var legacy = JSON.parse(legacyRaw);
                            ['autoPlay', 'autoMute', 'autoChangeRate', 'speed', 'darkMode'].forEach(function (k) {
                                if (Object.prototype.hasOwnProperty.call(legacy, k)) config[k] = legacy[k];
                            });
                        }
                    } catch (e2) { /* ignore legacy */ }
                    saveConfig();
                }
                if (typeof config.speed !== 'number' || !Number.isFinite(config.speed)) config.speed = DEFAULT_SPEED;
                if (config.speed > 15) config.speed = 15;
                if (config.speed < 0.25) config.speed = 0.25;
                applyConfigToUI(panel);
                if (W.__UL_V13__) W.__UL_V13__.config = config;
            })();

            // ---------- 设置即时生效：所有改动自动保存 ----------
            document.getElementById('btnSave').addEventListener('click', function () {
                persistFromUI(panel, true, true, '已保存 ✓');
            });

            ['chkAutoPlay', 'chkAutoMute', 'chkAutoRate', 'chkAutoAnswer', 'chkAutoRedoWrong',
                'chkShowAnswer', 'chkAnswerChoice', 'chkAnswerJudge', 'chkAnswerFill',
                'chkAutoStart', 'chkDarkMode'].forEach(function (id) {
                var el = document.getElementById(id);
                if (el) el.addEventListener('change', function () {
                    if (id === 'chkAutoAnswer') {
                        // 保持与 v13.1 一致的联动：开总开关默认勾选下面全部选项；关总开关只影响是否执行。
                        var on = this.checked;
                        ['chkAutoRedoWrong', 'chkShowAnswer', 'chkAnswerChoice', 'chkAnswerJudge', 'chkAnswerFill'].forEach(function (subId) {
                            var sub = document.getElementById(subId);
                            if (sub) sub.checked = on;
                        });
                    }
                    persistFromUI(panel, false, false, '已自动保存 ✓');
                });
            });

            var speedInput = document.getElementById('inputSpeed');
            speedInput.addEventListener('input', function () { updateSpeedUI(panel); });
            speedInput.addEventListener('change', function () {
                var val = parseFloat(this.value);
                if (isNaN(val)) val = DEFAULT_SPEED;
                if (val > 15) val = 15;
                if (val < 0.25) val = 0.25;
                this.value = val;
                persistFromUI(panel, false, true, '倍速已保存：' + val + '× ✓');
            });

            // ---------- 鼠标拖动面板 ----------
            (function enableDrag() {
                var dragging = false, sx = 0, sy = 0, sl = 0, st = 0;
                panel.addEventListener('mousedown', function (e) {
                    var tag = (e.target.tagName || '').toLowerCase();
                    if (tag === 'input' || tag === 'button' || tag === 'a' || tag === 'select' || tag === 'label') return;
                    if (e.target.classList.contains('toggle-btn') || e.target.classList.contains('ul-help-btn')) return;
                    dragging = true;
                    var rect = panel.getBoundingClientRect();
                    sx = e.clientX; sy = e.clientY; sl = rect.left; st = rect.top;
                    panel.style.right = 'auto';
                    panel.style.left = sl + 'px';
                    panel.style.top = st + 'px';
                    e.preventDefault();
                });
                document.addEventListener('mousemove', function (e) {
                    if (!dragging) return;
                    panel.style.left = (sl + e.clientX - sx) + 'px';
                    panel.style.top = (st + e.clientY - sy) + 'px';
                });
                document.addEventListener('mouseup', function () { dragging = false; });
            })();

            setStatus('已加载，等待运行');
            log('控制面板加载完成（v13.6.5 简洁列表式 + 使用说明）');
        } catch (e) {
            error('构建面板失败：' + e);
        }
    }

    // ========== 启动 ==========
    function init() {
        try {
            buildPanel();
            startAntiIdle();
            refreshPageContext();

            if (config.autoStart === false) {
                scriptPaused = true;
                if (pauseBtn) pauseBtn.textContent = '已暂停，点击恢复';
                log('根据配置：脚本以暂停状态进入，点面板上的「已暂停，点击恢复」启动');
                setStatus('已暂停（进入页面未自动启动）');
            } else {
                setStatus('运行中');
            }

            log('脚本 v13.6.5 初始化完成；当前页：' + (currentPageName() || pageKey || '未识别'));
            setTimeout(mainLoop, 1200);
        } catch (e) {
            error('初始化失败：' + e);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
