/**
 * Strict XSS escaping, external URL validation, and safe Jira Wiki/Markdown/ADF
 * AST parser + DOM node builder. Never injects raw HTML via innerHTML.
 */

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * Escapes untrusted text into safe HTML entities.
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] || ch);
}

/**
 * Validates that a URL uses http/https and carries no embedded credentials.
 * Returns normalized href string or null if unsafe/invalid.
 */
export function sanitizeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Safely constructs the browser browse URL for an issue key against configured jiraUrl.
 */
export function buildExternalIssueUrl(jiraUrl, issueKey) {
  if (typeof issueKey !== 'string' || !ISSUE_KEY_PATTERN.test(issueKey.trim())) {
    return null;
  }
  const safeBase = sanitizeExternalUrl(jiraUrl);
  if (!safeBase) return null;
  const normalizedBase = safeBase.endsWith('/') ? safeBase : `${safeBase}/`;
  try {
    return new URL(`browse/${encodeURIComponent(issueKey.trim())}`, normalizedBase).href;
  } catch {
    return null;
  }
}

/**
 * Converts Atlassian Document Format (ADF) or arbitrary non-string payloads into
 * readable plain/markup text so both Jira v2 strings and ADF objects render safely.
 */
export function normalizeJiraText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.replace(/\r\n?/g, '\n');
  if (typeof value !== 'object') return String(value);

  const walk = (node) => {
    if (!node || typeof node !== 'object') return '';
    if (node.type === 'text') {
      let t = typeof node.text === 'string' ? node.text : '';
      const marks = Array.isArray(node.marks) ? node.marks : [];
      for (const mark of marks) {
        if (mark?.type === 'code') t = `\`${t}\``;
        else if (mark?.type === 'strong') t = `**${t}**`;
        else if (mark?.type === 'link' && typeof mark.attrs?.href === 'string') {
          t = `[${t}](${mark.attrs.href})`;
        }
      }
      return t;
    }
    if (node.type === 'hardBreak') return '\n';
    const children = Array.isArray(node.content) ? node.content.map(walk) : [];
    switch (node.type) {
      case 'doc':
        return children.filter(Boolean).join('\n\n');
      case 'paragraph':
        return children.join('');
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
        return `${'#'.repeat(level)} ${children.join('')}`;
      }
      case 'codeBlock': {
        const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
        return `\`\`\`${lang}\n${children.join('')}\n\`\`\``;
      }
      case 'blockquote':
        return children.join('\n').split('\n').map((l) => `> ${l}`).join('\n');
      case 'bulletList':
        return children.map((c) => `* ${c.trim()}`).join('\n');
      case 'orderedList':
        return children.map((c, idx) => `${idx + 1}. ${c.trim()}`).join('\n');
      case 'listItem':
        return children.join(' ');
      case 'rule':
        return '----';
      default:
        return children.join('');
    }
  };

  if (value.type === 'doc' || Array.isArray(value.content)) {
    return walk(value).replace(/\r\n?/g, '\n');
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

/**
 * Tokenizes inline text into safe typed AST tokens:
 * text | code | strong | link
 */
export function parseInlineTokens(line) {
  const input = typeof line === 'string' ? line : '';
  if (!input) return [];

  const tokens = [];
  // Matches:
  // 1) `code`
  // 2) {{monospace}}
  // 3) [label](url)
  // 4) [label|url] or [https://...]
  // 5) **bold** or *bold* (word-bounded)
  // 6) bare https?:// URL
  const pattern =
    /`([^`\n]+)`|\{\{([^}\n]+)\}\}|\[([^\]\n]+)\]\(([^)\s]+)\)|\[([^\]|\n]+)\|([^\]\s]+)\]|\[(https?:\/\/[^\]\s]+)\]|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])|(https?:\/\/[^\s<>()[\]"']+)/g;

  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: input.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      tokens.push({ type: 'code', text: match[1] });
    } else if (match[2] !== undefined) {
      tokens.push({ type: 'code', text: match[2] });
    } else if (match[3] !== undefined && match[4] !== undefined) {
      const safeHref = sanitizeExternalUrl(match[4]);
      if (safeHref) {
        tokens.push({ type: 'link', label: match[3], href: safeHref });
      } else {
        tokens.push({ type: 'text', text: match[0] });
      }
    } else if (match[5] !== undefined && match[6] !== undefined) {
      const safeHref = sanitizeExternalUrl(match[6]);
      if (safeHref) {
        tokens.push({ type: 'link', label: match[5], href: safeHref });
      } else {
        tokens.push({ type: 'text', text: match[0] });
      }
    } else if (match[7] !== undefined) {
      const safeHref = sanitizeExternalUrl(match[7]);
      if (safeHref) {
        tokens.push({ type: 'link', label: match[7], href: safeHref });
      } else {
        tokens.push({ type: 'text', text: match[0] });
      }
    } else if (match[8] !== undefined) {
      tokens.push({ type: 'strong', text: match[8] });
    } else if (match[9] !== undefined) {
      tokens.push({ type: 'strong', text: match[9] });
    } else if (match[10] !== undefined) {
      // Strip trailing punctuation from bare URLs
      let rawUrl = match[10];
      let trailing = '';
      while (/[.,;:!?]$/.test(rawUrl)) {
        trailing = rawUrl.slice(-1) + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }
      const safeHref = sanitizeExternalUrl(rawUrl);
      if (safeHref) {
        tokens.push({ type: 'link', label: rawUrl, href: safeHref });
        if (trailing) tokens.push({ type: 'text', text: trailing });
      } else {
        tokens.push({ type: 'text', text: match[10] });
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: 'text', text: input.slice(lastIndex) });
  }
  return tokens;
}

/**
 * Parses Jira Wiki / Markdown text into a safe block AST:
 * heading | code | quote | ul | ol | hr | paragraph
 */
export function parseJiraMarkup(rawValue) {
  const source = normalizeJiraText(rawValue);
  if (!source.trim()) return [];

  const lines = source.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Jira {code[:lang|title=...]} ... {code} or {noformat} ... {noformat}
    const jiraCodeStart = trimmed.match(/^\{(code|noformat)(?::([^}]*))?\}(.*)$/i);
    if (jiraCodeStart) {
      const tag = jiraCodeStart[1].toLowerCase();
      const attrRaw = jiraCodeStart[2] || '';
      const firstAttr = attrRaw.split('|')[0]?.trim() || '';
      const lang = firstAttr && !firstAttr.includes('=') ? firstAttr : '';
      const endRegex = new RegExp(`\\{${tag}\\}\\s*$`, 'i');
      const codeLines = [];
      const remainder = jiraCodeStart[3] || '';
      if (endRegex.test(remainder)) {
        codeLines.push(remainder.replace(endRegex, ''));
        i += 1;
      } else {
        if (remainder) codeLines.push(remainder);
        i += 1;
        while (i < lines.length) {
          if (endRegex.test(lines[i].trim())) {
            const beforeClose = lines[i].replace(new RegExp(`\\{${tag}\\}\\s*$`, 'i'), '');
            if (beforeClose) codeLines.push(beforeClose);
            i += 1;
            break;
          }
          codeLines.push(lines[i]);
          i += 1;
        }
      }
      blocks.push({ type: 'code', language: lang, text: codeLines.join('\n') });
      continue;
    }

    // 2. Markdown fenced code ```lang ... ```
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', language: lang, text: codeLines.join('\n') });
      continue;
    }

    // 3. Jira {quote} ... {quote} or {panel[:title=...]} ... {panel}
    const jiraQuoteStart = trimmed.match(/^\{(quote|panel)(?::([^}]*))?\}(.*)$/i);
    if (jiraQuoteStart) {
      const tag = jiraQuoteStart[1].toLowerCase();
      const titleMatch = (jiraQuoteStart[2] || '').match(/title=([^|}]+)/i);
      const quoteLines = [];
      if (titleMatch?.[1]) quoteLines.push(`**${titleMatch[1].trim()}**`);
      const endRegex = new RegExp(`\\{${tag}\\}\\s*$`, 'i');
      const rem = jiraQuoteStart[3] || '';
      if (endRegex.test(rem)) {
        const inner = rem.replace(endRegex, '').trim();
        if (inner) quoteLines.push(inner);
        i += 1;
      } else {
        if (rem.trim()) quoteLines.push(rem.trim());
        i += 1;
        while (i < lines.length) {
          if (endRegex.test(lines[i].trim())) {
            const beforeClose = lines[i].replace(endRegex, '').trim();
            if (beforeClose) quoteLines.push(beforeClose);
            i += 1;
            break;
          }
          quoteLines.push(lines[i]);
          i += 1;
        }
      }
      blocks.push({
        type: 'quote',
        lines: quoteLines.map((q) => parseInlineTokens(q)),
      });
      continue;
    }

    // 4. Horizontal rule
    if (/^(-{4,}|\*{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // 5. Jira heading (h1. Title) or Markdown heading (## Title)
    const jiraHeading = trimmed.match(/^h([1-6])\.\s+(.+)$/i);
    if (jiraHeading) {
      blocks.push({
        type: 'heading',
        level: Number(jiraHeading[1]),
        tokens: parseInlineTokens(jiraHeading[2]),
      });
      i += 1;
      continue;
    }
    const mdHeading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (mdHeading) {
      blocks.push({
        type: 'heading',
        level: mdHeading[1].length,
        tokens: parseInlineTokens(mdHeading[2]),
      });
      i += 1;
      continue;
    }

    // 6. Blockquote: `bq. text` or `> text`
    const bqSingle = trimmed.match(/^bq\.\s+(.+)$/i);
    if (bqSingle) {
      blocks.push({ type: 'quote', lines: [parseInlineTokens(bqSingle[1])] });
      i += 1;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(parseInlineTokens(lines[i].trim().replace(/^>\s?/, '')));
        i += 1;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }

    // 7. Unordered list (* item, - item, ** nested item)
    if (/^(?:[*+-]|\*{2,})\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^(?:[*+-]|\*{2,})\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^(?:[*+-]|\*{2,})\s+/, '');
        items.push(parseInlineTokens(itemText));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 8. Ordered list (1. item)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^\d+\.\s+/, '');
        items.push(parseInlineTokens(itemText));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 9. Standard paragraph (collect consecutive plain lines)
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^\{(code|noformat|quote|panel)(?::|\})/i.test(curTrim) ||
        /^```/.test(curTrim) ||
        /^(-{4,}|\*{3,})$/.test(curTrim) ||
        /^h[1-6]\.\s+/i.test(curTrim) ||
        /^#{1,6}\s+/.test(curTrim) ||
        /^bq\.\s+/i.test(curTrim) ||
        /^>\s?/.test(curTrim) ||
        /^(?:[*+-]|\*{2,})\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim)
      ) {
        break;
      }
      paraLines.push(parseInlineTokens(cur));
      i += 1;
    }
    if (paraLines.length) {
      blocks.push({ type: 'paragraph', lines: paraLines });
    }
  }

  return blocks;
}

/**
 * Renders parsed AST blocks into real DOM nodes strictly via createElement/createTextNode.
 */
export function renderRichTextNodes(rawValue, options = {}) {
  const doc = options.document || globalThis.document;
  const onOpenUrl = typeof options.onOpenUrl === 'function' ? options.onOpenUrl : null;
  if (!doc) {
    throw new Error('Document instance is required to render DOM nodes');
  }

  const container = doc.createElement('div');
  container.className = 'rich-text';

  const blocks = parseJiraMarkup(rawValue);
  if (!blocks.length) {
    const empty = doc.createElement('p');
    empty.className = 'rich-empty';
    empty.textContent = options.emptyText || '暂无描述内容';
    container.appendChild(empty);
    return container;
  }

  const appendTokens = (parent, tokens) => {
    for (const token of tokens) {
      if (token.type === 'code') {
        const code = doc.createElement('code');
        code.className = 'rich-inline-code';
        code.textContent = token.text;
        parent.appendChild(code);
      } else if (token.type === 'strong') {
        const strong = doc.createElement('strong');
        strong.textContent = token.text;
        parent.appendChild(strong);
      } else if (token.type === 'link') {
        const safeHref = sanitizeExternalUrl(token.href);
        if (safeHref) {
          const link = doc.createElement('a');
          link.className = 'rich-link';
          link.href = safeHref;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = token.label;
          if (onOpenUrl) {
            link.addEventListener('click', (event) => {
              event.preventDefault();
              onOpenUrl(safeHref);
            });
          }
          parent.appendChild(link);
        } else {
          parent.appendChild(doc.createTextNode(token.label));
        }
      } else {
        parent.appendChild(doc.createTextNode(token.text));
      }
    }
  };

  for (const block of blocks) {
    if (block.type === 'heading') {
      const level = Math.min(4, Math.max(1, block.level)) + 2; // h3..h6 inside detail cards
      const h = doc.createElement(`h${Math.min(6, level)}`);
      h.className = `rich-heading rich-h${block.level}`;
      appendTokens(h, block.tokens);
      container.appendChild(h);
    } else if (block.type === 'code') {
      const wrap = doc.createElement('div');
      wrap.className = 'rich-code-wrap';
      if (block.language) {
        const langBadge = doc.createElement('span');
        langBadge.className = 'rich-code-lang';
        langBadge.textContent = block.language;
        wrap.appendChild(langBadge);
      }
      const pre = doc.createElement('pre');
      pre.className = 'rich-pre';
      const code = doc.createElement('code');
      code.textContent = block.text;
      pre.appendChild(code);
      wrap.appendChild(pre);
      container.appendChild(wrap);
    } else if (block.type === 'quote') {
      const bq = doc.createElement('blockquote');
      bq.className = 'rich-quote';
      block.lines.forEach((tokens, idx) => {
        if (idx > 0) bq.appendChild(doc.createElement('br'));
        appendTokens(bq, tokens);
      });
      container.appendChild(bq);
    } else if (block.type === 'ul' || block.type === 'ol') {
      const list = doc.createElement(block.type);
      list.className = 'rich-list';
      for (const itemTokens of block.items) {
        const li = doc.createElement('li');
        appendTokens(li, itemTokens);
        list.appendChild(li);
      }
      container.appendChild(list);
    } else if (block.type === 'hr') {
      const hr = doc.createElement('hr');
      hr.className = 'rich-hr';
      container.appendChild(hr);
    } else if (block.type === 'paragraph') {
      const p = doc.createElement('p');
      p.className = 'rich-p';
      block.lines.forEach((tokens, idx) => {
        if (idx > 0) p.appendChild(doc.createElement('br'));
        appendTokens(p, tokens);
      });
      container.appendChild(p);
    }
  }

  return container;
}
