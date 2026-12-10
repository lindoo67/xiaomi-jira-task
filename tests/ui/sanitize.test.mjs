import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExternalIssueUrl,
  escapeHtml,
  normalizeJiraText,
  parseJiraMarkup,
  renderRichTextNodes,
  sanitizeExternalUrl,
} from '../../src/ui/sanitize.js';

function createMiniDocument() {
  class MiniNode {
    constructor(tagName, text = null) {
      this.tagName = tagName;
      this._text = text;
      this.className = '';
      this.attributes = {};
      this.children = [];
      this.listeners = {};
      this.href = '';
      this.target = '';
      this.rel = '';
    }
    set textContent(val) {
      this._text = String(val ?? '');
      this.children = [];
    }
    get textContent() {
      if (this._text !== null && this.children.length === 0) return this._text;
      return (this._text || '') + this.children.map((c) => c.textContent).join('');
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    }
    findAll(predicate, acc = []) {
      if (predicate(this)) acc.push(this);
      for (const c of this.children) c.findAll(predicate, acc);
      return acc;
    }
  }

  return {
    createElement: (tag) => new MiniNode(String(tag).toUpperCase(), ''),
    createTextNode: (text) => new MiniNode('#TEXT', String(text ?? '')),
  };
}

test('escapeHtml strictly escapes all dangerous HTML characters', () => {
  const malicious = `<script>alert("xss")</script><img src='x' onerror=alert(1)>&`;
  assert.equal(
    escapeHtml(malicious),
    '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&lt;img src=&#39;x&#39; onerror=alert(1)&gt;&amp;',
  );
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(404), '404');
});

test('sanitizeExternalUrl allows only credential-free http/https URLs', () => {
  assert.equal(
    sanitizeExternalUrl('https://jira.example.com/browse/BUG-1024'),
    'https://jira.example.com/browse/BUG-1024',
  );
  assert.equal(sanitizeExternalUrl('javascript:alert(document.cookie)'), null);
  assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeExternalUrl('file:///etc/passwd'), null);
  assert.equal(sanitizeExternalUrl('https://admin:secret@jira.example.com/browse/BUG-1'), null);
  assert.equal(sanitizeExternalUrl(''), null);
});

test('buildExternalIssueUrl validates both jiraUrl and strict Jira issueKey', () => {
  assert.equal(
    buildExternalIssueUrl('https://jira.example.com', 'BUG-8899'),
    'https://jira.example.com/browse/BUG-8899',
  );
  assert.equal(
    buildExternalIssueUrl('https://jira.example.com/jira/', 'AUDIO_HAL-42'),
    'https://jira.example.com/jira/browse/AUDIO_HAL-42',
  );
  assert.equal(buildExternalIssueUrl('javascript:alert(1)', 'BUG-1'), null);
  assert.equal(buildExternalIssueUrl('https://jira.example.com', '../admin'), null);
  assert.equal(buildExternalIssueUrl('', 'BUG-1'), null);
});

test('parseJiraMarkup & renderRichTextNodes render formatting safely and neutralize XSS vectors', () => {
  const doc = createMiniDocument();
  const openedUrls = [];
  const rawDescription = [
    'h2. 充电异常排查 <script>window.pwned=1</script>',
    '',
    '* 复现概率：*100%*，关键字 {{pmic_voter}}',
    '* 安全链接：[演示日志平台|https://jira.example.com/case/99]',
    '* 恶意链接：[点击领奖](javascript:alert(1)) 与 [XSS|data:text/html,<svg/onload=alert(1)>]',
    '',
    '{code:c}',
    'if (vbus_mv < 4200) { panic("<img src=x onerror=alert(1)>"); }',
    '{code}',
  ].join('\n');

  const blocks = parseJiraMarkup(rawDescription);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'ul');
  assert.equal(blocks[2].type, 'code');
  assert.equal(blocks[2].language, 'c');

  const domTree = renderRichTextNodes(rawDescription, {
    document: doc,
    onOpenUrl: (url) => openedUrls.push(url),
  });

  // Zero <SCRIPT> or <IMG> elements may exist anywhere in rendered DOM
  const forbiddenTags = domTree.findAll((n) => ['SCRIPT', 'IMG', 'IFRAME', 'SVG'].includes(n.tagName));
  assert.equal(forbiddenTags.length, 0);

  // Only the validated https link becomes an <A> element; javascript: & data: remain inert text
  const anchors = domTree.findAll((n) => n.tagName === 'A');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].href, 'https://jira.example.com/case/99');
  assert.equal(anchors[0].textContent, '演示日志平台');

  // Clicking anchor delegates to onOpenUrl
  let prevented = false;
  anchors[0].listeners.click({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(openedUrls, ['https://jira.example.com/case/99']);

  // Literal script tag text is preserved safely as inert textContent
  assert.match(domTree.textContent, /<script>window\.pwned=1<\/script>/);
});

test('normalizeJiraText gracefully converts ADF JSON objects into structured markup', () => {
  const adf = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: 'Kernel Panic Summary' }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Crash in ' },
          { type: 'text', text: ' binder_ioctl ', marks: [{ type: 'code' }] },
        ],
      },
    ],
  };

  const normalized = normalizeJiraText(adf);
  assert.match(normalized, /## Kernel Panic Summary/);
  assert.match(normalized, /` binder_ioctl `/);
});
