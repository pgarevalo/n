(function () {
    'use strict';

    const {
        htmlToMarkdown,
        markdownToFragment,
        sanitizeDomTree,
        normalizeHref,
        isSafeUrl
    } = window.NotekipMarkdown;

    const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB
    const MAX_DROPPED_FILES = 10;
    const MAX_TITLE_LENGTH = 120;
    const VALID_MODES = new Set(['plain', 'preview', 'split']);
    const SUPPORTED_FILE_EXT_RE = /\.(txt|md)$/i;
    const ALLOWED_FONT_SIZES = new Set(['12px', '14px', '16px', '18px', '20px', '24px']);
    const DEFAULT_FONT_SIZE = '14px';
    const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
    const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*]/g;
    const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
    const GENERIC_NOTE_TITLE_RE = /^Note \d+$/;
    const LOCAL_STORAGE_PREFIX = 'notekip:';
    const COPY_BTN_LABEL = 'Copy Markdown';

    const PLACEHOLDER_PLAIN = 'Start typing...';
    const PLACEHOLDER_PREVIEW = '# Write Markdown here... live preview appears on the right';
    const PLACEHOLDER_SPLIT = '# Markdown code will appear here... (editable too)';

    let notes = [];
    let activeNoteId = null;
    let splitRatio = 50;
    let saveTimer = null;
    let statusTimer = null;
    let previewTimer = null;
    let copyTimer = null;
    let anchorHighlightTimer = null;
    let anchorHighlightEl = null;
    let isRenaming = false;
    let dragDepth = 0;
    let savedSelectionRange = null;
    let activeLinkElement = null;
    const ownWriteTokens = new Set();
    const codeCopyTimers = new WeakMap();

    // DOM references
    const tabBar = document.getElementById('tab-bar');
    const addBtn = document.getElementById('add-tab-btn');
    const workspace = document.getElementById('workspace');
    const paneLeft = document.getElementById('pane-left');
    const paneRight = document.getElementById('pane-right');
    const panePreview = document.getElementById('pane-preview');
    const divider = document.getElementById('divider');

    const editor = document.getElementById('editor');
    const noteArea = document.getElementById('note-area');
    const previewScroll = document.getElementById('preview-scroll');
    const previewContent = document.getElementById('preview-content');
    const dropOverlay = document.getElementById('drop-overlay');
    const copyBtn = document.getElementById('copy-btn');

    const linkBar = document.getElementById('link-bar');
    const linkUrlInput = document.getElementById('link-url-input');
    const linkApplyBtn = document.getElementById('link-apply-btn');
    const linkRemoveBtn = document.getElementById('link-remove-btn');
    const linkCancelBtn = document.getElementById('link-cancel-btn');
    const formatButtons = Array.from(document.querySelectorAll('.fmt-btn'));
    const modeButtons = Array.from(document.querySelectorAll('.mode-seg-btn'));

    const fileInput = document.getElementById('file-input');
    const fontSizeSelect = document.getElementById('font-size');
    const themeBtn = document.getElementById('theme-btn');
    const openBtn = document.getElementById('open-btn');
    const downloadBtn = document.getElementById('download-btn');
    const statusText = document.getElementById('status');

    // --- Storage helpers (chrome.storage.local with localStorage fallback) ---

    const hasChromeStorage =
        typeof chrome !== 'undefined' &&
        chrome.storage &&
        chrome.storage.local;

    function storageGet(keys, callback) {
        if (hasChromeStorage) {
            chrome.storage.local.get(keys, result => {
                if (chrome.runtime && chrome.runtime.lastError) {
                    console.error('Failed to load data:', chrome.runtime.lastError.message);
                    callback({}, true);
                    return;
                }
                callback(result || {}, false);
            });
            return;
        }
        const out = {};
        for (const key of keys) {
            try {
                const raw = localStorage.getItem(LOCAL_STORAGE_PREFIX + key);
                if (raw !== null) out[key] = JSON.parse(raw);
            } catch (_) {
                // Ignore malformed localStorage entries
            }
        }
        callback(out, false);
    }

    function storageSet(items, callback) {
        if (hasChromeStorage) {
            chrome.storage.local.set(items, () => {
                const hasErr = Boolean(chrome.runtime && chrome.runtime.lastError);
                if (hasErr) {
                    console.error('Failed to save data:', chrome.runtime.lastError.message);
                }
                if (callback) callback(!hasErr);
            });
            return;
        }
        let ok = true;
        for (const [key, value] of Object.entries(items)) {
            try {
                localStorage.setItem(LOCAL_STORAGE_PREFIX + key, JSON.stringify(value));
            } catch (_) {
                ok = false;
            }
        }
        if (callback) callback(ok);
    }

    // --- General utilities ---

    function generateId() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        let id = Date.now();
        while (notes.some(n => n.id === id)) {
            id += 1;
        }
        return id;
    }

    function setStatus(message, resetAfterMs = 0) {
        if (statusTimer !== null) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        statusText.textContent = message;
        if (resetAfterMs > 0) {
            statusTimer = setTimeout(() => {
                statusText.textContent = 'Auto-saved';
                statusTimer = null;
            }, resetAfterMs);
        }
    }

    function sanitizeTitle(raw, fallback = 'Untitled') {
        if (typeof raw !== 'string') return fallback;
        const cleaned = raw.replace(CONTROL_AND_BIDI_RE, '').trim().slice(0, MAX_TITLE_LENGTH);
        return cleaned || fallback;
    }

    function getNoteExtension(note) {
        if (note && typeof note.title === 'string') {
            if (/\.md$/i.test(note.title.trim())) return '.md';
            if (/\.txt$/i.test(note.title.trim())) return '.txt';
        }
        if (note && (note.fileExt === '.md' || note.mode === 'split')) {
            return '.md';
        }
        return '.txt';
    }

    function sanitizeFileName(rawTitle, extension = '.txt') {
        const ext = extension === '.md' ? '.md' : '.txt';
        const cleaned = (typeof rawTitle === 'string' ? rawTitle : '')
            .replace(CONTROL_AND_BIDI_RE, '')
            .replace(INVALID_FILENAME_CHARS_RE, '_')
            .replace(/\.(txt|md)$/i, '')
            .replace(/^[\s.]+|[\s.]+$/g, '')
            .replace(/\s+/g, ' ')
            .slice(0, 100);

        let base = cleaned || 'Note';
        if (WINDOWS_RESERVED_NAME_RE.test(base)) {
            base = `${base}_note`;
        }
        return `${base}${ext}`;
    }

    function getSuggestedSaveFileName(note, ext) {
        const title = note ? note.title : 'Note';
        if (ext === '.md' && GENERIC_NOTE_TITLE_RE.test(title)) {
            const firstHeading = (noteArea.value || '').match(/^#{1,3}\s+(.+)$/m);
            if (firstHeading && firstHeading[1]) {
                const slug = firstHeading[1]
                    .replace(CONTROL_AND_BIDI_RE, '')
                    .replace(INVALID_FILENAME_CHARS_RE, '_')
                    .replace(/\s+/g, '-')
                    .replace(/^[-_.]+|[-_.]+$/g, '')
                    .slice(0, 60)
                    .toLowerCase();
                if (slug) {
                    return sanitizeFileName(slug, '.md');
                }
            }
        }
        return sanitizeFileName(title, ext);
    }

    function normalizeMode(mode) {
        return VALID_MODES.has(mode) ? mode : 'plain';
    }

    function getCurrentWorkspaceMode() {
        if (workspace.classList.contains('split-mode')) return 'split';
        if (workspace.classList.contains('preview-mode')) return 'preview';
        return 'plain';
    }

    function sanitizeNotesList(rawNotes) {
        if (!Array.isArray(rawNotes)) return [];
        const seenIds = new Set();
        const valid = [];

        for (const item of rawNotes) {
            if (!item || typeof item !== 'object') continue;
            let id = item.id;
            const validId =
                (typeof id === 'string' && id.length > 0) ||
                (typeof id === 'number' && Number.isFinite(id));
            if (!validId || seenIds.has(id)) {
                id = generateId();
            }
            seenIds.add(id);

            const mode = normalizeMode(item.mode);
            const fileExt = item.fileExt === '.md' || mode === 'split' ? '.md' : '.txt';

            valid.push({
                id,
                title: sanitizeTitle(item.title, `Note ${valid.length + 1}`),
                content: typeof item.content === 'string' ? item.content : '',
                fileExt,
                mode
            });
        }
        return valid;
    }

    function getNextNoteTitle() {
        let num = notes.length + 1;
        while (notes.some(n => n.title === `Note ${num}`)) {
            num += 1;
        }
        return `Note ${num}`;
    }

    function getActiveNote() {
        return notes.find(n => n.id === activeNoteId) || null;
    }

    function ensureValidState(rawNotes, rawActiveId) {
        const sanitized = sanitizeNotesList(rawNotes);
        if (sanitized.length > 0) {
            notes = sanitized;
        } else {
            notes = [{
                id: generateId(),
                title: 'Note 1',
                content: '',
                fileExt: '.txt',
                mode: 'plain'
            }];
        }

        if (notes.some(n => n.id === rawActiveId)) {
            activeNoteId = rawActiveId;
        } else {
            activeNoteId = notes[0].id;
        }
    }

    // --- Theme, Font Size, Split Ratio, Mode ---

    function applyTheme(theme) {
        const isDark = theme === 'dark';
        document.body.classList.toggle('dark-mode', isDark);
        themeBtn.textContent = isDark ? 'Light Mode' : 'Dark Mode';
    }

    function applyFontSize(size) {
        const validSize = ALLOWED_FONT_SIZES.has(size) ? size : DEFAULT_FONT_SIZE;
        document.documentElement.style.setProperty('--editor-font-size', validSize);
        fontSizeSelect.value = validSize;
        return validSize;
    }

    function applySplitRatio(ratio) {
        const clamped = Math.min(80, Math.max(20, Number(ratio) || 50));
        splitRatio = clamped;
        const mode = getCurrentWorkspaceMode();
        if (mode === 'preview') {
            paneRight.style.flexBasis = `${clamped}%`;
            panePreview.style.flexBasis = `${100 - clamped}%`;
        } else {
            paneLeft.style.flexBasis = `${clamped}%`;
            paneRight.style.flexBasis = `${100 - clamped}%`;
        }
        return clamped;
    }

    function applyWorkspaceMode(mode) {
        const resolved = normalizeMode(mode);
        const isSplit = resolved === 'split';
        const isPreview = resolved === 'preview';

        workspace.classList.toggle('split-mode', isSplit);
        workspace.classList.toggle('preview-mode', isPreview);

        for (const btn of modeButtons) {
            const isActive = btn.dataset.mode === resolved;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-pressed', String(isActive));
        }

        noteArea.placeholder = isSplit
            ? PLACEHOLDER_SPLIT
            : isPreview
                ? PLACEHOLDER_PREVIEW
                : PLACEHOLDER_PLAIN;

        if (isSplit || isPreview) {
            applySplitRatio(splitRatio);
        }
        if (!isSplit) {
            closeLinkBar(false);
        }
    }

    // --- Bidirectional Markdown Sync & Read-Only Preview ---

    function clearAnchorHighlight() {
        if (anchorHighlightTimer !== null) {
            clearTimeout(anchorHighlightTimer);
            anchorHighlightTimer = null;
        }
        if (anchorHighlightEl) {
            anchorHighlightEl.classList.remove('md-anchor-highlight');
            anchorHighlightEl = null;
        }
    }

    function renderMarkdownToPreview(markdown, { preserveScroll = false } = {}) {
        const prevScrollTop = preserveScroll && previewScroll ? previewScroll.scrollTop : 0;
        clearAnchorHighlight();
        previewContent.replaceChildren();
        const fragment = markdownToFragment(markdown || '', document, { mode: 'preview' });
        if (fragment) {
            previewContent.appendChild(fragment);
        }
        if (preserveScroll && previewScroll) {
            previewScroll.scrollTop = prevScrollTop;
        }
    }

    function findPreviewAnchorHeading(rawHash) {
        if (!rawHash) return null;
        let decoded = rawHash;
        try {
            decoded = decodeURIComponent(rawHash);
        } catch (_) {
            decoded = rawHash;
        }
        const target = decoded.trim().toLowerCase();
        if (!target) return null;
        const collapsedTarget = target.replace(/-+/g, '-');

        const headings = previewContent.querySelectorAll('[data-md-anchor]');
        let relaxedMatch = null;
        for (const el of headings) {
            const slug = (el.getAttribute('data-md-anchor') || '').toLowerCase();
            if (slug === target) {
                return el;
            }
            if (!relaxedMatch && slug.replace(/-+/g, '-') === collapsedTarget) {
                relaxedMatch = el;
            }
        }
        return relaxedMatch;
    }

    function getScrollRatio(el) {
        if (!el) return 0;
        const max = el.scrollHeight - el.clientHeight;
        if (max <= 0) return 0;
        return Math.min(1, Math.max(0, el.scrollTop / max));
    }

    function restoreScrollRatio(el, ratio) {
        if (!el) return;
        if (!Number.isFinite(ratio) || ratio <= 0) {
            el.scrollTop = 0;
            return;
        }
        requestAnimationFrame(() => {
            const max = el.scrollHeight - el.clientHeight;
            if (max > 0) {
                el.scrollTop = Math.round(max * ratio);
            }
        });
    }

    function isEditorEffectivelyEmpty() {
        const text = (editor.textContent || '').replace(/\u00A0/g, ' ').trim();
        if (text.length > 0) return false;
        return !editor.querySelector('pre, blockquote, ul, ol, h1, h2, h3, h4, h5, h6, hr');
    }

    function normalizeEmptyEditor() {
        if (isEditorEffectivelyEmpty() && editor.childNodes.length > 0) {
            editor.replaceChildren();
        }
    }

    function renderMarkdownToEditor(markdown) {
        editor.replaceChildren();
        const fragment = markdownToFragment(markdown || '', document);
        if (fragment) {
            editor.appendChild(fragment);
        }
        updateToolbarState();
    }

    function cancelPendingPreview() {
        if (previewTimer !== null) {
            clearTimeout(previewTimer);
            previewTimer = null;
        }
    }

    function schedulePreviewRender() {
        cancelPendingPreview();
        previewTimer = setTimeout(() => {
            previewTimer = null;
            const note = getActiveNote();
            if (!note) return;
            if (note.mode === 'split') {
                renderMarkdownToEditor(noteArea.value);
            } else if (note.mode === 'preview') {
                renderMarkdownToPreview(noteArea.value, { preserveScroll: true });
            }
        }, 120);
    }

    function onRichEditorChanged() {
        cancelPendingPreview();
        normalizeEmptyEditor();
        const md = htmlToMarkdown(editor);
        noteArea.value = md;
        const note = getActiveNote();
        if (note) {
            note.content = md;
        }
        updateToolbarState();
        scheduleSave();
    }

    // --- Persistence ---

    function saveCurrentNote() {
        const note = getActiveNote();
        if (note) {
            note.content = noteArea.value;
        }
    }

    function saveAllData() {
        if (saveTimer !== null) {
            clearTimeout(saveTimer);
            saveTimer = null;
        }

        const writeToken = generateId();
        ownWriteTokens.add(writeToken);
        if (ownWriteTokens.size > 50) {
            const first = ownWriteTokens.values().next().value;
            ownWriteTokens.delete(first);
        }

        storageSet(
            { allNotes: notes, lastActiveId: activeNoteId, _writeToken: writeToken },
            ok => {
                if (!ok) {
                    setStatus('Save failed');
                    return;
                }
                if (saveTimer === null) {
                    if (statusTimer !== null) clearTimeout(statusTimer);
                    statusTimer = setTimeout(() => {
                        statusText.textContent = 'Auto-saved';
                        statusTimer = null;
                    }, 200);
                }
            }
        );
    }

    function scheduleSave() {
        setStatus('Saving...');
        if (saveTimer !== null) {
            clearTimeout(saveTimer);
        }
        saveTimer = setTimeout(() => {
            saveTimer = null;
            saveAllData();
        }, 300);
    }

    function flushPendingSave() {
        if (saveTimer !== null) {
            saveCurrentNote();
            saveAllData();
        }
    }

    // --- Tab Management ---

    function renderTabs() {
        const existingTabs = tabBar.querySelectorAll('.tab');
        existingTabs.forEach(t => {
            if (t.parentNode === tabBar) {
                tabBar.removeChild(t);
            }
        });

        notes.forEach(note => {
            const tab = document.createElement('div');
            tab.className = `tab ${note.id === activeNoteId ? 'active' : ''}`;
            tab.dataset.id = String(note.id);
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-selected', String(note.id === activeNoteId));

            const titleSpan = document.createElement('span');
            titleSpan.className = 'tab-title';
            titleSpan.textContent = note.title;
            titleSpan.title = note.title;

            titleSpan.addEventListener('dblclick', e => {
                e.stopPropagation();
                renameTab(note.id, titleSpan);
            });

            tab.appendChild(titleSpan);

            if (note.mode === 'split') {
                const badge = document.createElement('span');
                badge.className = 'tab-badge';
                badge.textContent = 'MD';
                badge.title = 'Markdown Helper active';
                tab.appendChild(badge);
            } else if (note.mode === 'preview') {
                const badge = document.createElement('span');
                badge.className = 'tab-badge tab-badge-preview';
                badge.textContent = 'VIEW';
                badge.title = 'Markdown Preview active';
                tab.appendChild(badge);
            }

            const closeBtn = document.createElement('span');
            closeBtn.className = 'close-tab';
            closeBtn.textContent = '×';
            closeBtn.setAttribute('aria-label', `Delete ${note.title}`);
            closeBtn.title = 'Delete note';
            closeBtn.addEventListener('click', e => {
                e.stopPropagation();
                deleteTab(note.id);
            });

            tab.addEventListener('click', () => switchTab(note.id));

            tab.appendChild(closeBtn);
            tabBar.insertBefore(tab, addBtn);
        });
    }

    function updateActiveTabClasses() {
        const tabs = tabBar.querySelectorAll('.tab');
        tabs.forEach(tab => {
            const isActive = tab.dataset.id === String(activeNoteId);
            tab.classList.toggle('active', isActive);
            tab.setAttribute('aria-selected', String(isActive));
        });
    }

    function loadActiveNote(focusTarget = false) {
        cancelPendingPreview();
        clearAnchorHighlight();
        closeLinkBar(false);

        const note = getActiveNote();
        const content = note ? note.content : '';
        const mode = normalizeMode(note ? note.mode : 'plain');

        noteArea.value = content;
        applyWorkspaceMode(mode);

        if (mode === 'split') {
            previewContent.replaceChildren();
            renderMarkdownToEditor(content);
            if (focusTarget) editor.focus();
        } else if (mode === 'preview') {
            editor.replaceChildren();
            renderMarkdownToPreview(content);
            if (previewScroll) previewScroll.scrollTop = 0;
            if (focusTarget) noteArea.focus();
        } else {
            editor.replaceChildren();
            previewContent.replaceChildren();
            if (focusTarget) noteArea.focus();
        }
    }

    function switchTab(id) {
        if (activeNoteId === id) return;
        cancelPendingPreview();
        saveCurrentNote();
        activeNoteId = id;
        loadActiveNote(true);
        updateActiveTabClasses();
        saveAllData();
    }

    function createAndOpenNote(title, content, fileExt = '.txt', mode = 'plain') {
        cancelPendingPreview();
        saveCurrentNote();
        const resolvedMode = normalizeMode(mode);
        const resolvedExt = fileExt === '.md' || resolvedMode === 'split' ? '.md' : '.txt';
        const newNote = {
            id: generateId(),
            title: sanitizeTitle(title, getNextNoteTitle()),
            content: typeof content === 'string' ? content : '',
            fileExt: resolvedExt,
            mode: resolvedMode
        };
        notes.push(newNote);
        activeNoteId = newNote.id;
        renderTabs();
        loadActiveNote(true);
        saveAllData();
        tabBar.scrollLeft = tabBar.scrollWidth;
    }

    function deleteTab(id) {
        if (notes.length <= 1) {
            alert('Keep at least one tab.');
            return;
        }
        if (!confirm('Delete this note?')) return;

        const wasActive = activeNoteId === id;
        const deletedIndex = notes.findIndex(n => n.id === id);

        if (!wasActive) {
            saveCurrentNote();
        }

        notes = notes.filter(n => n.id !== id);

        if (wasActive) {
            const nextIndex = Math.min(Math.max(deletedIndex, 0), notes.length - 1);
            activeNoteId = notes[nextIndex].id;
            loadActiveNote(true);
        }

        renderTabs();
        saveAllData();
    }

    function renameTab(id, element) {
        const note = notes.find(n => n.id === id);
        if (!note) return;

        isRenaming = true;
        const input = document.createElement('input');
        input.className = 'tab-input';
        input.maxLength = MAX_TITLE_LENGTH;
        input.value = note.title;
        input.addEventListener('click', e => e.stopPropagation());
        input.addEventListener('dblclick', e => e.stopPropagation());

        element.replaceWith(input);
        input.focus();
        input.select();

        let finished = false;
        const finish = shouldSave => {
            if (finished) return;
            finished = true;
            isRenaming = false;

            if (shouldSave) {
                const sanitized = sanitizeTitle(input.value, '');
                if (sanitized !== '') {
                    note.title = sanitized;
                    if (/\.md$/i.test(sanitized)) note.fileExt = '.md';
                    else if (/\.txt$/i.test(sanitized)) note.fileExt = '.txt';
                    saveAllData();
                }
            }

            renderTabs();
        };

        input.addEventListener('blur', () => finish(true));
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') finish(true);
            if (e.key === 'Escape') finish(false);
        });
    }

    function setActiveMode(nextMode) {
        const note = getActiveNote();
        if (!note) return;

        const targetMode = normalizeMode(nextMode);
        const prevMode = normalizeMode(note.mode);
        if (prevMode === targetMode) {
            if (targetMode === 'split') editor.focus();
            else noteArea.focus();
            return;
        }

        const scrollRatio = getScrollRatio(noteArea);

        cancelPendingPreview();
        clearAnchorHighlight();
        saveCurrentNote();

        note.mode = targetMode;
        if (targetMode === 'split') {
            note.fileExt = '.md';
        }

        applyWorkspaceMode(targetMode);

        if (targetMode === 'split') {
            previewContent.replaceChildren();
            renderMarkdownToEditor(note.content);
            editor.focus();
            restoreScrollRatio(noteArea, scrollRatio);
        } else if (targetMode === 'preview') {
            editor.replaceChildren();
            renderMarkdownToPreview(note.content);
            noteArea.focus({ preventScroll: true });
            restoreScrollRatio(noteArea, scrollRatio);
            restoreScrollRatio(previewScroll, scrollRatio);
        } else {
            editor.replaceChildren();
            previewContent.replaceChildren();
            noteArea.focus({ preventScroll: true });
            restoreScrollRatio(noteArea, scrollRatio);
        }

        renderTabs();
        saveAllData();
    }

    function togglePreviewMode() {
        const note = getActiveNote();
        if (!note) return;
        setActiveMode(note.mode === 'preview' ? 'plain' : 'preview');
    }

    function toggleSplitMode() {
        const note = getActiveNote();
        if (!note) return;
        setActiveMode(note.mode === 'split' ? 'plain' : 'split');
    }

    // --- DOM & Selection Helpers (Rich Text Pane) ---

    function getSelectionInEditor() {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return null;
        const range = sel.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer)) return null;
        return { sel, range };
    }

    function findAncestorTag(node, tagNames) {
        let cur = node && node.nodeType === 3 ? node.parentElement : node;
        while (cur && cur !== editor) {
            if (cur.nodeType === 1 && tagNames.has(cur.tagName)) {
                return cur;
            }
            cur = cur.parentElement;
        }
        return null;
    }

    function unwrapElement(el) {
        const parent = el.parentNode;
        if (!parent) return;
        while (el.firstChild) {
            parent.insertBefore(el.firstChild, el);
        }
        parent.removeChild(el);
    }

    function selectNodeContents(node, collapseToEnd = false) {
        const range = document.createRange();
        range.selectNodeContents(node);
        if (collapseToEnd) range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }

    function extractBlockTextWithBreaks(blockEl) {
        let out = '';
        for (let i = 0; i < blockEl.childNodes.length; i += 1) {
            const child = blockEl.childNodes[i];
            if (child.nodeType === 3) {
                out += child.nodeValue || '';
            } else if (child.nodeType === 1) {
                if (child.tagName === 'BR') {
                    out += '\n';
                } else {
                    out += extractBlockTextWithBreaks(child);
                }
            }
        }
        return out.replace(/\n$/, '');
    }

    function isOnlyChildIgnoringWhitespace(parent, targetChild) {
        for (let i = 0; i < parent.childNodes.length; i += 1) {
            const child = parent.childNodes[i];
            if (child === targetChild) continue;
            if (child.nodeType === 3 && (child.nodeValue || '').trim() === '') continue;
            if (child.nodeType === 1 && child.tagName === 'BR') continue;
            return false;
        }
        return true;
    }

    // --- Rich Text Formatting Commands ---

    function toggleHeading(tagName) {
        const info = getSelectionInEditor();
        const currentHeading = info
            ? findAncestorTag(info.range.startContainer, new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']))
            : null;
        if (currentHeading && currentHeading.tagName === tagName.toUpperCase()) {
            document.execCommand('formatBlock', false, 'p');
        } else {
            document.execCommand('formatBlock', false, tagName);
        }
    }

    function toggleInlineCode() {
        const info = getSelectionInEditor();
        if (!info) return;
        const { sel, range } = info;

        if (findAncestorTag(range.startContainer, new Set(['PRE']))) {
            return;
        }

        const existingCode = findAncestorTag(range.startContainer, new Set(['CODE']));
        if (existingCode) {
            const text = existingCode.textContent || '';
            const textNode = document.createTextNode(text);
            existingCode.parentNode.replaceChild(textNode, existingCode);
            const nextRange = document.createRange();
            nextRange.selectNodeContents(textNode);
            nextRange.collapse(false);
            sel.removeAllRanges();
            sel.addRange(nextRange);
            return;
        }

        if (range.collapsed) {
            const codeEl = document.createElement('code');
            codeEl.textContent = 'code';
            range.insertNode(codeEl);
            selectNodeContents(codeEl, false);
        } else {
            const selectedText = range.toString();
            const codeEl = document.createElement('code');
            codeEl.textContent = selectedText;
            range.deleteContents();
            range.insertNode(codeEl);

            const next = codeEl.nextSibling;
            const hasFollowingSpace =
                next && next.nodeType === 3 && /^[\s\u00A0]/.test(next.nodeValue || '');

            const nextRange = document.createRange();
            if (!hasFollowingSpace) {
                const afterSpace = document.createTextNode('\u00A0');
                codeEl.parentNode.insertBefore(afterSpace, codeEl.nextSibling);
                nextRange.setStartAfter(afterSpace);
            } else {
                nextRange.setStartAfter(codeEl);
            }
            nextRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(nextRange);
        }
    }

    function toggleCodeBlock() {
        const info = getSelectionInEditor();
        if (!info) return;
        const { sel, range } = info;

        const existingPre = findAncestorTag(range.startContainer, new Set(['PRE']));
        if (existingPre) {
            const p = document.createElement('p');
            const lines = (existingPre.textContent || '').split('\n');
            lines.forEach((line, idx) => {
                if (idx > 0) p.appendChild(document.createElement('br'));
                p.appendChild(document.createTextNode(line));
            });
            existingPre.parentNode.replaceChild(p, existingPre);
            selectNodeContents(p, true);
            return;
        }

        const rawSelection = !range.collapsed ? (sel.toString() || range.toString()) : '';
        const selectedText = rawSelection.replace(/\r\n?/g, '\n');
        const pre = document.createElement('pre');
        const code = document.createElement('code');

        if (selectedText) {
            code.textContent = selectedText;
            range.deleteContents();
            pre.appendChild(code);
            range.insertNode(pre);
            const parent = pre.parentNode;
            if (
                parent &&
                parent !== editor &&
                (parent.tagName === 'P' || parent.tagName === 'DIV') &&
                isOnlyChildIgnoringWhitespace(parent, pre)
            ) {
                parent.parentNode.replaceChild(pre, parent);
            }
            selectNodeContents(code, true);
            return;
        }

        const currentBlock = findAncestorTag(
            range.startContainer,
            new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE'])
        );

        if (currentBlock && currentBlock !== editor) {
            const blockText = extractBlockTextWithBreaks(currentBlock);
            code.textContent = blockText || 'code here';
            pre.appendChild(code);
            currentBlock.parentNode.replaceChild(pre, currentBlock);
            selectNodeContents(code, blockText.trim().length > 0);
        } else {
            code.textContent = 'code here';
            pre.appendChild(code);
            range.insertNode(pre);
            selectNodeContents(code, false);
        }
    }

    function toggleBlockquote() {
        const info = getSelectionInEditor();
        if (!info) return;
        const existingQuote = findAncestorTag(info.range.startContainer, new Set(['BLOCKQUOTE']));
        if (existingQuote) {
            const hasBlockChildren = Array.from(existingQuote.childNodes).some(
                c => c.nodeType === 1 && new Set(['P', 'DIV', 'UL', 'OL', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']).has(c.tagName)
            );
            if (hasBlockChildren) {
                const lastChild = existingQuote.lastChild;
                unwrapElement(existingQuote);
                if (lastChild && editor.contains(lastChild)) {
                    selectNodeContents(lastChild, true);
                }
            } else {
                const p = document.createElement('p');
                while (existingQuote.firstChild) {
                    p.appendChild(existingQuote.firstChild);
                }
                existingQuote.parentNode.replaceChild(p, existingQuote);
                selectNodeContents(p, true);
            }
        } else {
            document.execCommand('formatBlock', false, 'blockquote');
        }
    }

    // --- Inline Link Bar ---

    function openLinkBar() {
        const info = getSelectionInEditor();
        if (info && findAncestorTag(info.range.startContainer, new Set(['PRE']))) {
            return;
        }

        if (info) {
            savedSelectionRange = info.range.cloneRange();
            activeLinkElement = findAncestorTag(info.range.startContainer, new Set(['A']));
        } else {
            savedSelectionRange = null;
            activeLinkElement = null;
        }

        if (activeLinkElement) {
            linkUrlInput.value = activeLinkElement.getAttribute('href') || '';
            linkRemoveBtn.hidden = false;
        } else {
            linkUrlInput.value = '';
            linkRemoveBtn.hidden = true;
        }

        linkBar.hidden = false;
        linkUrlInput.focus();
        linkUrlInput.select();
    }

    function closeLinkBar(restoreFocus = true) {
        if (linkBar.hidden && !savedSelectionRange && !activeLinkElement) return;
        linkBar.hidden = true;
        activeLinkElement = null;
        if (restoreFocus && workspace.classList.contains('split-mode')) {
            editor.focus();
            if (savedSelectionRange) {
                try {
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(savedSelectionRange);
                } catch (_) {
                    // Ignore stale range if DOM changed
                }
            }
        }
        savedSelectionRange = null;
    }

    function applyLink() {
        const safeUrl = normalizeHref(linkUrlInput.value);
        if (!safeUrl) {
            linkUrlInput.focus();
            return;
        }

        if (activeLinkElement && editor.contains(activeLinkElement)) {
            activeLinkElement.setAttribute('href', safeUrl);
            activeLinkElement.setAttribute('rel', 'noopener noreferrer');
            closeLinkBar(true);
            onRichEditorChanged();
            return;
        }

        editor.focus();
        const sel = window.getSelection();
        if (savedSelectionRange) {
            try {
                sel.removeAllRanges();
                sel.addRange(savedSelectionRange);
            } catch (_) {
                // Ignore stale range
            }
        }

        const info = getSelectionInEditor();
        if (!info) {
            closeLinkBar(false);
            return;
        }

        const { range } = info;
        const anchor = document.createElement('a');
        anchor.setAttribute('href', safeUrl);
        anchor.setAttribute('rel', 'noopener noreferrer');

        if (range.collapsed) {
            anchor.textContent = safeUrl;
            range.insertNode(anchor);
        } else {
            anchor.textContent = range.toString();
            range.deleteContents();
            range.insertNode(anchor);
        }

        const nextRange = document.createRange();
        nextRange.setStartAfter(anchor);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);

        savedSelectionRange = null;
        closeLinkBar(false);
        onRichEditorChanged();
    }

    function removeLink() {
        if (activeLinkElement && editor.contains(activeLinkElement)) {
            unwrapElement(activeLinkElement);
            closeLinkBar(true);
            onRichEditorChanged();
        } else {
            closeLinkBar(true);
        }
    }

    function executeCommand(command) {
        const currentInfo = getSelectionInEditor();
        const inPre = Boolean(
            currentInfo && findAncestorTag(currentInfo.range.startContainer, new Set(['PRE']))
        );
        if (inPre && command !== 'codeBlock') {
            return;
        }

        if (command === 'link') {
            openLinkBar();
            return;
        }

        editor.focus();

        switch (command) {
            case 'bold':
                document.execCommand('bold', false, null);
                break;
            case 'italic':
                document.execCommand('italic', false, null);
                break;
            case 'inlineCode':
                toggleInlineCode();
                break;
            case 'codeBlock':
                toggleCodeBlock();
                break;
            case 'h1':
            case 'h2':
            case 'h3':
                toggleHeading(command);
                break;
            case 'ul':
                document.execCommand('insertUnorderedList', false, null);
                break;
            case 'ol':
                document.execCommand('insertOrderedList', false, null);
                break;
            case 'quote':
                toggleBlockquote();
                break;
            default:
                return;
        }

        onRichEditorChanged();
    }

    function updateToolbarState() {
        const info = getSelectionInEditor();
        let node = info ? info.range.startContainer : null;
        if (node === editor && info) {
            node = editor.childNodes[info.range.startOffset] || editor.lastChild || node;
        }

        const inPre = Boolean(node && findAncestorTag(node, new Set(['PRE'])));
        const inCode = Boolean(node && !inPre && findAncestorTag(node, new Set(['CODE'])));
        const inH1 = Boolean(node && findAncestorTag(node, new Set(['H1'])));
        const inH2 = Boolean(node && findAncestorTag(node, new Set(['H2'])));
        const inH3 = Boolean(node && findAncestorTag(node, new Set(['H3'])));
        const inHeading = Boolean(
            node && findAncestorTag(node, new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']))
        );
        const inUl = Boolean(node && findAncestorTag(node, new Set(['UL'])));
        const inOl = Boolean(node && findAncestorTag(node, new Set(['OL'])));
        const inQuote = Boolean(node && findAncestorTag(node, new Set(['BLOCKQUOTE'])));
        const inLink = Boolean(node && findAncestorTag(node, new Set(['A'])));

        let isBold = false;
        let isItalic = false;
        if (info && !inPre) {
            if (inHeading) {
                isBold = Boolean(findAncestorTag(node, new Set(['STRONG', 'B'])));
            } else {
                try {
                    isBold = document.queryCommandState('bold');
                } catch (_) {
                    isBold = Boolean(findAncestorTag(node, new Set(['STRONG', 'B'])));
                }
            }
            try {
                isItalic = document.queryCommandState('italic');
            } catch (_) {
                isItalic = Boolean(findAncestorTag(node, new Set(['EM', 'I'])));
            }
        }

        const states = {
            bold: isBold,
            italic: isItalic,
            inlineCode: inCode,
            codeBlock: inPre,
            h1: inH1,
            h2: inH2,
            h3: inH3,
            ul: inUl,
            ol: inOl,
            quote: inQuote,
            link: inLink
        };

        for (const btn of formatButtons) {
            const cmd = btn.dataset.command;
            btn.classList.toggle('active', Boolean(states[cmd]));
        }
    }

    // --- Split Divider Resizing ---

    function initDividerResize() {
        let dragging = false;

        divider.addEventListener('mousedown', e => {
            e.preventDefault();
            dragging = true;
            divider.classList.add('dragging');
            document.body.classList.add('is-resizing');
        });

        window.addEventListener('mousemove', e => {
            if (!dragging) return;
            const rect = workspace.getBoundingClientRect();
            if (rect.width <= 0) return;
            const percent = ((e.clientX - rect.left) / rect.width) * 100;
            applySplitRatio(percent);
        });

        window.addEventListener('mouseup', () => {
            if (!dragging) return;
            dragging = false;
            divider.classList.remove('dragging');
            document.body.classList.remove('is-resizing');
            const rounded = Math.round(splitRatio * 10) / 10;
            storageSet({ splitRatio: rounded });
        });

        divider.addEventListener('dblclick', () => {
            applySplitRatio(50);
            storageSet({ splitRatio: 50 });
        });
    }

    // --- Copy & File I/O ---

    async function copyTextToClipboard(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (_) {
            const temp = document.createElement('textarea');
            temp.className = 'copy-fallback';
            temp.value = text;
            temp.setAttribute('readonly', '');
            document.body.appendChild(temp);
            temp.select();
            let copied = false;
            try {
                copied = document.execCommand('copy');
            } catch (__) {
                copied = false;
            }
            document.body.removeChild(temp);
            return copied;
        }
    }

    async function copyCodeBlock(button) {
        const block = button.closest('.md-code-block');
        if (!block) return;
        const codeEl = block.querySelector('pre code') || block.querySelector('pre');
        const text = codeEl ? codeEl.textContent || '' : '';
        if (!text) return;

        await copyTextToClipboard(text);
        const existingTimer = codeCopyTimers.get(button);
        if (existingTimer) {
            clearTimeout(existingTimer);
        }
        button.textContent = 'Copied!';
        const timer = setTimeout(() => {
            button.textContent = 'Copy';
            codeCopyTimers.delete(button);
        }, 1400);
        codeCopyTimers.set(button, timer);
    }

    function handlePreviewClick(e) {
        const copyButton = e.target && e.target.closest ? e.target.closest('.md-code-copy-btn') : null;
        if (copyButton && previewContent.contains(copyButton)) {
            e.preventDefault();
            copyCodeBlock(copyButton);
            return;
        }

        const anchor = e.target && e.target.closest ? e.target.closest('a') : null;
        if (!anchor || !previewContent.contains(anchor)) return;

        const href = (anchor.getAttribute('href') || '').trim();
        if (!href || !isSafeUrl(href)) {
            e.preventDefault();
            return;
        }

        if (href.startsWith('#')) {
            e.preventDefault();
            const heading = findPreviewAnchorHeading(href.slice(1));
            if (heading) {
                clearAnchorHighlight();
                heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
                heading.classList.add('md-anchor-highlight');
                anchorHighlightEl = heading;
                anchorHighlightTimer = setTimeout(clearAnchorHighlight, 1200);
            }
        }
    }

    async function copyMarkdown() {
        const text = noteArea.value;
        if (!text) {
            setStatus('Nothing to copy', 1500);
            return;
        }
        try {
            await navigator.clipboard.writeText(text);
        } catch (_) {
            const prevStart = noteArea.selectionStart;
            const prevEnd = noteArea.selectionEnd;
            noteArea.select();
            document.execCommand('copy');
            noteArea.setSelectionRange(prevStart, prevEnd);
        }
        if (copyTimer !== null) {
            clearTimeout(copyTimer);
        }
        copyBtn.textContent = 'Copied!';
        copyTimer = setTimeout(() => {
            copyBtn.textContent = COPY_BTN_LABEL;
            copyTimer = null;
        }, 1400);
    }

    async function saveAsFile() {
        const activeNote = getActiveNote();
        const defaultExt = getNoteExtension(activeNote);
        const fileName = getSuggestedSaveFileName(activeNote, defaultExt);
        const fileTypes = defaultExt === '.md'
            ? [
                { description: 'Markdown', accept: { 'text/markdown': ['.md'] } },
                { description: 'Text', accept: { 'text/plain': ['.txt'] } }
            ]
            : [
                { description: 'Text', accept: { 'text/plain': ['.txt'] } },
                { description: 'Markdown', accept: { 'text/markdown': ['.md'] } }
            ];

        if ('showSaveFilePicker' in window) {
            try {
                const handle = await window.showSaveFilePicker({
                    suggestedName: fileName,
                    types: fileTypes
                });
                const writable = await handle.createWritable();
                await writable.write(noteArea.value);
                await writable.close();

                if (activeNote && handle && typeof handle.name === 'string') {
                    const savedExt = /\.md$/i.test(handle.name) ? '.md' : '.txt';
                    if (activeNote.fileExt !== savedExt) {
                        activeNote.fileExt = savedExt;
                        saveAllData();
                    }
                }
                setStatus('Saved file', 1800);
            } catch (err) {
                if (err && err.name !== 'AbortError') {
                    setStatus('Export failed', 2500);
                    console.error('Failed to save file:', err);
                }
            }
        } else {
            const mimeType = defaultExt === '.md'
                ? 'text/markdown;charset=utf-8'
                : 'text/plain;charset=utf-8';
            const blob = new Blob([noteArea.value], { type: mimeType });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setStatus(`Saved ${defaultExt} file`, 1800);
        }
    }

    function readFileAsText(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = ev => {
                if (typeof ev.target.result !== 'string') {
                    reject(new Error('Failed to read file as text'));
                    return;
                }
                resolve(ev.target.result);
            };
            reader.onerror = () => reject(reader.error || new Error('File read error'));
            reader.readAsText(file);
        });
    }

    async function openFileFromDisk(file, { silentAlert = false } = {}) {
        if (!file || typeof file.name !== 'string' || !SUPPORTED_FILE_EXT_RE.test(file.name)) {
            setStatus('Only .txt and .md files are supported', 2500);
            return false;
        }

        if (typeof file.size === 'number' && file.size > MAX_FILE_SIZE_BYTES) {
            setStatus('File too large (max 2 MB)', 2500);
            if (!silentAlert) {
                alert('File is too large. Maximum supported size is 2 MB.');
            }
            return false;
        }

        try {
            const text = await readFileAsText(file);
            const fileExt = /\.md$/i.test(file.name) ? '.md' : '.txt';
            const title = sanitizeTitle(file.name.replace(SUPPORTED_FILE_EXT_RE, ''), 'Untitled');
            createAndOpenNote(title, text, fileExt, 'plain');
            return true;
        } catch (err) {
            setStatus('Failed to open file', 2500);
            console.error('Failed to read file:', err);
            return false;
        }
    }

    async function handleOpenFile(e) {
        const file = e.target.files && e.target.files[0];
        fileInput.value = '';
        if (!file) return;
        await openFileFromDisk(file);
    }

    function hasDraggedFiles(e) {
        const types = e.dataTransfer && e.dataTransfer.types;
        return Boolean(types && Array.from(types).includes('Files'));
    }

    function showDropOverlay() {
        if (dropOverlay) {
            dropOverlay.hidden = false;
        }
    }

    function hideDropOverlay() {
        dragDepth = 0;
        if (dropOverlay) {
            dropOverlay.hidden = true;
        }
    }

    function initDragAndDrop() {
        window.addEventListener('dragenter', e => {
            if (!hasDraggedFiles(e)) return;
            e.preventDefault();
            dragDepth += 1;
            showDropOverlay();
        });

        window.addEventListener('dragover', e => {
            if (!hasDraggedFiles(e)) return;
            e.preventDefault();
            if (e.dataTransfer) {
                e.dataTransfer.dropEffect = 'copy';
            }
            showDropOverlay();
        });

        window.addEventListener('dragleave', () => {
            if (dragDepth > 0) {
                dragDepth -= 1;
                if (dragDepth === 0) {
                    hideDropOverlay();
                }
            }
        });

        window.addEventListener('blur', hideDropOverlay);

        window.addEventListener('drop', async e => {
            if (!hasDraggedFiles(e)) return;
            e.preventDefault();
            hideDropOverlay();

            const files = e.dataTransfer && e.dataTransfer.files
                ? Array.from(e.dataTransfer.files)
                : [];
            if (files.length === 0) return;

            const supported = files.filter(
                f => f && typeof f.name === 'string' && SUPPORTED_FILE_EXT_RE.test(f.name)
            );
            if (supported.length === 0) {
                setStatus('Only .txt and .md files are supported', 2500);
                return;
            }

            const batch = supported.slice(0, MAX_DROPPED_FILES);
            let openedCount = 0;
            for (const file of batch) {
                const ok = await openFileFromDisk(file, { silentAlert: batch.length > 1 });
                if (ok) openedCount += 1;
            }

            if (openedCount > 0 && (supported.length < files.length || supported.length > MAX_DROPPED_FILES)) {
                setStatus(`Opened ${openedCount} file${openedCount === 1 ? '' : 's'}`, 2200);
            }
        });
    }

    // --- Event Listeners ---

    addBtn.addEventListener('click', () => {
        createAndOpenNote(getNextNoteTitle(), '', '.txt', 'plain');
    });

    themeBtn.addEventListener('click', () => {
        const isDark = document.body.classList.contains('dark-mode');
        const newTheme = isDark ? 'light' : 'dark';
        applyTheme(newTheme);
        storageSet({ theme: newTheme });
    });

    fontSizeSelect.addEventListener('change', () => {
        const size = applyFontSize(fontSizeSelect.value);
        storageSet({ fontSize: size });
    });

    for (const btn of modeButtons) {
        btn.addEventListener('click', () => {
            setActiveMode(btn.dataset.mode);
        });
    }
    copyBtn.addEventListener('click', copyMarkdown);
    downloadBtn.addEventListener('click', saveAsFile);
    openBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', handleOpenFile);
    previewContent.addEventListener('click', handlePreviewClick);

    // Textarea input (Plain Mode + editable Markdown pane in Preview & Split modes)
    noteArea.addEventListener('input', () => {
        saveCurrentNote();
        scheduleSave();
        const note = getActiveNote();
        if (note && (note.mode === 'split' || note.mode === 'preview')) {
            schedulePreviewRender();
        }
    });

    // Formatting toolbar buttons (preserve rich editor selection on click)
    for (const btn of formatButtons) {
        btn.addEventListener('mousedown', e => {
            e.preventDefault();
        });
        btn.addEventListener('click', () => {
            executeCommand(btn.dataset.command);
        });
    }

    editor.addEventListener('input', onRichEditorChanged);
    editor.addEventListener('keyup', updateToolbarState);
    editor.addEventListener('mouseup', updateToolbarState);

    // Ctrl/Cmd+Click on a link inside the rich editor opens external safe URLs in a new tab
    editor.addEventListener('click', e => {
        if (!(e.ctrlKey || e.metaKey)) return;
        const anchor = findAncestorTag(e.target, new Set(['A']));
        if (!anchor) return;
        const href = (anchor.getAttribute('href') || '').trim();
        if (!href || !isSafeUrl(href)) return;
        e.preventDefault();
        if (href.startsWith('#')) return;
        window.open(href, '_blank', 'noopener,noreferrer');
    });

    document.addEventListener('selectionchange', () => {
        if (document.activeElement === editor) {
            updateToolbarState();
        }
    });

    // Global shortcuts: Ctrl+Shift+E (Preview), Ctrl+Shift+M (MD Helper)
    document.addEventListener('keydown', e => {
        if (isRenaming) return;
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
            const key = e.key.toLowerCase();
            if (key === 'm') {
                e.preventDefault();
                toggleSplitMode();
            } else if (key === 'e') {
                e.preventDefault();
                togglePreviewMode();
            }
        }
    });

    // Rich editor shortcuts & code block Enter/Tab ergonomics
    editor.addEventListener('keydown', e => {
        const mod = e.ctrlKey || e.metaKey;
        const info = getSelectionInEditor();
        const pre = info ? findAncestorTag(info.range.startContainer, new Set(['PRE'])) : null;

        if (mod && !e.shiftKey && !e.altKey) {
            const key = e.key.toLowerCase();
            if (pre && (key === 'b' || key === 'i' || key === 'e' || key === 'k')) {
                e.preventDefault();
                return;
            }
            if (key === 'e') {
                e.preventDefault();
                executeCommand('inlineCode');
                return;
            }
            if (key === 'k') {
                e.preventDefault();
                executeCommand('link');
                return;
            }
        }

        if (!info || !pre) return;

        if (e.key === 'Tab') {
            e.preventDefault();
            document.execCommand('insertText', false, '  ');
            onRichEditorChanged();
            return;
        }
        if (e.key === 'Enter' && e.shiftKey) {
            e.preventDefault();
            const p = document.createElement('p');
            p.appendChild(document.createElement('br'));
            pre.parentNode.insertBefore(p, pre.nextSibling);
            const nextRange = document.createRange();
            nextRange.setStart(p, 0);
            nextRange.collapse(true);
            info.sel.removeAllRanges();
            info.sel.addRange(nextRange);
            onRichEditorChanged();
            return;
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            document.execCommand('insertText', false, '\n');
            onRichEditorChanged();
        }
    });

    // Sanitize pasted HTML into the rich editor
    editor.addEventListener('paste', e => {
        e.preventDefault();
        const clipboard = e.clipboardData;
        if (!clipboard) return;

        const html = clipboard.getData('text/html');
        const plain = clipboard.getData('text/plain');

        const info = getSelectionInEditor();
        const inPre = Boolean(info && findAncestorTag(info.range.startContainer, new Set(['PRE'])));

        if (inPre || !html) {
            if (plain) {
                document.execCommand('insertText', false, plain);
                onRichEditorChanged();
            }
            return;
        }

        const parser = new DOMParser();
        const parsed = parser.parseFromString(html, 'text/html');
        const cleanFragment = sanitizeDomTree(parsed.body, document);

        if (!cleanFragment.hasChildNodes()) {
            if (plain) {
                document.execCommand('insertText', false, plain);
                onRichEditorChanged();
            }
            return;
        }

        if (info) {
            const lastInserted = cleanFragment.lastChild;
            info.range.deleteContents();
            info.range.insertNode(cleanFragment);
            const nextRange = document.createRange();
            if (lastInserted && editor.contains(lastInserted)) {
                nextRange.setStartAfter(lastInserted);
                nextRange.collapse(true);
                info.sel.removeAllRanges();
                info.sel.addRange(nextRange);
            }
        }
        onRichEditorChanged();
    });

    // Link bar events
    linkApplyBtn.addEventListener('click', applyLink);
    linkRemoveBtn.addEventListener('click', removeLink);
    linkCancelBtn.addEventListener('click', () => closeLinkBar(true));
    linkUrlInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            applyLink();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            closeLinkBar(true);
        }
    });

    // Flush unsaved edits before tab hide or unload
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushPendingSave();
        }
    });
    window.addEventListener('pagehide', flushPendingSave);

    // Cross-tab sync via chrome.storage.onChanged
    if (hasChromeStorage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== 'local') return;

            if (changes.theme && (changes.theme.newValue === 'dark' || changes.theme.newValue === 'light')) {
                applyTheme(changes.theme.newValue);
            }

            if (changes.fontSize && changes.fontSize.newValue) {
                applyFontSize(changes.fontSize.newValue);
            }

            if (changes.splitRatio && typeof changes.splitRatio.newValue === 'number') {
                applySplitRatio(changes.splitRatio.newValue);
            }

            if (changes.allNotes) {
                const incomingToken = changes._writeToken ? changes._writeToken.newValue : null;
                if (incomingToken && ownWriteTokens.has(incomingToken)) {
                    ownWriteTokens.delete(incomingToken);
                    return;
                }

                const newNotes = sanitizeNotesList(changes.allNotes.newValue);
                if (newNotes.length === 0) return;

                const hasPendingLocalEdit = saveTimer !== null;
                const localContent = noteArea.value;
                const prevActiveId = activeNoteId;

                notes = newNotes;

                const activeNote = notes.find(n => n.id === prevActiveId);
                if (activeNote) {
                    if (hasPendingLocalEdit) {
                        activeNote.content = localContent;
                    } else {
                        const contentChanged = noteArea.value !== activeNote.content;
                        const prevMode = getCurrentWorkspaceMode();
                        const nextMode = normalizeMode(activeNote.mode);
                        if (contentChanged) {
                            noteArea.value = activeNote.content;
                        }
                        if (prevMode !== nextMode) {
                            applyWorkspaceMode(nextMode);
                            if (nextMode === 'split') {
                                previewContent.replaceChildren();
                                renderMarkdownToEditor(activeNote.content);
                            } else if (nextMode === 'preview') {
                                editor.replaceChildren();
                                renderMarkdownToPreview(activeNote.content);
                            } else {
                                editor.replaceChildren();
                                previewContent.replaceChildren();
                            }
                        } else if (contentChanged) {
                            if (nextMode === 'split') {
                                renderMarkdownToEditor(activeNote.content);
                            } else if (nextMode === 'preview') {
                                renderMarkdownToPreview(activeNote.content, { preserveScroll: true });
                            }
                        }
                    }
                } else {
                    activeNoteId = notes[0].id;
                    loadActiveNote(false);
                }

                if (!isRenaming) {
                    renderTabs();
                }
            }
        });
    }

    // --- Initialize ---

    try {
        document.execCommand('defaultParagraphSeparator', false, 'p');
    } catch (_) {
        // Ignore if unsupported
    }

    initDividerResize();
    initDragAndDrop();

    storageGet(['allNotes', 'lastActiveId', 'theme', 'fontSize', 'splitRatio'], (data, hadError) => {
        if (hadError) {
            ensureValidState(null, null);
        } else {
            ensureValidState(data.allNotes, data.lastActiveId);
        }

        const savedTheme =
            data && (data.theme === 'dark' || data.theme === 'light') ? data.theme : null;
        const currentTheme =
            savedTheme ||
            (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
                ? 'dark'
                : 'light');
        applyTheme(currentTheme);

        applyFontSize(data && data.fontSize);

        if (data && typeof data.splitRatio === 'number') {
            applySplitRatio(data.splitRatio);
        }

        renderTabs();
        loadActiveNote(true);
    });
})();
