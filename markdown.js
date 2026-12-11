(function (globalScope) {
    'use strict';

    const BLOCK_TAGS = new Set([
        'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
        'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'HR'
    ]);

    const ALLOWED_TAGS = new Set([
        'P', 'DIV', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
        'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'STRIKE', 'CODE', 'PRE',
        'UL', 'OL', 'LI', 'BLOCKQUOTE', 'A', 'HR'
    ]);

    const STRIP_CONTENT_TAGS = new Set([
        'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG',
        'MATH', 'NOSCRIPT', 'TEMPLATE', 'TITLE', 'HEAD', 'META',
        'LINK', 'BASE', 'TEXTAREA', 'SELECT', 'OPTION', 'AUDIO',
        'VIDEO', 'CANVAS', 'APPLET', 'FRAME', 'FRAMESET'
    ]);

    const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
    const ALLOWED_URL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
    const HTTP_PREFIX_RE = /^https?:\/\//i;
    const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
    const SAFE_LANG_RE = /^[a-zA-Z0-9_.+-]{1,32}$/;
    const ESCAPABLE_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
    const SIMPLE_EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
    const FRONTMATTER_OPEN_RE = /^---[ \t]*$/;
    const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/;
    const FRONTMATTER_KEY_RE = /^[A-Za-z0-9_.-]+[ \t]*:/;
    const TASK_ITEM_RE = /^\[([ xX])\](?:[ \t]+(.*)|$)/;
    const TABLE_DELIM_CELL_RE = /^:?-{1,}:?$/;
    const MAX_FRONTMATTER_LINES = 200;
    const MAX_LINK_DEST_SCAN = 4096;

    function parseSafeUrl(rawUrl) {
        if (typeof rawUrl !== 'string') return '';
        const trimmed = rawUrl.trim();
        if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return '';

        // Allow in-page #anchor links (no whitespace)
        if (trimmed.startsWith('#')) {
            return /\s/.test(trimmed) ? '' : trimmed;
        }

        // Reject protocol-relative (//...) and root-relative (/...) paths
        if (trimmed.startsWith('/')) {
            return '';
        }

        if (!SCHEME_PREFIX_RE.test(trimmed)) {
            return '';
        }

        // Require explicit // for http/https to reject forms like "https:javascript:..."
        if (/^https?:/i.test(trimmed) && !HTTP_PREFIX_RE.test(trimmed)) {
            return '';
        }

        try {
            const parsed = new URL(trimmed);
            if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol)) {
                return '';
            }
            if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) {
                return '';
            }
            if (parsed.protocol === 'mailto:' && !parsed.pathname) {
                return '';
            }
            return parsed.href;
        } catch (_) {
            return '';
        }
    }

    function isSafeUrl(url) {
        if (typeof url !== 'string') return false;
        const trimmed = url.trim();
        if (!trimmed || /\s/.test(trimmed)) return false;
        return Boolean(parseSafeUrl(trimmed));
    }

    function normalizeHref(rawUrl) {
        if (typeof rawUrl !== 'string') return '';
        const trimmed = rawUrl.trim();
        if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return '';

        const direct = parseSafeUrl(trimmed);
        if (direct) {
            return /\s/.test(trimmed) ? direct : trimmed;
        }

        // Block relative paths and disallowed schemes (javascript:, data:, vbscript:, file:, chrome:, etc.)
        if (trimmed.startsWith('/') || SCHEME_PREFIX_RE.test(trimmed) || /\s/.test(trimmed)) {
            return '';
        }

        const withHttps = `https://${trimmed}`;
        const validated = parseSafeUrl(withHttps);
        if (!validated) return '';
        try {
            const parsed = new URL(validated);
            if (!parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
                return '';
            }
            return withHttps;
        } catch (_) {
            return '';
        }
    }

    function sanitizeCodeLang(rawLang) {
        if (typeof rawLang !== 'string') return '';
        const trimmed = rawLang.trim();
        return SAFE_LANG_RE.test(trimmed) ? trimmed : '';
    }

    function cleanText(text) {
        return text.replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n');
    }

    // --- DOM -> Markdown serializer ---

    function wrapInline(content, delimiter) {
        if (!content || !content.trim()) return content;
        const leadingMatch = content.match(/^(\s*)/);
        const trailingMatch = content.match(/(\s*)$/);
        const leading = leadingMatch ? leadingMatch[1] : '';
        const trailing = trailingMatch ? trailingMatch[1] : '';
        const inner = content.slice(leading.length, content.length - trailing.length);
        if (!inner) return content;
        return `${leading}${delimiter}${inner}${delimiter}${trailing}`;
    }

    function formatInlineCode(text) {
        const cleaned = cleanText(text).replace(/\n/g, ' ');
        if (!cleaned) return '';
        const matches = cleaned.match(/`+/g);
        let maxRun = 0;
        if (matches) {
            for (const run of matches) {
                if (run.length > maxRun) maxRun = run.length;
            }
        }
        const fence = '`'.repeat(maxRun + 1);
        const needsPad =
            cleaned.startsWith('`') ||
            cleaned.endsWith('`') ||
            (maxRun > 0 && (cleaned.startsWith(' ') || cleaned.endsWith(' ')));
        return needsPad ? `${fence} ${cleaned} ${fence}` : `${fence}${cleaned}${fence}`;
    }

    function formatCodeBlock(rawText, rawLang) {
        const text = cleanText(rawText).replace(/\n$/, '');
        const lang = sanitizeCodeLang(rawLang);
        const matches = text.match(/`{3,}/g);
        let maxRun = 2;
        if (matches) {
            for (const run of matches) {
                if (run.length > maxRun) maxRun = run.length;
            }
        }
        const fence = '`'.repeat(maxRun + 1);
        return `${fence}${lang}\n${text}\n${fence}`;
    }

    function isOnlyTrailingBr(element, childIndex) {
        const child = element.childNodes[childIndex];
        if (!child || child.nodeType !== 1 || child.tagName !== 'BR') return false;
        for (let i = childIndex + 1; i < element.childNodes.length; i += 1) {
            const next = element.childNodes[i];
            if (next.nodeType === 3 && next.nodeValue.trim() === '') continue;
            return false;
        }
        return true;
    }

    function serializeInlineChildren(parent) {
        let out = '';
        const nodes = parent.childNodes;
        for (let i = 0; i < nodes.length; i += 1) {
            const node = nodes[i];
            if (isOnlyTrailingBr(parent, i)) continue;
            out += serializeInlineNode(node);
        }
        return out;
    }

    function serializeInlineNode(node) {
        if (!node) return '';

        if (node.nodeType === 3) {
            return cleanText(node.nodeValue || '').replace(/\n+/g, ' ');
        }

        if (node.nodeType !== 1) return '';

        const tag = node.tagName;

        if (tag === 'BR') {
            return '\n';
        }

        if (tag === 'STRONG' || tag === 'B') {
            return wrapInline(serializeInlineChildren(node), '**');
        }

        if (tag === 'EM' || tag === 'I') {
            return wrapInline(serializeInlineChildren(node), '*');
        }

        if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
            return wrapInline(serializeInlineChildren(node), '~~');
        }

        if (tag === 'CODE') {
            return formatInlineCode(node.textContent || '');
        }

        if (tag === 'A') {
            const rawHref = (node.getAttribute('href') || '').trim();
            const safeHref = parseSafeUrl(rawHref) ? (/\s/.test(rawHref) ? parseSafeUrl(rawHref) : rawHref) : '';
            const label = serializeInlineChildren(node).trim();
            if (!safeHref) {
                return label;
            }
            const display = label || safeHref;
            return `[${display}](${safeHref})`;
        }

        // Handle inline spans carrying bold/italic styles from browser execCommand
        if (tag === 'SPAN') {
            let content = serializeInlineChildren(node);
            const style = node.getAttribute ? (node.getAttribute('style') || '') : '';
            if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) {
                content = wrapInline(content, '**');
            }
            if (/font-style\s*:\s*italic/i.test(style)) {
                content = wrapInline(content, '*');
            }
            return content;
        }

        return serializeInlineChildren(node);
    }

    function serializeList(listEl, depth) {
        const isOrdered = listEl.tagName === 'OL';
        let index = parseInt(listEl.getAttribute('start') || '1', 10);
        if (!Number.isFinite(index) || index < 1) index = 1;

        const indent = '  '.repeat(depth);
        const lines = [];

        for (let i = 0; i < listEl.childNodes.length; i += 1) {
            const child = listEl.childNodes[i];
            if (child.nodeType !== 1) continue;

            if (child.tagName === 'UL' || child.tagName === 'OL') {
                const nested = serializeList(child, depth + 1);
                if (nested) lines.push(nested);
                continue;
            }

            if (child.tagName !== 'LI') continue;

            const marker = isOrdered ? `${index}. ` : '- ';
            index += 1;

            let inlineParts = '';
            const nestedBlocks = [];

            for (let j = 0; j < child.childNodes.length; j += 1) {
                const sub = child.childNodes[j];
                if (sub.nodeType === 1 && (sub.tagName === 'UL' || sub.tagName === 'OL')) {
                    const nested = serializeList(sub, depth + 1);
                    if (nested) nestedBlocks.push(nested);
                } else if (sub.nodeType === 1 && sub.tagName === 'PRE') {
                    const lang = sub.getAttribute ? (sub.getAttribute('data-lang') || '') : '';
                    const code = formatCodeBlock(sub.textContent || '', lang)
                        .split('\n')
                        .map(line => `${indent}  ${line}`)
                        .join('\n');
                    nestedBlocks.push(code);
                } else if (sub.nodeType === 1 && (sub.tagName === 'P' || sub.tagName === 'DIV')) {
                    const text = serializeInlineChildren(sub).trim();
                    if (text) {
                        inlineParts += (inlineParts ? '\n' : '') + text;
                    }
                } else {
                    if (isOnlyTrailingBr(child, j)) continue;
                    inlineParts += serializeInlineNode(sub);
                }
            }

            const cleanedItem = inlineParts
                .replace(/^\n+|\n+$/g, '')
                .split('\n')
                .map((line, lineIdx) => (lineIdx === 0 ? `${indent}${marker}${line.trim()}` : `${indent}  ${line.trim()}`))
                .join('\n');

            if (cleanedItem.trim() || nestedBlocks.length > 0) {
                lines.push(cleanedItem || `${indent}${marker}`.trimEnd());
                for (const nb of nestedBlocks) {
                    lines.push(nb);
                }
            }
        }

        return lines.join('\n');
    }

    function serializeBlockNode(node) {
        if (!node || node.nodeType !== 1) return '';
        const tag = node.tagName;

        if (/^H[1-6]$/.test(tag)) {
            const level = Math.min(6, Math.max(1, parseInt(tag.slice(1), 10)));
            const text = serializeInlineChildren(node).replace(/\n+/g, ' ').trim();
            if (!text) return '';
            return `${'#'.repeat(level)} ${text}`;
        }

        if (tag === 'PRE') {
            const lang = node.getAttribute ? (node.getAttribute('data-lang') || '') : '';
            return formatCodeBlock(node.textContent || '', lang);
        }

        if (tag === 'BLOCKQUOTE') {
            const inner = serializeContainer(node);
            if (!inner) return '';
            return inner
                .split('\n')
                .map(line => (line.trim() === '' ? '>' : `> ${line}`))
                .join('\n');
        }

        if (tag === 'UL' || tag === 'OL') {
            return serializeList(node, 0);
        }

        if (tag === 'HR') {
            return '---';
        }

        if (tag === 'P' || tag === 'DIV') {
            let hasBlockChild = false;
            for (let i = 0; i < node.childNodes.length; i += 1) {
                const c = node.childNodes[i];
                if (c.nodeType === 1 && BLOCK_TAGS.has(c.tagName)) {
                    hasBlockChild = true;
                    break;
                }
            }
            if (hasBlockChild) {
                return serializeContainer(node);
            }
            return serializeInlineChildren(node)
                .split('\n')
                .map(line => line.replace(/[ \t]+$/g, ''))
                .join('\n')
                .trim();
        }

        return serializeInlineNode(node).trim();
    }

    function serializeContainer(container) {
        const blocks = [];
        let inlineBuffer = '';

        function flushInline() {
            const trimmed = inlineBuffer
                .split('\n')
                .map(line => line.replace(/[ \t]+$/g, ''))
                .join('\n')
                .trim();
            if (trimmed) {
                blocks.push(trimmed);
            }
            inlineBuffer = '';
        }

        const children = container.childNodes;
        for (let i = 0; i < children.length; i += 1) {
            const child = children[i];

            if (child.nodeType === 1 && BLOCK_TAGS.has(child.tagName)) {
                flushInline();
                const blockMd = serializeBlockNode(child);
                if (blockMd) {
                    blocks.push(blockMd);
                }
            } else {
                if (isOnlyTrailingBr(container, i)) continue;
                inlineBuffer += serializeInlineNode(child);
            }
        }

        flushInline();
        return blocks.join('\n\n');
    }

    function htmlToMarkdown(rootNode) {
        if (!rootNode) return '';
        const md = serializeContainer(rootNode);
        return md.replace(/\n{3,}/g, '\n\n').trim();
    }

    // --- Markdown -> Safe DOM Fragment parser ---

    function slugifyHeading(text) {
        const cleaned = cleanText(String(text || ''))
            .toLowerCase()
            .trim()
            .replace(/[^\p{L}\p{N}\s_-]/gu, '')
            .replace(/[ \t]+/g, '-')
            .replace(/^-+|-+$/g, '');
        return cleaned || 'section';
    }

    function allocateHeadingSlug(text, slugCounts) {
        const base = slugifyHeading(text);
        const count = slugCounts.get(base) || 0;
        slugCounts.set(base, count + 1);
        return count === 0 ? base : `${base}-${count}`;
    }

    function parseSafeHttpUrl(rawUrl) {
        const safe = parseSafeUrl(rawUrl);
        if (!safe || !HTTP_PREFIX_RE.test(safe)) return '';
        return safe;
    }

    function isWordChar(ch) {
        return Boolean(ch && /[A-Za-z0-9]/.test(ch));
    }

    function findClosingBackticks(text, startIdx, count, failedBacktickCounts) {
        if (failedBacktickCounts && failedBacktickCounts.has(count)) {
            return -1;
        }
        let i = startIdx;
        while (i < text.length) {
            if (text[i] === '`') {
                let run = 0;
                while (i + run < text.length && text[i + run] === '`') {
                    run += 1;
                }
                if (run === count) {
                    return i;
                }
                i += run;
            } else {
                i += 1;
            }
        }
        if (failedBacktickCounts) {
            failedBacktickCounts.add(count);
        }
        return -1;
    }

    function findClosingDelimiter(text, startIdx, delim, requireWordBoundary, failedBacktickCounts, isPreview) {
        const delimLen = delim.length;
        const delimChar = delim[0];
        let i = startIdx;

        while (i <= text.length - delimLen) {
            if (isPreview && text[i] === '\\' && i + 1 < text.length && ESCAPABLE_PUNCT_RE.test(text[i + 1])) {
                i += 2;
                continue;
            }

            // Skip inline code spans so delimiters inside `...` are ignored
            if (text[i] === '`') {
                let tickCount = 0;
                while (i + tickCount < text.length && text[i + tickCount] === '`') {
                    tickCount += 1;
                }
                const closeIdx = findClosingBackticks(text, i + tickCount, tickCount, failedBacktickCounts);
                if (closeIdx !== -1) {
                    i = closeIdx + tickCount;
                    continue;
                }
                i += tickCount;
                continue;
            }

            if (text[i] === delimChar) {
                let run = 0;
                while (i + run < text.length && text[i + run] === delimChar) {
                    run += 1;
                }
                const candidateIdx =
                    run === delimLen
                        ? i
                        : delimChar !== '~' && run === 3 && delimLen < 3
                            ? i + (run - delimLen)
                            : -1;
                if (candidateIdx !== -1 && candidateIdx > startIdx) {
                    const beforeClose = text[candidateIdx - 1] || '';
                    const afterClose = text[candidateIdx + delimLen] || '';
                    const validFlank = beforeClose !== '' && !/\s/.test(beforeClose);
                    const validBoundary = !requireWordBoundary || !isWordChar(afterClose);
                    if (validFlank && validBoundary) {
                        return candidateIdx;
                    }
                }
                i += run;
                continue;
            }
            i += 1;
        }
        return -1;
    }

    function buildBracketMatchMap(text, failedBacktickCounts, isPreview) {
        const map = new Map();
        const stack = [];
        let i = 0;
        while (i < text.length) {
            if (isPreview && text[i] === '\\' && i + 1 < text.length && ESCAPABLE_PUNCT_RE.test(text[i + 1])) {
                i += 2;
                continue;
            }
            if (text[i] === '`') {
                let run = 0;
                while (i + run < text.length && text[i + run] === '`') run += 1;
                const close = findClosingBackticks(text, i + run, run, failedBacktickCounts);
                i = close !== -1 ? close + run : i + run;
                continue;
            }
            if (text[i] === '[') {
                stack.push(i);
            } else if (text[i] === ']' && stack.length > 0) {
                const openIdx = stack.pop();
                map.set(openIdx, i);
            }
            i += 1;
        }
        return map;
    }

    function parseLinkDestination(text, openParenIdx) {
        if (text[openParenIdx] !== '(') return null;
        const limit = Math.min(text.length, openParenIdx + MAX_LINK_DEST_SCAN);
        let i = openParenIdx + 1;
        while (i < limit && (text[i] === ' ' || text[i] === '\t')) {
            i += 1;
        }
        if (i >= limit) return null;

        let href = '';
        if (text[i] === '<') {
            const closeAngle = text.indexOf('>', i + 1);
            if (closeAngle === -1 || closeAngle >= limit) return null;
            href = text.slice(i + 1, closeAngle).trim();
            if (!href || /[\n<]/.test(href)) return null;
            i = closeAngle + 1;
        } else {
            const destStart = i;
            let depth = 0;
            while (i < limit) {
                const ch = text[i];
                if (/\s/.test(ch)) break;
                if (ch === '(') {
                    depth += 1;
                } else if (ch === ')') {
                    if (depth === 0) break;
                    depth -= 1;
                }
                i += 1;
            }
            if (depth !== 0) return null;
            href = text.slice(destStart, i).trim();
        }

        if (!href) return null;

        while (i < limit && (text[i] === ' ' || text[i] === '\t')) {
            i += 1;
        }

        let title = '';
        if (i < limit && (text[i] === '"' || text[i] === "'")) {
            const quote = text[i];
            i += 1;
            let titleBuf = '';
            let closed = false;
            while (i < limit) {
                const ch = text[i];
                if (ch === '\n') return null;
                if (ch === '\\' && i + 1 < limit && (text[i + 1] === quote || text[i + 1] === '\\')) {
                    titleBuf += text[i + 1];
                    i += 2;
                    continue;
                }
                if (ch === quote) {
                    closed = true;
                    i += 1;
                    break;
                }
                titleBuf += ch;
                i += 1;
            }
            if (!closed) return null;
            title = titleBuf;
            while (i < limit && (text[i] === ' ' || text[i] === '\t')) {
                i += 1;
            }
        }

        if (i >= limit || text[i] !== ')') return null;
        return { href, title, closeParen: i };
    }

    function createSafeAnchor(href, title, doc, isPreview) {
        const anchor = doc.createElement('a');
        anchor.setAttribute('href', href);
        anchor.setAttribute('rel', 'noopener noreferrer');
        if (isPreview && HTTP_PREFIX_RE.test(href)) {
            anchor.setAttribute('target', '_blank');
        }
        if (title) {
            anchor.setAttribute('title', title);
        }
        return anchor;
    }

    function createImagePlaceholder(altText, rawHref, title, doc, insideLink) {
        const wrapper = doc.createElement('span');
        wrapper.className = insideLink
            ? 'md-image-placeholder md-image-badge'
            : 'md-image-placeholder';
        if (title) {
            wrapper.setAttribute('title', title);
        }

        const tag = doc.createElement('span');
        tag.className = 'md-image-tag';
        tag.textContent = 'IMG';
        wrapper.appendChild(tag);

        const label = doc.createElement('span');
        label.className = 'md-image-alt';
        label.textContent = (altText || '').trim() || 'Image';
        wrapper.appendChild(label);

        const safeHttpUrl = parseSafeHttpUrl(rawHref);
        if (!insideLink && safeHttpUrl) {
            const link = doc.createElement('a');
            link.className = 'md-image-link';
            link.setAttribute('href', safeHttpUrl);
            link.setAttribute('target', '_blank');
            link.setAttribute('rel', 'noopener noreferrer');
            link.setAttribute('title', safeHttpUrl);
            link.textContent = 'Open ↗';
            wrapper.appendChild(link);
        }

        return wrapper;
    }

    function trimBareUrlTrailing(raw) {
        let url = raw;
        while (url.length > 0) {
            const last = url[url.length - 1];
            if (/[.,;:!?]/.test(last)) {
                url = url.slice(0, -1);
                continue;
            }
            if (last === ')') {
                let opens = 0;
                let closes = 0;
                for (let k = 0; k < url.length; k += 1) {
                    if (url[k] === '(') opens += 1;
                    else if (url[k] === ')') closes += 1;
                }
                if (closes > opens) {
                    url = url.slice(0, -1);
                    continue;
                }
            } else if (last === ']') {
                let opens = 0;
                let closes = 0;
                for (let k = 0; k < url.length; k += 1) {
                    if (url[k] === '[') opens += 1;
                    else if (url[k] === ']') closes += 1;
                }
                if (closes > opens) {
                    url = url.slice(0, -1);
                    continue;
                }
            } else if (last === '}') {
                let opens = 0;
                let closes = 0;
                for (let k = 0; k < url.length; k += 1) {
                    if (url[k] === '{') opens += 1;
                    else if (url[k] === '}') closes += 1;
                }
                if (closes > opens) {
                    url = url.slice(0, -1);
                    continue;
                }
            }
            break;
        }
        return url;
    }

    function parseInlineMarkdown(text, doc, opts) {
        const fragment = doc.createDocumentFragment();
        if (!text) return fragment;

        const isPreview = Boolean(opts && opts.isPreview);
        const insideLink = Boolean(opts && opts.insideLink);

        const failedBacktickCounts = new Set();
        const failedDelimiters = new Set();
        const lastCloseParen = text.lastIndexOf(')');
        const bracketMap = lastCloseParen !== -1 && text.includes('](')
            ? buildBracketMatchMap(text, failedBacktickCounts, isPreview)
            : null;

        let buffer = '';
        let i = 0;

        function flushText() {
            if (buffer) {
                fragment.appendChild(doc.createTextNode(buffer));
                buffer = '';
            }
        }

        while (i < text.length) {
            const ch = text[i];

            // 0. Backslash escape (Preview mode)
            if (isPreview && ch === '\\' && i + 1 < text.length && ESCAPABLE_PUNCT_RE.test(text[i + 1])) {
                buffer += text[i + 1];
                i += 2;
                continue;
            }

            // 1. Inline code: `code` or `` `code` ``
            if (ch === '`') {
                let tickCount = 0;
                while (i + tickCount < text.length && text[i + tickCount] === '`') {
                    tickCount += 1;
                }
                const closeIdx = findClosingBackticks(text, i + tickCount, tickCount, failedBacktickCounts);
                if (closeIdx !== -1) {
                    let inner = text.slice(i + tickCount, closeIdx);
                    if (
                        inner.length >= 2 &&
                        inner.startsWith(' ') &&
                        inner.endsWith(' ') &&
                        inner.trim().length > 0
                    ) {
                        inner = inner.slice(1, -1);
                    }
                    flushText();
                    const codeEl = doc.createElement('code');
                    codeEl.textContent = inner;
                    fragment.appendChild(codeEl);
                    i = closeIdx + tickCount;
                    continue;
                }
                buffer += text.slice(i, i + tickCount);
                i += tickCount;
                continue;
            }

            // 2. Safe image placeholder in Preview mode: ![alt](url "title")
            if (isPreview && ch === '!' && text[i + 1] === '[' && bracketMap) {
                const closeBracket = bracketMap.has(i + 1) ? bracketMap.get(i + 1) : -1;
                if (closeBracket !== -1 && closeBracket + 1 < lastCloseParen && text[closeBracket + 1] === '(') {
                    const dest = parseLinkDestination(text, closeBracket + 1);
                    if (dest) {
                        const rawAlt = text.slice(i + 2, closeBracket);
                        flushText();
                        fragment.appendChild(
                            createImagePlaceholder(rawAlt, dest.href, dest.title, doc, insideLink)
                        );
                        i = dest.closeParen + 1;
                        continue;
                    }
                }
            }

            // 3. Link: [label](url "title") — skip image syntax ![alt](url)
            if (!insideLink && ch === '[' && bracketMap && (i === 0 || text[i - 1] !== '!')) {
                const closeBracket = bracketMap.has(i) ? bracketMap.get(i) : -1;
                if (closeBracket !== -1 && closeBracket + 1 < lastCloseParen && text[closeBracket + 1] === '(') {
                    const dest = parseLinkDestination(text, closeBracket + 1);
                    if (dest && isSafeUrl(dest.href)) {
                        const rawLabel = text.slice(i + 1, closeBracket);
                        flushText();
                        const anchor = createSafeAnchor(dest.href, dest.title, doc, isPreview);
                        if (rawLabel) {
                            anchor.appendChild(
                                parseInlineMarkdown(rawLabel, doc, { isPreview, insideLink: true })
                            );
                        } else {
                            anchor.textContent = dest.href;
                        }
                        fragment.appendChild(anchor);
                        i = dest.closeParen + 1;
                        continue;
                    }
                }
            }

            // 4. Angle-bracket autolinks in Preview mode: <https://...>, <mailto:...>, <user@example.com>
            if (isPreview && !insideLink && ch === '<') {
                let end = i + 1;
                while (end < text.length && text[end] !== '>' && text[end] !== '<' && !/\s/.test(text[end])) {
                    end += 1;
                }
                if (end > i + 1 && end < text.length && text[end] === '>') {
                    const candidate = text.slice(i + 1, end);
                    let href = '';
                    let display = candidate;
                    if (HTTP_PREFIX_RE.test(candidate) || /^mailto:/i.test(candidate)) {
                        const safe = parseSafeUrl(candidate);
                        if (safe) {
                            href = safe;
                            display = /^mailto:/i.test(candidate) ? candidate.slice(7) : candidate;
                        }
                    } else if (SIMPLE_EMAIL_RE.test(candidate)) {
                        const safe = parseSafeUrl(`mailto:${candidate}`);
                        if (safe) {
                            href = safe;
                            display = candidate;
                        }
                    }
                    if (href) {
                        flushText();
                        const anchor = createSafeAnchor(href, '', doc, true);
                        anchor.textContent = display;
                        fragment.appendChild(anchor);
                        i = end + 1;
                        continue;
                    }
                }
            }

            // 5. Bare URL autolinks in Preview mode: https://... or http://...
            if (
                isPreview &&
                !insideLink &&
                (ch === 'h' || ch === 'H') &&
                (i === 0 || /[\s([{]/.test(text[i - 1])) &&
                HTTP_PREFIX_RE.test(text.slice(i, i + 8))
            ) {
                let end = i;
                while (end < text.length && !/[\s<>"']/.test(text[end])) {
                    end += 1;
                }
                const trimmedUrl = trimBareUrlTrailing(text.slice(i, end));
                const safeHref = parseSafeHttpUrl(trimmedUrl);
                if (safeHref) {
                    flushText();
                    const anchor = createSafeAnchor(safeHref, '', doc, true);
                    anchor.textContent = trimmedUrl;
                    fragment.appendChild(anchor);
                    i += trimmedUrl.length;
                    continue;
                }
            }

            // 6. Strikethrough: ~~text~~
            if (ch === '~' && text[i + 1] === '~' && text[i + 2] !== '~' && (i === 0 || text[i - 1] !== '~')) {
                const nextChar = text[i + 2] || '';
                if (nextChar && !/\s/.test(nextChar) && !failedDelimiters.has('~~')) {
                    const closeIdx = findClosingDelimiter(
                        text,
                        i + 2,
                        '~~',
                        false,
                        failedBacktickCounts,
                        isPreview
                    );
                    if (closeIdx !== -1 && closeIdx > i + 2) {
                        const inner = text.slice(i + 2, closeIdx);
                        flushText();
                        const delEl = doc.createElement('del');
                        delEl.appendChild(parseInlineMarkdown(inner, doc, { isPreview, insideLink }));
                        fragment.appendChild(delEl);
                        i = closeIdx + 2;
                        continue;
                    }
                    if (closeIdx === -1) {
                        failedDelimiters.add('~~');
                    }
                }
                buffer += '~~';
                i += 2;
                continue;
            }

            // 7. Bold + Italic, Bold, Italic (* or _)
            if (ch === '*' || ch === '_') {
                const requireWordBoundary = ch === '_';
                const prevChar = i > 0 ? text[i - 1] : '';
                const validOpenBoundary = !requireWordBoundary || !isWordChar(prevChar);

                let run = 0;
                while (i + run < text.length && text[i + run] === ch) {
                    run += 1;
                }

                if (validOpenBoundary && run >= 1 && run <= 3) {
                    const nextChar = text[i + run] || '';
                    const delim = ch.repeat(run);
                    if (nextChar && !/\s/.test(nextChar) && !failedDelimiters.has(delim)) {
                        const closeIdx = findClosingDelimiter(
                            text,
                            i + run,
                            delim,
                            requireWordBoundary,
                            failedBacktickCounts,
                            isPreview
                        );
                        if (closeIdx !== -1 && closeIdx > i + run) {
                            const inner = text.slice(i + run, closeIdx);
                            flushText();
                            if (run === 3) {
                                const strongEl = doc.createElement('strong');
                                const emEl = doc.createElement('em');
                                emEl.appendChild(
                                    parseInlineMarkdown(inner, doc, { isPreview, insideLink })
                                );
                                strongEl.appendChild(emEl);
                                fragment.appendChild(strongEl);
                            } else if (run === 2) {
                                const strongEl = doc.createElement('strong');
                                strongEl.appendChild(
                                    parseInlineMarkdown(inner, doc, { isPreview, insideLink })
                                );
                                fragment.appendChild(strongEl);
                            } else {
                                const emEl = doc.createElement('em');
                                emEl.appendChild(
                                    parseInlineMarkdown(inner, doc, { isPreview, insideLink })
                                );
                                fragment.appendChild(emEl);
                            }
                            i = closeIdx + run;
                            continue;
                        }
                        if (closeIdx === -1) {
                            failedDelimiters.add(delim);
                        }
                    }
                }

                buffer += text.slice(i, i + run);
                i += run;
                continue;
            }

            buffer += ch;
            i += 1;
        }

        flushText();
        return fragment;
    }

    const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)[ \t]*$/;
    const HEADING_OPEN_RE = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
    const QUOTE_RE = /^ {0,3}> ?(.*)$/;
    const UL_ITEM_RE = /^([ \t]*)[-*+][ \t]+(.*)$/;
    const OL_ITEM_RE = /^([ \t]*)(\d+)\.[ \t]+(.*)$/;

    function matchHeading(line) {
        const match = line.match(HEADING_OPEN_RE);
        if (!match) return null;
        let content = match[2].trim();
        let end = content.length;
        while (end > 0 && content[end - 1] === '#') {
            end -= 1;
        }
        if (end < content.length) {
            if (end === 0) {
                content = '';
            } else if (content[end - 1] === ' ' || content[end - 1] === '\t') {
                content = content.slice(0, end).trim();
            }
        }
        return { level: match[1].length, content };
    }

    function isHorizontalRule(line) {
        let i = 0;
        let leadingSpaces = 0;
        while (i < line.length && line[i] === ' ') {
            leadingSpaces += 1;
            i += 1;
        }
        if (leadingSpaces > 3 || i >= line.length) return false;
        const marker = line[i];
        if (marker !== '-' && marker !== '*' && marker !== '_') return false;
        let count = 0;
        for (; i < line.length; i += 1) {
            const ch = line[i];
            if (ch === marker) {
                count += 1;
            } else if (ch !== ' ' && ch !== '\t') {
                return false;
            }
        }
        return count >= 3;
    }

    function splitTableRow(line) {
        const trimmed = line.trim();
        if (!trimmed) return { cells: [], hasPipe: false, hasOuterPipe: false };

        const cells = [];
        let current = '';
        let hasPipe = false;
        let endedWithPipe = false;
        let i = 0;
        let inBackticks = 0;

        while (i < trimmed.length) {
            const ch = trimmed[i];

            if (ch === '`') {
                let run = 0;
                while (i + run < trimmed.length && trimmed[i + run] === '`') {
                    run += 1;
                }
                if (inBackticks === 0) {
                    inBackticks = run;
                } else if (inBackticks === run) {
                    inBackticks = 0;
                }
                current += trimmed.slice(i, i + run);
                i += run;
                continue;
            }

            if (inBackticks === 0 && ch === '\\' && trimmed[i + 1] === '|') {
                current += '|';
                i += 2;
                continue;
            }

            if (inBackticks === 0 && ch === '|') {
                hasPipe = true;
                endedWithPipe = i === trimmed.length - 1;
                cells.push(current);
                current = '';
                i += 1;
                continue;
            }

            current += ch;
            i += 1;
        }

        cells.push(current);

        const leadingPipe = trimmed.startsWith('|');
        const trailingPipe = trimmed.length > 1 && endedWithPipe;

        if (leadingPipe && cells.length > 0 && cells[0].trim() === '') {
            cells.shift();
        }
        if (trailingPipe && cells.length > 0 && cells[cells.length - 1].trim() === '') {
            cells.pop();
        }

        return {
            cells: cells.map(c => c.trim()),
            hasPipe,
            hasOuterPipe: leadingPipe || trailingPipe
        };
    }

    function parseTableAlignments(delimiterLine) {
        const parsed = splitTableRow(delimiterLine);
        if (!parsed.hasPipe || parsed.cells.length === 0) return null;
        if (parsed.cells.length === 1 && !parsed.hasOuterPipe) return null;

        const alignments = [];
        for (const cell of parsed.cells) {
            if (!TABLE_DELIM_CELL_RE.test(cell)) return null;
            const left = cell.startsWith(':');
            const right = cell.endsWith(':');
            if (left && right) alignments.push('center');
            else if (right) alignments.push('right');
            else if (left) alignments.push('left');
            else alignments.push('');
        }
        return alignments;
    }

    function matchTableStart(lines, idx) {
        if (idx + 1 >= lines.length) return null;
        const headerLine = lines[idx];
        const delimLine = lines[idx + 1];
        if (!headerLine || !delimLine) return null;
        if (!headerLine.includes('|') || !delimLine.includes('|')) return null;

        const header = splitTableRow(headerLine);
        const alignments = parseTableAlignments(delimLine);
        if (!alignments || !header.hasPipe) return null;
        if (header.cells.length !== alignments.length) return null;
        if (header.cells.length === 1 && !header.hasOuterPipe) return null;
        return { headerCells: header.cells, alignments };
    }

    function createCodeBlockElement(codeText, lang, doc, isPreview) {
        const pre = doc.createElement('pre');
        if (lang) pre.setAttribute('data-lang', lang);
        const code = doc.createElement('code');
        code.textContent = codeText;
        pre.appendChild(code);

        if (!isPreview) {
            return pre;
        }

        const wrapper = doc.createElement('div');
        wrapper.className = 'md-code-block';

        const header = doc.createElement('div');
        header.className = 'md-code-header';

        const langSpan = doc.createElement('span');
        langSpan.className = 'md-code-lang';
        langSpan.textContent = lang || '';
        header.appendChild(langSpan);

        const copyButton = doc.createElement('button');
        copyButton.type = 'button';
        copyButton.className = 'md-code-copy-btn';
        copyButton.textContent = 'Copy';
        copyButton.setAttribute('aria-label', lang ? `Copy ${lang} code` : 'Copy code');
        header.appendChild(copyButton);

        wrapper.appendChild(header);
        wrapper.appendChild(pre);
        return wrapper;
    }

    function extractFrontmatter(lines) {
        if (lines.length < 3 || !FRONTMATTER_OPEN_RE.test(lines[0])) {
            return null;
        }
        const limit = Math.min(lines.length, MAX_FRONTMATTER_LINES + 2);
        let closeIdx = -1;
        let firstNonEmpty = '';

        for (let i = 1; i < limit; i += 1) {
            if (FRONTMATTER_CLOSE_RE.test(lines[i])) {
                closeIdx = i;
                break;
            }
            if (!firstNonEmpty && lines[i].trim() !== '') {
                firstNonEmpty = lines[i].trim();
            }
        }

        if (closeIdx === -1 || !firstNonEmpty || !FRONTMATTER_KEY_RE.test(firstNonEmpty)) {
            return null;
        }

        return {
            rawText: lines.slice(1, closeIdx).join('\n'),
            nextIndex: closeIdx + 1
        };
    }

    function isBlockStart(line, lines, idx, isPreview) {
        return (
            FENCE_OPEN_RE.test(line) ||
            HEADING_OPEN_RE.test(line) ||
            isHorizontalRule(line) ||
            QUOTE_RE.test(line) ||
            UL_ITEM_RE.test(line) ||
            OL_ITEM_RE.test(line) ||
            Boolean(isPreview && lines && typeof idx === 'number' && matchTableStart(lines, idx))
        );
    }

    function measureIndent(rawIndent) {
        return rawIndent.replace(/\t/g, '  ').length;
    }

    function parseListItemLine(line) {
        const ulMatch = line.match(UL_ITEM_RE);
        if (ulMatch) {
            return {
                type: 'UL',
                indent: measureIndent(ulMatch[1]),
                start: 1,
                content: ulMatch[2]
            };
        }
        const olMatch = line.match(OL_ITEM_RE);
        if (olMatch) {
            const start = parseInt(olMatch[2], 10);
            return {
                type: 'OL',
                indent: measureIndent(olMatch[1]),
                start: Number.isFinite(start) && start >= 1 ? start : 1,
                content: olMatch[3]
            };
        }
        return null;
    }

    function parseBlocks(lines, doc, state) {
        const fragment = doc.createDocumentFragment();
        const isPreview = Boolean(state && state.isPreview);
        const slugCounts = (state && state.slugCounts) || new Map();
        const inlineOpts = { isPreview, insideLink: false };
        let i = 0;

        while (i < lines.length) {
            const line = lines[i];

            // Skip blank lines
            if (line.trim() === '') {
                i += 1;
                continue;
            }

            // 1. Fenced code block
            const fenceMatch = line.match(FENCE_OPEN_RE);
            if (fenceMatch) {
                const fenceChar = fenceMatch[1][0];
                const fenceLen = fenceMatch[1].length;
                const lang = sanitizeCodeLang(fenceMatch[2]);
                const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
                const codeLines = [];
                i += 1;
                while (i < lines.length && !closeRe.test(lines[i])) {
                    codeLines.push(lines[i]);
                    i += 1;
                }
                if (i < lines.length && closeRe.test(lines[i])) {
                    i += 1;
                }
                fragment.appendChild(createCodeBlockElement(codeLines.join('\n'), lang, doc, isPreview));
                continue;
            }

            // 2. Heading (H1 - H6)
            const headingMatch = matchHeading(line);
            if (headingMatch) {
                const level = Math.min(6, Math.max(1, headingMatch.level));
                const h = doc.createElement(`h${level}`);
                h.appendChild(parseInlineMarkdown(headingMatch.content, doc, inlineOpts));
                if (isPreview) {
                    const slug = allocateHeadingSlug(h.textContent || headingMatch.content, slugCounts);
                    h.setAttribute('data-md-anchor', slug);
                }
                fragment.appendChild(h);
                i += 1;
                continue;
            }

            // 3. Horizontal rule
            if (isHorizontalRule(line)) {
                fragment.appendChild(doc.createElement('hr'));
                i += 1;
                continue;
            }

            // 4. Blockquote
            if (QUOTE_RE.test(line)) {
                const quoteLines = [];
                while (i < lines.length) {
                    const qMatch = lines[i].match(QUOTE_RE);
                    if (!qMatch) break;
                    quoteLines.push(qMatch[1]);
                    i += 1;
                }
                const bq = doc.createElement('blockquote');
                bq.appendChild(parseBlocks(quoteLines, doc, { isPreview, slugCounts }));
                fragment.appendChild(bq);
                continue;
            }

            // 5. Lists (UL / OL, with nesting, GFM task items in Preview, and indented code blocks)
            const firstItem = parseListItemLine(line);
            if (firstItem) {
                const stack = [];

                while (i < lines.length) {
                    const curLine = lines[i];
                    if (curLine.trim() === '' || isHorizontalRule(curLine)) {
                        break;
                    }

                    const item = parseListItemLine(curLine);
                    if (item) {
                        while (stack.length > 0 && stack[stack.length - 1].indent > item.indent) {
                            stack.pop();
                        }
                        if (
                            stack.length > 0 &&
                            stack[stack.length - 1].indent === item.indent &&
                            stack[stack.length - 1].type !== item.type
                        ) {
                            stack.pop();
                        }
                        if (stack.length === 0 || item.indent > stack[stack.length - 1].indent) {
                            const listEl = doc.createElement(item.type.toLowerCase());
                            if (item.type === 'OL' && item.start !== 1) {
                                listEl.setAttribute('start', String(item.start));
                            }
                            if (stack.length > 0 && stack[stack.length - 1].lastLi) {
                                stack[stack.length - 1].lastLi.appendChild(listEl);
                            } else {
                                fragment.appendChild(listEl);
                            }
                            stack.push({
                                listEl,
                                type: item.type,
                                indent: item.indent,
                                lastLi: null
                            });
                        }

                        const li = doc.createElement('li');
                        const taskMatch = isPreview && item.type === 'UL'
                            ? item.content.match(TASK_ITEM_RE)
                            : null;
                        if (taskMatch) {
                            const checked = taskMatch[1].toLowerCase() === 'x';
                            const taskText = taskMatch[2] || '';
                            stack[stack.length - 1].listEl.classList.add('md-task-list');
                            li.classList.add('md-task-item');
                            if (checked) li.classList.add('md-task-done');
                            const checkbox = doc.createElement('input');
                            checkbox.type = 'checkbox';
                            checkbox.className = 'md-task-checkbox';
                            checkbox.disabled = true;
                            checkbox.checked = checked;
                            if (checked) checkbox.setAttribute('checked', '');
                            checkbox.setAttribute(
                                'aria-label',
                                checked ? 'Completed task' : 'Incomplete task'
                            );
                            li.appendChild(checkbox);
                            if (taskText) {
                                li.appendChild(parseInlineMarkdown(taskText, doc, inlineOpts));
                            }
                        } else {
                            li.appendChild(parseInlineMarkdown(item.content, doc, inlineOpts));
                        }
                        stack[stack.length - 1].listEl.appendChild(li);
                        stack[stack.length - 1].lastLi = li;
                        i += 1;
                        continue;
                    }

                    // Indented continuation or indented code block inside active list item
                    const indentMatch = curLine.match(/^([ \t]+)(.*)$/);
                    if (indentMatch && stack.length > 0) {
                        const lineIndent = measureIndent(indentMatch[1]);
                        const top = stack[stack.length - 1];
                        if (lineIndent > top.indent && top.lastLi) {
                            const rest = indentMatch[2];
                            const nestedFence = rest.match(/^(`{3,}|~{3,})[ \t]*([^\s`~]*)[ \t]*$/);
                            if (nestedFence) {
                                const fChar = nestedFence[1][0];
                                const fLen = nestedFence[1].length;
                                const fLang = sanitizeCodeLang(nestedFence[2]);
                                const closeNestedRe = new RegExp(`^[ \\t]*${fChar}{${fLen},}[ \\t]*$`);
                                const codeLines = [];
                                i += 1;
                                while (i < lines.length && !closeNestedRe.test(lines[i])) {
                                    // Strip up to lineIndent spaces from nested code lines
                                    const normalized = lines[i].replace(/\t/g, '  ');
                                    const stripCount = Math.min(
                                        lineIndent,
                                        (normalized.match(/^ */) || [''])[0].length
                                    );
                                    codeLines.push(normalized.slice(stripCount));
                                    i += 1;
                                }
                                if (i < lines.length && closeNestedRe.test(lines[i])) {
                                    i += 1;
                                }
                                top.lastLi.appendChild(
                                    createCodeBlockElement(codeLines.join('\n'), fLang, doc, isPreview)
                                );
                                continue;
                            }

                            top.lastLi.appendChild(doc.createElement('br'));
                            top.lastLi.appendChild(parseInlineMarkdown(rest, doc, inlineOpts));
                            i += 1;
                            continue;
                        }
                    }

                    break;
                }
                continue;
            }

            // 6. GFM Table (Preview mode)
            if (isPreview) {
                const tableStart = matchTableStart(lines, i);
                if (tableStart) {
                    const { headerCells, alignments } = tableStart;
                    const wrap = doc.createElement('div');
                    wrap.className = 'md-table-wrap';
                    const table = doc.createElement('table');

                    const thead = doc.createElement('thead');
                    const headerRow = doc.createElement('tr');
                    for (let col = 0; col < alignments.length; col += 1) {
                        const th = doc.createElement('th');
                        if (alignments[col]) {
                            th.className = `md-align-${alignments[col]}`;
                        }
                        th.appendChild(parseInlineMarkdown(headerCells[col] || '', doc, inlineOpts));
                        headerRow.appendChild(th);
                    }
                    thead.appendChild(headerRow);
                    table.appendChild(thead);

                    i += 2;
                    const tbody = doc.createElement('tbody');
                    let bodyCount = 0;

                    while (i < lines.length && lines[i].trim() !== '') {
                        if (isBlockStart(lines[i], lines, i, false)) {
                            break;
                        }
                        const rowParsed = splitTableRow(lines[i]);
                        if (!rowParsed.hasPipe) {
                            break;
                        }
                        const tr = doc.createElement('tr');
                        for (let col = 0; col < alignments.length; col += 1) {
                            const td = doc.createElement('td');
                            if (alignments[col]) {
                                td.className = `md-align-${alignments[col]}`;
                            }
                            td.appendChild(
                                parseInlineMarkdown(rowParsed.cells[col] || '', doc, inlineOpts)
                            );
                            tr.appendChild(td);
                        }
                        tbody.appendChild(tr);
                        bodyCount += 1;
                        i += 1;
                    }

                    if (bodyCount > 0) {
                        table.appendChild(tbody);
                    }
                    wrap.appendChild(table);
                    fragment.appendChild(wrap);
                    continue;
                }
            }

            // 7. Paragraph (collect consecutive non-block lines)
            const paraLines = [];
            while (i < lines.length && lines[i].trim() !== '') {
                if (paraLines.length > 0 && isBlockStart(lines[i], lines, i, isPreview)) {
                    break;
                }
                paraLines.push(lines[i]);
                i += 1;
            }

            const p = doc.createElement('p');
            for (let j = 0; j < paraLines.length; j += 1) {
                if (j > 0) p.appendChild(doc.createElement('br'));
                p.appendChild(parseInlineMarkdown(paraLines[j], doc, inlineOpts));
            }
            fragment.appendChild(p);
        }

        return fragment;
    }

    function markdownToFragment(markdown, doc, options) {
        const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
        if (!targetDoc) return null;
        if (typeof markdown !== 'string' || !markdown.trim()) {
            return targetDoc.createDocumentFragment();
        }
        const isPreview = Boolean(options && options.mode === 'preview');
        const normalized = cleanText(markdown);
        const lines = normalized.split('\n');
        const rootFragment = targetDoc.createDocumentFragment();

        let bodyLines = lines;
        if (isPreview) {
            const fm = extractFrontmatter(lines);
            if (fm) {
                const details = targetDoc.createElement('details');
                details.className = 'md-frontmatter';
                const summary = targetDoc.createElement('summary');
                summary.className = 'md-frontmatter-summary';
                summary.textContent = 'Frontmatter';
                const pre = targetDoc.createElement('pre');
                pre.className = 'md-frontmatter-body';
                const code = targetDoc.createElement('code');
                code.textContent = fm.rawText;
                pre.appendChild(code);
                details.appendChild(summary);
                details.appendChild(pre);
                rootFragment.appendChild(details);
                bodyLines = lines.slice(fm.nextIndex);
            }
        }

        const slugCounts = new Map();
        rootFragment.appendChild(parseBlocks(bodyLines, targetDoc, { isPreview, slugCounts }));
        return rootFragment;
    }

    // --- HTML Sanitizer (for rich text paste safety) ---

    function sanitizeDomTree(sourceNode, doc) {
        const fragment = doc.createDocumentFragment();

        for (let i = 0; i < sourceNode.childNodes.length; i += 1) {
            const child = sourceNode.childNodes[i];

            if (child.nodeType === 3) {
                fragment.appendChild(doc.createTextNode(child.nodeValue || ''));
                continue;
            }

            if (child.nodeType !== 1) continue;

            const tag = child.tagName.toUpperCase();

            if (STRIP_CONTENT_TAGS.has(tag)) {
                continue;
            }

            if (!ALLOWED_TAGS.has(tag)) {
                fragment.appendChild(sanitizeDomTree(child, doc));
                continue;
            }

            let normalizedTag = tag;
            if (tag === 'B') normalizedTag = 'STRONG';
            else if (tag === 'I') normalizedTag = 'EM';
            else if (tag === 'S' || tag === 'STRIKE') normalizedTag = 'DEL';

            const cleanEl = doc.createElement(normalizedTag.toLowerCase());

            if (normalizedTag === 'A') {
                const safeHref = normalizeHref(child.getAttribute('href') || '');
                if (safeHref) {
                    cleanEl.setAttribute('href', safeHref);
                    cleanEl.setAttribute('rel', 'noopener noreferrer');
                }
            }

            if (normalizedTag === 'PRE') {
                const lang = sanitizeCodeLang(child.getAttribute('data-lang') || '');
                if (lang) cleanEl.setAttribute('data-lang', lang);
                const codeEl = doc.createElement('code');
                codeEl.textContent = cleanText(child.textContent || '');
                cleanEl.appendChild(codeEl);
            } else if (normalizedTag !== 'HR' && normalizedTag !== 'BR') {
                cleanEl.appendChild(sanitizeDomTree(child, doc));
            }

            fragment.appendChild(cleanEl);
        }

        return fragment;
    }

    function sanitizeHtml(rawHtml, doc) {
        if (typeof rawHtml !== 'string' || !rawHtml.trim()) return '';
        const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
        if (!targetDoc) return '';

        const parser = new DOMParser();
        const parsed = parser.parseFromString(rawHtml, 'text/html');
        const container = targetDoc.createElement('div');
        container.appendChild(sanitizeDomTree(parsed.body, targetDoc));
        return container.innerHTML;
    }

    const api = {
        htmlToMarkdown,
        markdownToFragment,
        sanitizeHtml,
        sanitizeDomTree,
        normalizeHref,
        isSafeUrl,
        slugifyHeading
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (globalScope) {
        globalScope.NotekipMarkdown = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
