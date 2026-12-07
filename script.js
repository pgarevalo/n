const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_TITLE_LENGTH = 120;
const ALLOWED_FONT_SIZES = new Set(['12px', '14px', '16px', '18px', '20px', '24px']);
const CONTROL_AND_BIDI_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*]/g;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

let notes = [];
let activeNoteId = null;
let saveTimer = null;
let statusTimer = null;
let isRenaming = false;
const ownWriteTokens = new Set();

const noteArea = document.getElementById('note-area');
const tabBar = document.getElementById('tab-bar');
const addBtn = document.getElementById('add-tab-btn');
const downloadBtn = document.getElementById('download-btn');
const openBtn = document.getElementById('open-btn');
const fileInput = document.getElementById('file-input');
const statusText = document.getElementById('status');
const themeBtn = document.getElementById('theme-btn');
const fontSizeSelect = document.getElementById('font-size');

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
    return note && note.fileExt === '.md' ? '.md' : '.txt';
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

        valid.push({
            id,
            title: sanitizeTitle(item.title, `Note ${valid.length + 1}`),
            content: typeof item.content === 'string' ? item.content : '',
            fileExt: item.fileExt === '.md' ? '.md' : '.txt'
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

function ensureValidState(rawNotes, rawActiveId) {
    const sanitized = sanitizeNotesList(rawNotes);
    if (sanitized.length > 0) {
        notes = sanitized;
    } else {
        notes = [{ id: generateId(), title: 'Note 1', content: '' }];
    }

    if (notes.some(n => n.id === rawActiveId)) {
        activeNoteId = rawActiveId;
    } else {
        activeNoteId = notes[0].id;
    }
}

function applyFontSize(size) {
    const validSize = ALLOWED_FONT_SIZES.has(size) ? size : '12px';
    noteArea.style.fontSize = validSize;
    fontSizeSelect.value = validSize;
    return validSize;
}

// 1. INITIALIZE
chrome.storage.local.get(['allNotes', 'lastActiveId', 'theme', 'fontSize'], (data) => {
    if (chrome.runtime.lastError) {
        console.error('Failed to load notes:', chrome.runtime.lastError.message);
        ensureValidState(null, null);
    } else {
        ensureValidState(data.allNotes, data.lastActiveId);
    }

    // Theme setup
    const savedTheme = data && (data.theme === 'dark' || data.theme === 'light') ? data.theme : null;
    const currentTheme = savedTheme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    applyTheme(currentTheme);

    // Font size setup
    applyFontSize(data && data.fontSize);

    renderTabs();
    loadActiveNote();
});

// Sync changes made in other open notepad tabs
if (chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;

        if (changes.theme && (changes.theme.newValue === 'dark' || changes.theme.newValue === 'light')) {
            applyTheme(changes.theme.newValue);
        }

        if (changes.fontSize && changes.fontSize.newValue) {
            applyFontSize(changes.fontSize.newValue);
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
                } else if (noteArea.value !== activeNote.content) {
                    noteArea.value = activeNote.content;
                }
            } else {
                activeNoteId = notes[0].id;
                loadActiveNote();
            }

            if (!isRenaming) {
                renderTabs();
            }
        }
    });
}

// --- UI HELPERS ---
function applyTheme(theme) {
    if (theme === 'dark') {
        document.body.classList.add('dark-mode');
        themeBtn.textContent = 'Light Mode';
    } else {
        document.body.classList.remove('dark-mode');
        themeBtn.textContent = 'Dark Mode';
    }
}

themeBtn.onclick = () => {
    const isDark = document.body.classList.contains('dark-mode');
    const newTheme = isDark ? 'light' : 'dark';
    applyTheme(newTheme);
    chrome.storage.local.set({ theme: newTheme });
};

fontSizeSelect.onchange = () => {
    const size = applyFontSize(fontSizeSelect.value);
    chrome.storage.local.set({ fontSize: size });
};

// 2. RENDER TABS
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

        titleSpan.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            renameTab(note.id, titleSpan);
        });

        const closeBtn = document.createElement('span');
        closeBtn.className = 'close-tab';
        closeBtn.textContent = '×';
        closeBtn.setAttribute('aria-label', `Delete ${note.title}`);
        closeBtn.title = 'Delete note';
        closeBtn.onclick = (e) => {
            e.stopPropagation();
            deleteTab(note.id);
        };

        tab.onclick = () => switchTab(note.id);

        tab.appendChild(titleSpan);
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

// 3. TAB ACTIONS
function switchTab(id) {
    if (activeNoteId === id) return;
    saveCurrentNote();
    activeNoteId = id;
    loadActiveNote();
    updateActiveTabClasses();
    saveAllData();
}

function loadActiveNote() {
    const note = notes.find(n => n.id === activeNoteId);
    noteArea.value = note ? note.content : '';
}

function saveCurrentNote() {
    const note = notes.find(n => n.id === activeNoteId);
    if (note) note.content = noteArea.value;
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

    chrome.storage.local.set(
        { allNotes: notes, lastActiveId: activeNoteId, _writeToken: writeToken },
        () => {
            if (chrome.runtime.lastError) {
                statusText.textContent = 'Save failed';
                console.error('Failed to save notes:', chrome.runtime.lastError.message);
                return;
            }
            if (saveTimer === null) {
                clearTimeout(statusTimer);
                statusTimer = setTimeout(() => {
                    statusText.textContent = 'Auto-saved';
                    statusTimer = null;
                }, 200);
            }
        }
    );
}

function createAndOpenNote(title, content, fileExt = '.txt') {
    saveCurrentNote();
    const newNote = {
        id: generateId(),
        title: sanitizeTitle(title, getNextNoteTitle()),
        content: typeof content === 'string' ? content : '',
        fileExt: fileExt === '.md' ? '.md' : '.txt'
    };
    notes.push(newNote);
    activeNoteId = newNote.id;
    renderTabs();
    loadActiveNote();
    saveAllData();
    tabBar.scrollLeft = tabBar.scrollWidth;
}

addBtn.onclick = () => {
    createAndOpenNote(getNextNoteTitle(), '');
};

function deleteTab(id) {
    if (notes.length <= 1) return alert('Keep at least one tab.');
    if (confirm('Delete this note?')) {
        const wasActive = activeNoteId === id;
        const deletedIndex = notes.findIndex(n => n.id === id);

        if (!wasActive) {
            saveCurrentNote();
        }

        notes = notes.filter(n => n.id !== id);

        if (wasActive) {
            const nextIndex = Math.min(Math.max(deletedIndex, 0), notes.length - 1);
            activeNoteId = notes[nextIndex].id;
            loadActiveNote();
        }

        renderTabs();
        saveAllData();
    }
}

// Rename tab inline without breaking dblclick on inactive tabs
function renameTab(id, element) {
    const note = notes.find(n => n.id === id);
    if (!note) return;

    isRenaming = true;
    const input = document.createElement('input');
    input.className = 'tab-input';
    input.maxLength = MAX_TITLE_LENGTH;
    input.value = note.title;
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());

    element.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (shouldSave) => {
        if (finished) return;
        finished = true;
        isRenaming = false;

        if (shouldSave) {
            const sanitized = sanitizeTitle(input.value, '');
            if (sanitized !== '') {
                note.title = sanitized;
                saveAllData();
            }
        }

        renderTabs();
    };

    input.onblur = () => finish(true);
    input.onkeydown = (e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
    };
}

// 4. AUTO-SAVE (Debounced + flush on hide/unload)
noteArea.addEventListener('input', () => {
    statusText.textContent = 'Saving...';
    saveCurrentNote();
    clearTimeout(saveTimer);
    clearTimeout(statusTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveAllData();
    }, 300);
});

function flushPendingSave() {
    if (saveTimer !== null) {
        saveCurrentNote();
        saveAllData();
    }
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        flushPendingSave();
    }
});

window.addEventListener('pagehide', flushPendingSave);

// 5. FILE IO
downloadBtn.addEventListener('click', async () => {
    const activeNote = notes.find(n => n.id === activeNoteId);
    const defaultExt = getNoteExtension(activeNote);
    const fileName = sanitizeFileName(activeNote ? activeNote.title : 'Note', defaultExt);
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
        } catch (err) {
            if (err && err.name !== 'AbortError') {
                statusText.textContent = 'Export failed';
                console.error('Failed to save file:', err);
            }
        }
    } else {
        const mimeType = defaultExt === '.md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
        const blob = new Blob([noteArea.value], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(url);
    }
});

openBtn.onclick = () => fileInput.click();
fileInput.onchange = (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    if (typeof file.size === 'number' && file.size > MAX_FILE_SIZE_BYTES) {
        fileInput.value = '';
        statusText.textContent = 'File too large (max 2 MB)';
        alert('File is too large. Maximum supported size is 2 MB.');
        return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
        if (typeof ev.target.result !== 'string') {
            statusText.textContent = 'Failed to open file';
            return;
        }
        const fileExt = /\.md$/i.test(file.name) ? '.md' : '.txt';
        const title = sanitizeTitle(file.name.replace(/\.(txt|md)$/i, ''), 'Untitled');
        createAndOpenNote(title, ev.target.result, fileExt);
    };
    reader.onerror = () => {
        statusText.textContent = 'Failed to open file';
        console.error('Failed to read file:', reader.error);
    };
    reader.readAsText(file);
    fileInput.value = '';
};
