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

function getNextNoteTitle() {
    let num = notes.length + 1;
    while (notes.some(n => n.title === `Note ${num}`)) {
        num += 1;
    }
    return `Note ${num}`;
}

function ensureValidState(rawNotes, rawActiveId) {
    if (Array.isArray(rawNotes) && rawNotes.length > 0) {
        notes = rawNotes;
    } else {
        notes = [{ id: generateId(), title: 'Note 1', content: '' }];
    }

    if (notes.some(n => n.id === rawActiveId)) {
        activeNoteId = rawActiveId;
    } else {
        activeNoteId = notes[0].id;
    }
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
    const currentTheme = data && data.theme
        ? data.theme
        : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    applyTheme(currentTheme);

    // Font size setup
    const savedFontSize = (data && data.fontSize) || '12px';
    noteArea.style.fontSize = savedFontSize;
    fontSizeSelect.value = savedFontSize;

    renderTabs();
    loadActiveNote();
});

// Sync changes made in other open notepad tabs
if (chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;

        if (changes.theme && changes.theme.newValue) {
            applyTheme(changes.theme.newValue);
        }

        if (changes.fontSize && changes.fontSize.newValue) {
            noteArea.style.fontSize = changes.fontSize.newValue;
            fontSizeSelect.value = changes.fontSize.newValue;
        }

        if (changes.allNotes) {
            const incomingToken = changes._writeToken ? changes._writeToken.newValue : null;
            if (incomingToken && ownWriteTokens.has(incomingToken)) {
                ownWriteTokens.delete(incomingToken);
                return;
            }

            const newNotes = changes.allNotes.newValue;
            if (!Array.isArray(newNotes) || newNotes.length === 0) return;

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
    const size = fontSizeSelect.value;
    noteArea.style.fontSize = size;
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

function createAndOpenNote(title, content) {
    saveCurrentNote();
    const newNote = { id: generateId(), title, content };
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
            const trimmed = input.value.trim();
            if (trimmed !== '') {
                note.title = trimmed;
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
    const rawTitle = (activeNote && activeNote.title ? activeNote.title : 'Note').trim() || 'Note';
    const fileName = /\.txt$/i.test(rawTitle) ? rawTitle : `${rawTitle}.txt`;

    if ('showSaveFilePicker' in window) {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: fileName,
                types: [{ description: 'Text', accept: { 'text/plain': ['.txt'] } }]
            });
            const writable = await handle.createWritable();
            await writable.write(noteArea.value);
            await writable.close();
        } catch (err) {
            if (err && err.name !== 'AbortError') {
                statusText.textContent = 'Export failed';
                console.error('Failed to save file:', err);
            }
        }
    } else {
        const blob = new Blob([noteArea.value], { type: 'text/plain;charset=utf-8' });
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

    const reader = new FileReader();
    reader.onload = (ev) => {
        const title = file.name.replace(/\.txt$/i, '').trim() || 'Untitled';
        createAndOpenNote(title, ev.target.result);
    };
    reader.onerror = () => {
        statusText.textContent = 'Failed to open file';
        console.error('Failed to read file:', reader.error);
    };
    reader.readAsText(file);
    fileInput.value = '';
};
