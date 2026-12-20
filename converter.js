/*
 * AO3 HTML -> EPUB converter.
 * Runs entirely in the browser. Nothing is uploaded anywhere.
 *
 * Public API (global `AO3Epub`):
 *   AO3Epub.convert(htmlString, options) -> Promise<{ bytes, filename, title, author, chapters, words, warnings }>
 *   options: { unscramble: bool, fetchImages: bool, onProgress(fraction, message) }
 */
(function (root) {
  'use strict';

  var XHTML_NS = 'http://www.w3.org/1999/xhtml';

  /* ---------- small helpers ---------- */

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Remove characters that are illegal in XML 1.0 (and lone surrogates).
  function xmlSafe(s) {
    return String(s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
      .replace(/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1');
  }

  function clean(s) { return xmlSafe(s).replace(/\s+/g, ' ').trim(); }

  function slug(s) {
    return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  }

  function safeFilename(s) {
    // Letters of any language, digits, spaces and . _ - only.
    var out = String(s).replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, ' ').trim();
    return out.slice(0, 120) || 'story';
  }

  function uuid() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }

  function hashString(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  /* ---------- de-scrambling of anti-scraper text ---------- */
  /*
   * Some authors wrap text in "reverse this visually" markers
   * (LRI + RLO ... PDF + PDI), store each run backwards, swap letters for
   * look-alikes from other alphabets, and sprinkle invisible characters in.
   * Browsers draw it correctly; e-readers often do not. This restores the
   * plain text for personal reading.
   */

  var CONFUSABLES = {};
  (function () {
    var pairs = {
      // Cyrillic lower
      'а': 'a', 'в': 'b', 'с': 'c', 'ԁ': 'd', 'е': 'e', 'һ': 'h', 'і': 'i', 'ј': 'j',
      'к': 'k', 'ӏ': 'l', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'ԛ': 'q', 'г': 'r',
      'ѕ': 's', 'т': 't', 'ц': 'u', 'ѵ': 'v', 'ԝ': 'w', 'х': 'x', 'у': 'y', 'ᴢ': 'z',
      // Cyrillic upper
      'А': 'A', 'В': 'B', 'С': 'C', 'Е': 'E', 'Н': 'H', 'І': 'I', 'Ј': 'J', 'К': 'K',
      'М': 'M', 'О': 'O', 'Р': 'P', 'Ѕ': 'S', 'Т': 'T', 'Ү': 'Y', 'У': 'Y', 'Х': 'X',
      'Ѵ': 'V', 'Ԛ': 'Q', 'Ԝ': 'W', 'Ӏ': 'I', 'Ꮓ': 'Z',
      // Greek
      'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K', 'Μ': 'M',
      'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X', 'ο': 'o', 'ν': 'v',
      'ρ': 'p', 'ι': 'i', 'α': 'a', 'υ': 'u',
      // Misc
      'ɑ': 'a', 'ɡ': 'g', 'ɩ': 'i', 'ǀ': 'l', 'ꓲ': 'I', 'օ': 'o', 'ս': 'u', 'ԍ': 'g',
      '‐': '-', '‑': '-', '‒': '-', '–': '-'
    };
    for (var k in pairs) CONFUSABLES[k] = pairs[k];
  })();

  var ZERO_WIDTH_RE = /[\u200B-\u200D\u2060-\u2064\uFEFF\u034F\u180E\u00AD]/g;
  var RUN_RE = /\u2066?\u202E([^\u202C]*?)\u202C\u2069?/g;
  var BIDI_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

  function hasScramble(s) { return s.indexOf('\u202E') !== -1; }

  function mapConfusables(s) {
    return Array.from(s).map(function (c) { return CONFUSABLES[c] || c; }).join('');
  }

  // `inScrambledChapter` is true when the surrounding chapter contains scrambled
  // text: look-alike letters outside the reversed runs are then mapped too.
  function unscrambleText(s, inScrambledChapter) {
    if (!hasScramble(s) && !inScrambledChapter) return s;
    var out = s.replace(RUN_RE, function (_, inner) {
      inner = mapConfusables(inner.replace(ZERO_WIDTH_RE, '').normalize('NFKC'));
      return Array.from(inner).reverse().join('');
    });
    out = out.replace(ZERO_WIDTH_RE, '').replace(BIDI_RE, '');
    return inScrambledChapter ? mapConfusables(out) : out;
  }

  /* ---------- parsing the AO3 HTML ---------- */

  function textOf(node) { return clean(node ? node.textContent : ''); }

  // Within a `.meta`-style container: pairs of <p>Label</p><blockquote> (Summary / Notes / End Notes ...)
  function collectLabeledBlocks(container) {
    var blocks = [];
    if (!container) return blocks;
    var kids = Array.prototype.slice.call(container.children);
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i];
      if (el.tagName === 'P' && i + 1 < kids.length && kids[i + 1].tagName === 'BLOCKQUOTE') {
        var label = textOf(el);
        if (label && label.length < 40) {
          blocks.push({ label: label, node: kids[i + 1] });
          i++;
        }
      }
    }
    return blocks;
  }

  function parseWork(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var work = {
      title: '', authors: [], meta: {}, tags: [], series: null, url: '',
      summary: null, notes: null, stats: {}, chapters: [], endNotes: [], related: null
    };

    var preface = doc.getElementById('preface');
    var h1 = preface && preface.querySelector('h1');
    work.title = textOf(h1) || textOf(doc.querySelector('title')).split(' - ')[0] || 'Untitled';

    var byline = preface && preface.querySelector('.byline');
    if (byline) {
      var as = byline.querySelectorAll('a[rel~="author"], a');
      if (as.length) {
        var seen = {};
        Array.prototype.forEach.call(as, function (a) {
          var n = textOf(a);
          if (n && !seen[n]) { seen[n] = 1; work.authors.push(n); }
        });
      } else {
        work.authors.push(textOf(byline).replace(/^by\s+/i, ''));
      }
    }
    if (!work.authors.length) work.authors.push('Anonymous');

    var link = preface && preface.querySelector('p.message a[href*="/works/"]');
    if (link) work.url = link.getAttribute('href');

    var dl = preface && preface.querySelector('dl.tags');
    if (dl) {
      var key = null;
      Array.prototype.forEach.call(dl.children, function (el) {
        if (el.tagName === 'DT') key = textOf(el).replace(/:$/, '');
        else if (el.tagName === 'DD' && key) {
          if (key === 'Stats') {
            var txt = el.textContent;
            var m;
            if ((m = /Published:\s*([\d-]+)/.exec(txt))) work.stats.published = m[1];
            if ((m = /(Completed|Updated):\s*([\d-]+)/.exec(txt))) work.stats.updated = m[2];
            if ((m = /Words:\s*([\d,]+)/.exec(txt))) work.stats.words = parseInt(m[1].replace(/,/g, ''), 10);
            if ((m = /Chapters:\s*([\d?]+)\s*\/\s*([\d?]+)/.exec(txt))) work.stats.chapters = m[1] + '/' + m[2];
          } else if (key === 'Series') {
            var sa = el.querySelector('a');
            var pm = /Part\s+(\d+)\s+of/i.exec(el.textContent);
            if (sa) work.series = { name: textOf(sa), index: pm ? parseInt(pm[1], 10) : 1 };
          } else {
            var anchors = el.querySelectorAll('a');
            var vals = anchors.length
              ? Array.prototype.map.call(anchors, textOf)
              : [textOf(el)];
            work.meta[key] = vals;
            if (/^(Fandom|Relationships|Characters|Additional Tags|Archive Warnings|Categories|Rating)s?$/i.test(key)) {
              vals.forEach(function (v) { if (v) work.tags.push(v); });
            }
          }
        }
      });
    }

    var metaBox = preface && preface.querySelector(':scope > .meta');
    var pref = collectLabeledBlocks(metaBox);
    pref.forEach(function (b) {
      if (/^summary$/i.test(b.label)) work.summary = b.node;
      else if (/^notes$/i.test(b.label)) work.notes = b.node;
    });

    // Chapters
    var container = doc.getElementById('chapters');
    if (container) {
      var cur = null;
      var kids = Array.prototype.slice.call(container.children);
      var sawGroup = kids.some(function (k) { return k.classList.contains('meta') && k.classList.contains('group'); });
      if (!sawGroup) {
        // One-shot: the whole container is the body.
        work.chapters.push({ title: work.title, summary: null, notes: null, body: container, endNotes: null, endNotesId: null, endLink: false });
      } else {
        kids.forEach(function (el) {
          if (el.classList.contains('meta') && el.classList.contains('group')) {
            cur = { title: textOf(el.querySelector('h2')) || ('Chapter ' + (work.chapters.length + 1)),
                    summary: null, notes: null, body: null, endNotes: null, endNotesId: null,
                    endLink: !!el.querySelector('.endnote-link') };
            collectLabeledBlocks(el).forEach(function (b) {
              if (/summary/i.test(b.label)) cur.summary = b.node;
              else if (/notes/i.test(b.label)) cur.notes = b.node;
            });
            work.chapters.push(cur);
          } else if (el.classList.contains('userstuff')) {
            if (!cur) { cur = { title: work.title, summary: null, notes: null, body: null, endNotes: null, endNotesId: null, endLink: false }; work.chapters.push(cur); }
            cur.body = el;
          } else if (el.classList.contains('meta') && /^endnotes/.test(el.id || '')) {
            if (cur) {
              var b = collectLabeledBlocks(el)[0];
              cur.endNotes = b ? b.node : el;
              cur.endNotesId = el.id;
            }
          }
        });
      }
    }

    // Afterword
    var after = doc.getElementById('afterword');
    if (after) {
      collectLabeledBlocks(after.querySelector('.meta')).forEach(function (b) { work.endNotes.push(b); });
      var rel = after.querySelector('dl');
      if (rel) work.related = rel;
    }
    return work;
  }

  /* ---------- node -> clean XHTML ---------- */

  var KEEP = { p: 1, br: 1, em: 1, i: 1, strong: 1, b: 1, u: 1, s: 1, sup: 1, sub: 1, small: 1,
    blockquote: 1, ul: 1, ol: 1, li: 1, hr: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
    pre: 1, code: 1, dl: 1, dt: 1, dd: 1, table: 1, thead: 1, tbody: 1, tr: 1, td: 1, th: 1,
    cite: 1, abbr: 1, div: 1, a: 1, img: 1 };
  var RENAME = { strike: 's', del: 's', ins: 'u', center: 'div', big: 'b', tt: 'code' };
  var DROP = { script: 1, style: 1, iframe: 1, object: 1, embed: 1, form: 1, input: 1, button: 1,
    video: 1, audio: 1, canvas: 1, svg: 1, noscript: 1, link: 1, meta: 1, head: 1, title: 1 };
  var VOID = { br: 1, hr: 1, img: 1 };

  function styleFlags(el) {
    var st = (el.getAttribute && el.getAttribute('style') || '').toLowerCase();
    return {
      italic: /font-style\s*:\s*italic/.test(st),
      bold: /font-weight\s*:\s*(bold|[6-9]00)/.test(st),
      under: /text-decoration[^;]*underline/.test(st),
      strike: /text-decoration[^;]*line-through/.test(st),
      center: /text-align\s*:\s*center/.test(st),
      right: /text-align\s*:\s*right/.test(st)
    };
  }

  function isBlank(el) {
    // <p> </p>, <p>&nbsp;</p>, <p><br></p>
    if (el.tagName !== 'P') return false;
    if (el.querySelector('img')) return false;
    return !el.textContent.replace(/[\s\u00A0\u200B-\u200D\u2060\uFEFF]/g, '');
  }

  function Serializer(ctx) { this.ctx = ctx; }

  Serializer.prototype.children = function (node, listCtx) {
    var out = [], kids = Array.prototype.slice.call(node.childNodes), i = 0;
    while (i < kids.length) {
      var k = kids[i];
      // collapse runs of blank paragraphs
      if (k.nodeType === 1 && isBlank(k)) {
        var n = 0;
        while (i < kids.length && (isBlank(kids[i]) || (kids[i].nodeType === 3 && !kids[i].nodeValue.trim()))) {
          if (kids[i].nodeType === 1) n++;
          i++;
        }
        if (n >= 3) out.push('<p class="gap">&#160;</p>');
        continue;
      }
      out.push(this.node(k, listCtx));
      i++;
    }
    return out.join('');
  };

  Serializer.prototype.node = function (n, listCtx) {
    var ctx = this.ctx;
    if (n.nodeType === 3) {
      var t = n.nodeValue;
      if (ctx.unscramble) t = unscrambleText(t, ctx.chapterScrambled);
      return esc(xmlSafe(t));
    }
    if (n.nodeType !== 1) return '';
    var tag = n.tagName.toLowerCase();
    if (DROP[tag]) return '';

    var f = styleFlags(n);

    if (tag === 'img') return this.img(n);
    if (tag === 'a') return this.anchor(n);

    var name = RENAME[tag] || tag;
    var inner = this.children(n, listCtx);
    var cls = '';

    if (tag === 'center') cls = ' class="center"';
    else if ((f.center || (n.getAttribute && /^center$/i.test(n.getAttribute('align') || ''))) && /^(p|div|h\d|blockquote)$/.test(name)) cls = ' class="center"';
    else if (f.right && /^(p|div|h\d|blockquote)$/.test(name)) cls = ' class="right"';

    if (!KEEP[name]) {
      // unwrap, but honour inline style hints
      return this.wrapStyle(inner, f);
    }
    if (VOID[name]) return '<' + name + cls + '/>';
    if (/^(td|th)$/.test(name)) {
      var cs = n.getAttribute('colspan'), rs = n.getAttribute('rowspan');
      return '<' + name + (cs ? ' colspan="' + esc(cs) + '"' : '') + (rs ? ' rowspan="' + esc(rs) + '"' : '') + '>' + inner + '</' + name + '>';
    }
    if (name === 'p' && !inner.trim()) return '';
    if (name === 'ul' || name === 'ol' || name === 'dl') {
      // Lists may only hold <li> (or <dt>/<dd>); wrap anything else so the book stays valid.
      var wrapTag = name === 'dl' ? 'dd' : 'li';
      var okRe = name === 'dl' ? /^(dt|dd)$/ : /^li$/;
      var parts = [];
      Array.prototype.forEach.call(n.childNodes, function (k) {
        if (k.nodeType === 3 && !k.nodeValue.trim()) return;
        var kt = k.nodeType === 1 ? (RENAME[k.tagName.toLowerCase()] || k.tagName.toLowerCase()) : '';
        var html = this.node(k);
        if (!html) return;
        parts.push(okRe.test(kt) ? html : '<' + wrapTag + '>' + html + '</' + wrapTag + '>');
      }, this);
      return parts.length ? '<' + name + '>' + parts.join('') + '</' + name + '>' : '';
    }
    if (name === 'li' || name === 'dd' || name === 'dt') {
      return '<' + name + '>' + inner + '</' + name + '>';
    }
    return this.wrapStyle('<' + name + cls + '>' + inner + '</' + name + '>', f, name);
  };

  Serializer.prototype.wrapStyle = function (html, f, name) {
    if (!html) return html;
    if (f.italic && name !== 'i' && name !== 'em') html = '<i>' + html + '</i>';
    if (f.bold && name !== 'b' && name !== 'strong') html = '<b>' + html + '</b>';
    if (f.under && name !== 'u') html = '<u>' + html + '</u>';
    if (f.strike && name !== 's') html = '<s>' + html + '</s>';
    return html;
  };

  Serializer.prototype.anchor = function (a) {
    var ctx = this.ctx;
    var href = (a.getAttribute('href') || '').trim();
    var inner = this.children(a);
    if (!inner) return '';
    if (!href || /^javascript:/i.test(href)) return inner;
    if (href === '#endnotes') return '<a href="' + ctx.afterwordHref + '#endnotes">' + inner + '</a>';
    if (href.charAt(0) === '#') {
      return ctx.localIds && ctx.localIds[href.slice(1)] ? '<a href="' + esc(href) + '">' + inner + '</a>' : inner;
    }
    if (/^(https?:|mailto:)/i.test(href)) return '<a href="' + esc(xmlSafe(href)) + '">' + inner + '</a>';
    return inner;
  };

  Serializer.prototype.img = function (img) {
    var ctx = this.ctx;
    var src = (img.getAttribute('src') || '').trim();
    var alt = clean(img.getAttribute('alt') || '');
    if (!src) return '';
    var entry = ctx.images[src];
    if (entry && entry.href) {
      return '<img src="' + esc(entry.href) + '" alt="' + esc(alt || 'Illustration') + '"/>';
    }
    // Could not embed: leave a visible, tappable link instead.
    ctx.missingImages++;
    if (/^https?:/i.test(src)) {
      return '<span class="noimg">[Illustration: <a href="' + esc(xmlSafe(src)) + '">open image online</a>]</span>';
    }
    return '<span class="noimg">[Illustration]</span>';
  };

  /* ---------- images ---------- */

  function collectImageUrls(work) {
    var urls = [], seen = {};
    function scan(node) {
      if (!node) return;
      Array.prototype.forEach.call(node.querySelectorAll ? node.querySelectorAll('img') : [], function (im) {
        var s = (im.getAttribute('src') || '').trim();
        if (/^https?:/i.test(s) && !seen[s]) { seen[s] = 1; urls.push(s); }
      });
    }
    work.chapters.forEach(function (c) { scan(c.summary); scan(c.notes); scan(c.body); scan(c.endNotes); });
    scan(work.summary); scan(work.notes);
    work.endNotes.forEach(function (b) { scan(b.node); });
    return urls;
  }

  function extFor(type, url) {
    if (/png/.test(type)) return 'png';
    if (/gif/.test(type)) return 'gif';
    if (/webp/.test(type)) return 'webp';
    if (/svg/.test(type)) return 'svg';
    if (/jpe?g/.test(type)) return 'jpg';
    var m = /\.(png|gif|jpe?g|webp)(?:[?#]|$)/i.exec(url);
    return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
  }

  var MEDIA = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

  async function fetchImages(urls, ctx, progress) {
    var n = 0, done = 0;
    var queue = urls.slice();
    async function worker() {
      while (queue.length) {
        var url = queue.shift();
        try {
          var ctl = new AbortController();
          var timer = setTimeout(function () { ctl.abort(); }, 15000);
          var res = await fetch(url, { mode: 'cors', signal: ctl.signal, referrerPolicy: 'no-referrer' });
          clearTimeout(timer);
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          if (type && !/^image\//.test(type)) throw new Error('not an image');
          var buf = new Uint8Array(await res.arrayBuffer());
          if (!buf.length) throw new Error('empty');
          var ext = extFor(type, url);
          if (!MEDIA[ext]) throw new Error('unsupported type');
          n++;
          var name = 'img' + String(n).padStart(3, '0') + '.' + ext;
          ctx.images[url] = { href: 'images/' + name, name: name, type: MEDIA[ext], bytes: buf };
        } catch (e) { /* leave unembedded */ }
        done++;
        if (progress) progress(done / urls.length);
      }
    }
    var workers = [];
    for (var i = 0; i < Math.min(4, urls.length); i++) workers.push(worker());
    await Promise.all(workers);
  }

  /* ---------- cover ---------- */

  function makeCover(title, author, fandom) {
    try {
      if (typeof document === 'undefined') return Promise.resolve(null);
      var W = 1200, H = 1800;
      var c = document.createElement('canvas');
      c.width = W; c.height = H;
      var g = c.getContext('2d');
      if (!g) return Promise.resolve(null);
      var h = hashString(title + author) % 360;
      var grad = g.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, 'hsl(' + h + ', 38%, 14%)');
      grad.addColorStop(1, 'hsl(' + ((h + 40) % 360) + ', 45%, 28%)');
      g.fillStyle = grad; g.fillRect(0, 0, W, H);
      g.strokeStyle = 'rgba(232,233,235,0.55)'; g.lineWidth = 4;
      g.strokeRect(70, 70, W - 140, H - 140);
      g.fillStyle = '#E8E9EB'; g.textAlign = 'center'; g.textBaseline = 'middle';

      function wrap(text, font, maxW) {
        g.font = font;
        var words = text.split(/\s+/), lines = [], line = '';
        words.forEach(function (w) {
          var t = line ? line + ' ' + w : w;
          if (g.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
        });
        if (line) lines.push(line);
        return lines;
      }
      var size = 112, lines;
      for (; size >= 52; size -= 6) {
        lines = wrap(title, '700 ' + size + 'px Georgia, "Times New Roman", serif', W - 300);
        if (lines.length <= 6) break;
      }
      var lh = size * 1.18, y0 = 760 - ((lines.length - 1) * lh) / 2;
      g.font = '700 ' + size + 'px Georgia, "Times New Roman", serif';
      lines.forEach(function (l, i) { g.fillText(l, W / 2, y0 + i * lh); });

      g.fillStyle = 'rgba(232,233,235,0.6)';
      g.fillRect(W / 2 - 90, 1150, 180, 3);
      g.fillStyle = '#E8E9EB';
      var al = wrap(author, '500 64px Georgia, serif', W - 300);
      g.font = '500 64px Georgia, serif';
      al.forEach(function (l, i) { g.fillText(l, W / 2, 1260 + i * 80); });

      if (fandom) {
        g.fillStyle = 'rgba(232,233,235,0.7)';
        g.font = '400 40px Georgia, serif';
        g.fillText(fandom.length > 60 ? fandom.slice(0, 57) + '...' : fandom, W / 2, H - 150);
      }
      return new Promise(function (resolve) {
        c.toBlob(function (b) {
          if (!b) return resolve(null);
          b.arrayBuffer().then(function (ab) { resolve(new Uint8Array(ab)); });
        }, 'image/jpeg', 0.88);
      });
    } catch (e) { return Promise.resolve(null); }
  }

  /* ---------- assembling the EPUB ---------- */

  var CSS = [
    'body { margin: 0 5%; line-height: 1.45; }',
    'h1, h2, h3 { text-align: center; line-height: 1.25; page-break-after: avoid; }',
    'h1 { font-size: 1.6em; margin: 2em 0 .3em; }',
    'h2 { font-size: 1.3em; margin: 1.2em 0 1em; }',
    'h3 { font-size: 1.05em; margin: 1.2em 0 .4em; }',
    'p { margin: 0 0 .8em; text-align: left; }',
    'p.gap { margin: .2em 0; line-height: 1; }',
    '.center { text-align: center; }',
    '.right { text-align: right; }',
    '.byline { text-align: center; font-style: italic; margin-bottom: 1.5em; }',
    'blockquote { margin: .8em 1.2em; }',
    '.note { border-left: 3px solid #999; padding: .1em 0 .1em .8em; margin: 1em 0; font-size: .95em; }',
    '.note .label { font-weight: bold; margin-bottom: .3em; }',
    '.endnote-link { font-size: .85em; margin: .5em 0 1.2em; }',
    'dl.tags dt { font-weight: bold; margin-top: .6em; }',
    'dl.tags dd { margin: 0 0 0 1em; }',
    'img { max-width: 100%; height: auto; }',
    '.noimg { font-style: italic; font-size: .9em; }',
    '.cover { text-align: center; margin: 0; padding: 0; }',
    '.cover img { max-height: 100%; }',
    'hr { margin: 1.5em 25%; }'
  ].join('\n');

  function xhtml(title, body, extraCls) {
    return '<?xml version="1.0" encoding="utf-8"?>\n' +
      '<!DOCTYPE html>\n' +
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">\n' +
      '<head><meta charset="utf-8"/><title>' + esc(title) + '</title>' +
      '<link rel="stylesheet" type="text/css" href="style.css"/></head>\n' +
      '<body' + (extraCls ? ' class="' + extraCls + '"' : '') + '>\n' + body + '\n</body>\n</html>\n';
  }

  function langCode(work) {
    var l = (work.meta.Language && work.meta.Language[0] || 'English').toLowerCase();
    var map = { english: 'en', español: 'es', spanish: 'es', français: 'fr', french: 'fr', deutsch: 'de', german: 'de',
      'português brasileiro': 'pt-BR', português: 'pt', portuguese: 'pt', русский: 'ru', russian: 'ru', italiano: 'it',
      italian: 'it', '中文-普通话 國語': 'zh', 日本語: 'ja', japanese: 'ja', 한국어: 'ko', korean: 'ko' };
    return map[l] || 'en';
  }

  function noteBlock(label, node, ser, id, linkHtml) {
    if (!node) return '';
    var inner = ser.children(node);
    if (!inner.trim()) return '';
    return '<div class="note"' + (id ? ' id="' + esc(id) + '"' : '') + '><div class="label">' + esc(label) + '</div>' + inner + (linkHtml || '') + '</div>';
  }

  async function convert(html, options) {
    options = options || {};
    var progress = options.onProgress || function () {};
    var unscramble = options.unscramble !== false;
    var warnings = [];

    progress(0.02, 'Reading the file');
    var work = parseWork(html);
    if (!work.chapters.length || !work.chapters.some(function (c) { return c.body; })) {
      throw new Error("This doesn't look like an AO3 HTML download (no chapters found).");
    }
    if (unscramble && hasScramble(html)) warnings.push('Scrambled text was found and restored to plain text.');

    var author = work.authors.join(', ');
    var ctx = { unscramble: unscramble, images: {}, missingImages: 0, afterwordHref: 'afterword.xhtml', localIds: {} };
    Array.prototype.forEach.call(work.chapters, function (c) { if (c.endNotesId) ctx.localIds[c.endNotesId] = 1; });

    // Images
    var imgUrls = collectImageUrls(work);
    if (imgUrls.length && options.fetchImages !== false) {
      progress(0.08, 'Fetching ' + imgUrls.length + ' illustration' + (imgUrls.length === 1 ? '' : 's'));
      await fetchImages(imgUrls, ctx, function (f) { progress(0.08 + f * 0.12, 'Fetching illustrations'); });
    }

    var ser = new Serializer(ctx);
    var files = [];       // {name, data, mediaType, id, props, spine}
    var navItems = [];
    var totalWords = 0;

    // Cover
    var fandom = (work.meta.Fandom || [])[0] || '';
    progress(0.2, 'Making a cover');
    var coverBytes = await makeCover(work.title, author, fandom);

    // Title page
    var tp = [];
    tp.push('<h1>' + esc(work.title) + '</h1>');
    tp.push('<p class="byline">by ' + esc(author) + '</p>');
    var dl = [];
    ['Rating', 'Archive Warnings', 'Categories', 'Fandom', 'Relationships', 'Characters', 'Additional Tags', 'Language'].forEach(function (k) {
      if (work.meta[k] && work.meta[k].length) dl.push('<dt>' + esc(k) + '</dt><dd>' + esc(work.meta[k].join(', ')) + '</dd>');
    });
    if (work.series) dl.push('<dt>Series</dt><dd>Part ' + work.series.index + ' of ' + esc(work.series.name) + '</dd>');
    var st = [];
    if (work.stats.published) st.push('Published ' + work.stats.published);
    if (work.stats.updated) st.push((/^(\d+)\/\1$/.test(work.stats.chapters || '') ? 'Completed ' : 'Updated ') + work.stats.updated);
    if (work.stats.words) st.push(work.stats.words.toLocaleString('en-US') + ' words');
    if (work.stats.chapters) st.push(work.stats.chapters + ' chapters');
    if (st.length) dl.push('<dt>Stats</dt><dd>' + esc(st.join(' · ')) + '</dd>');
    if (dl.length) tp.push('<dl class="tags">' + dl.join('') + '</dl>');
    var preLink = work.notes && /end of the work/i.test(work.notes.parentNode ? work.notes.parentNode.textContent : '')
      ? '<div class="endnote-link">See the <a href="afterword.xhtml#endnotes">end notes</a> for more.</div>' : '';
    tp.push(noteBlock('Summary', work.summary, ser));
    tp.push(noteBlock('Notes', work.notes, ser, null, preLink));
    if (work.url) tp.push('<p class="center"><small>Originally posted on the Archive of Our Own: <a href="' + esc(work.url) + '">' + esc(work.url) + '</a></small></p>');
    files.push({ name: 'title.xhtml', id: 'title', mediaType: 'application/xhtml+xml', spine: true,
      data: xhtml(work.title, tp.join('\n')) });
    navItems.push({ href: 'title.xhtml', label: 'Title Page' });

    // Chapters
    var nCh = work.chapters.length;
    for (var i = 0; i < nCh; i++) {
      var c = work.chapters[i];
      var parts = [];
      ctx.chapterScrambled = !!(c.body && hasScramble(c.body.textContent));
      parts.push('<h2>' + esc(unscramble ? unscrambleText(c.title) : c.title) + '</h2>');
      parts.push(noteBlock('Chapter Summary', c.summary, ser));
      var nlink = c.endNotesId ? '<div class="endnote-link"><a href="#' + esc(c.endNotesId) + '">See the end of the chapter for more notes</a></div>' : '';
      parts.push(noteBlock('Chapter Notes', c.notes, ser, null, nlink));
      if (c.body) {
        parts.push(ser.children(c.body));
        totalWords += (c.body.textContent.match(/\S+/g) || []).length;
      }
      if (c.endNotes) parts.push(noteBlock('Chapter End Notes', c.endNotes, ser, c.endNotesId));
      var fname = 'chapter' + String(i + 1).padStart(3, '0') + '.xhtml';
      files.push({ name: fname, id: 'ch' + (i + 1), mediaType: 'application/xhtml+xml', spine: true,
        data: xhtml(c.title, parts.join('\n')) });
      navItems.push({ href: fname, label: unscramble ? unscrambleText(c.title) : c.title });
      if (i % 5 === 0) progress(0.22 + 0.6 * (i / nCh), 'Chapter ' + (i + 1) + ' of ' + nCh);
      if (i % 10 === 9) await new Promise(function (r) { setTimeout(r, 0); }); // keep the page responsive
    }

    // Afterword
    ctx.chapterScrambled = false;
    var aw = [];
    aw.push('<h2 id="endnotes">End Notes</h2>');
    work.endNotes.forEach(function (b) { aw.push(noteBlock(b.label, b.node, ser)); });
    if (work.related) {
      var rel = ser.node(work.related);
      if (rel.trim()) aw.push('<div class="note"><div class="label">Related works</div>' + rel + '</div>');
    }
    if (work.endNotes.length || work.related) {
      files.push({ name: 'afterword.xhtml', id: 'afterword', mediaType: 'application/xhtml+xml', spine: true,
        data: xhtml('End Notes', aw.join('\n')) });
      navItems.push({ href: 'afterword.xhtml', label: 'End Notes' });
    } else {
      // keep links from the title page valid
      files.push({ name: 'afterword.xhtml', id: 'afterword', mediaType: 'application/xhtml+xml', spine: true,
        data: xhtml('End Notes', '<h2 id="endnotes">End Notes</h2><p class="center">Originally posted on the Archive of Our Own.</p>') });
    }

    if (ctx.missingImages) warnings.push(ctx.missingImages + ' illustration' + (ctx.missingImages === 1 ? '' : 's') + " couldn't be embedded; a link to the online image was left in its place.");

    // Cover page + images
    var haveCover = !!coverBytes;
    if (haveCover) {
      files.unshift({ name: 'cover.xhtml', id: 'cover', mediaType: 'application/xhtml+xml', spine: true,
        data: xhtml('Cover', '<div class="cover"><img src="images/cover.jpg" alt="Cover"/></div>', 'cover') });
      files.push({ name: 'images/cover.jpg', id: 'cover-image', mediaType: 'image/jpeg', props: 'cover-image', bin: coverBytes });
    }
    Object.keys(ctx.images).forEach(function (u, i2) {
      var im = ctx.images[u];
      files.push({ name: im.href, id: 'img' + (i2 + 1), mediaType: im.type, bin: im.bytes });
    });

    progress(0.85, 'Packing the EPUB');
    var id = 'urn:uuid:' + uuid();
    var modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    var lang = langCode(work);

    // nav.xhtml
    var navHtml = '<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>' +
      navItems.map(function (n) { return '<li><a href="' + esc(n.href) + '">' + esc(n.label) + '</a></li>'; }).join('') +
      '</ol></nav>' +
      '<nav epub:type="landmarks" hidden="hidden"><ol>' +
      (haveCover ? '<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>' : '') +
      '<li><a epub:type="bodymatter" href="' + (navItems[1] ? navItems[1].href : 'title.xhtml') + '">Start of story</a></li></ol></nav>';

    // toc.ncx (older Kindle firmware and apps)
    var ncx = '<?xml version="1.0" encoding="utf-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n<head>' +
      '<meta name="dtb:uid" content="' + esc(id) + '"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>\n' +
      '<docTitle><text>' + esc(work.title) + '</text></docTitle><navMap>' +
      navItems.map(function (n, k) {
        return '<navPoint id="np' + (k + 1) + '" playOrder="' + (k + 1) + '"><navLabel><text>' + esc(n.label) + '</text></navLabel><content src="' + esc(n.href) + '"/></navPoint>';
      }).join('') + '</navMap></ncx>\n';

    // content.opf
    var plainSummary = work.summary ? clean(work.summary.textContent) : '';
    var opf = ['<?xml version="1.0" encoding="utf-8"?>',
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="' + lang + '">',
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
      '<dc:identifier id="bookid">' + esc(id) + '</dc:identifier>',
      '<dc:title>' + esc(work.title) + '</dc:title>',
      work.authors.map(function (a) { return '<dc:creator>' + esc(a) + '</dc:creator>'; }).join(''),
      '<dc:language>' + lang + '</dc:language>',
      plainSummary ? '<dc:description>' + esc(plainSummary.slice(0, 2000)) + '</dc:description>' : '',
      '<dc:publisher>Archive of Our Own</dc:publisher>',
      work.url ? '<dc:source>' + esc(work.url) + '</dc:source>' : '',
      (work.meta.Fandom || []).concat(work.tags).filter(function (v, k, a) { return a.indexOf(v) === k; }).slice(0, 60)
        .map(function (t) { return '<dc:subject>' + esc(t) + '</dc:subject>'; }).join(''),
      '<meta property="dcterms:modified">' + modified + '</meta>',
      work.series ? '<meta property="belongs-to-collection" id="series">' + esc(work.series.name) + '</meta>' +
        '<meta refines="#series" property="collection-type">series</meta>' +
        '<meta refines="#series" property="group-position">' + work.series.index + '</meta>' +
        '<meta name="calibre:series" content="' + esc(work.series.name) + '"/>' +
        '<meta name="calibre:series_index" content="' + work.series.index + '"/>' : '',
      haveCover ? '<meta name="cover" content="cover-image"/>' : '',
      '</metadata>', '<manifest>',
      '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
      '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
      '<item id="css" href="style.css" media-type="text/css"/>'];
    files.forEach(function (f) {
      opf.push('<item id="' + f.id + '" href="' + esc(f.name) + '" media-type="' + f.mediaType + '"' + (f.props ? ' properties="' + f.props + '"' : '') + '/>');
    });
    opf.push('</manifest>', '<spine toc="ncx">');
    files.filter(function (f) { return f.spine; }).forEach(function (f) { opf.push('<itemref idref="' + f.id + '"' + (f.id === 'cover' ? ' linear="no"' : '') + '/>'); });
    opf.push('</spine>');
    if (haveCover) opf.push('<guide><reference type="cover" title="Cover" href="cover.xhtml"/></guide>');
    opf.push('</package>');

    var zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml',
      '<?xml version="1.0" encoding="utf-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>' +
      '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    zip.file('OEBPS/content.opf', opf.join('\n'));
    zip.file('OEBPS/nav.xhtml', xhtml('Contents', navHtml));
    zip.file('OEBPS/toc.ncx', ncx);
    zip.file('OEBPS/style.css', CSS);
    files.forEach(function (f) { zip.file('OEBPS/' + f.name, f.bin || f.data); });

    var bytes = await zip.generateAsync({
      type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 }, mimeType: 'application/epub+zip'
    }, function (m) { progress(0.85 + (m.percent / 100) * 0.14, 'Packing the EPUB'); });

    progress(1, 'Done');
    return {
      bytes: bytes,
      filename: safeFilename(work.title + ' - ' + author) + '.epub',
      title: work.title, author: author, chapters: nCh,
      words: work.stats.words || totalWords, warnings: warnings,
      images: Object.keys(ctx.images).length, imagesMissing: ctx.missingImages
    };
  }

  root.AO3Epub = { convert: convert, _unscrambleText: unscrambleText, _parseWork: parseWork };
})(typeof window !== 'undefined' ? window : globalThis);
