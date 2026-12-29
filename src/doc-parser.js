/* 简聊本地文档解析：只读新版 Word（.docx）与新版 Excel（.xlsx）。
   在手机 / 电脑本地把文件里的文字和表格提取出来，不联网、不上传原文件。
   依赖同目录的 fflate.min.js（只负责解开文件里的压缩包，不做别的）。 */
(function (global) {
  'use strict';

  var ZIP_ENTRY_LIMIT = 40 * 1024 * 1024;
  var ZIP_TOTAL_LIMIT = 80 * 1024 * 1024;
  var ZIP_MAX_ENTRIES = 60;
  var XLSX_MAX_ROWS = 1000;
  var XLSX_MAX_COLS = 60;
  var XLSX_MAX_SHEETS = 20;
  var CELL_MAX_CHARS = 2000;

  function fail(message) { throw new Error(message); }

  function getFFlate() {
    if (!global.fflate || typeof global.fflate.unzipSync !== 'function') {
      fail('文档解析组件没加载，请重新打开简聊再试');
    }
    return global.fflate;
  }

  function unzipSelected(bytes, matcher) {
    var fflate = getFFlate();
    var total = 0;
    var count = 0;
    var files;
    try {
      files = fflate.unzipSync(bytes, {
        filter: function (file) {
          var name = String((file && file.name) || '').replace(/\\/g, '/');
          if (!matcher(name)) return false;
          count++;
          if (count > ZIP_MAX_ENTRIES) fail('文件内容太复杂，包含太多部件，暂时读不了');
          var sz = Number(file.originalSize != null ? file.originalSize : file.size) || 0;
          if (sz > ZIP_ENTRY_LIMIT) fail('文件内容太大，暂时读不了');
          total += sz;
          if (total > ZIP_TOTAL_LIMIT) fail('文件内容太大，暂时读不了');
          return true;
        }
      });
    } catch (e) {
      if (e && e.message && e.message.indexOf('文件内容') === 0) throw e;
      fail('文件打不开：可能已损坏、带密码，或者不是真正的新版 Word / Excel 文件');
    }
    return files || {};
  }

  function findEntry(files, path) {
    if (files[path]) return files[path];
    var lower = path.toLowerCase();
    var keys = Object.keys(files);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) return files[keys[i]];
    }
    return null;
  }

  function readEntryText(files, path) {
    var data = findEntry(files, path);
    if (!data) return null;
    try {
      return global.fflate.strFromU8(data);
    } catch (e) {
      try { return new TextDecoder('utf-8').decode(data); } catch (e2) { return null; }
    }
  }

  function parseXml(text, label) {
    if (!text) fail(label + '内容损坏，读不出来');
    var doc = null;
    try {
      doc = new global.DOMParser().parseFromString(text, 'application/xml');
    } catch (e) {
      fail(label + '内容损坏，读不出来');
    }
    if (!doc || !doc.documentElement) fail(label + '内容损坏，读不出来');
    var errs = [];
    try { errs = Array.from(doc.getElementsByTagName('parsererror')); } catch (e) { errs = []; }
    if (!errs.length) {
      try { errs = Array.from(doc.getElementsByTagNameNS('*', 'parsererror')); } catch (e) { errs = []; }
    }
    if (errs.length) fail(label + '内容损坏，读不出来');
    return doc;
  }

  function local(node) {
    return node && (node.localName || String(node.nodeName || '').replace(/^.*:/, ''));
  }

  function childElements(node) {
    var out = [];
    if (!node) return out;
    for (var ch = node.firstChild; ch; ch = ch.nextSibling) {
      if (ch.nodeType === 1) out.push(ch);
    }
    return out;
  }

  function childrenByLocal(node, name) {
    var out = [];
    if (!node) return out;
    var list = childElements(node);
    for (var i = 0; i < list.length; i++) {
      if (local(list[i]) === name) out.push(list[i]);
    }
    return out;
  }

  function firstChildByLocal(node, name) {
    if (!node) return null;
    for (var ch = node.firstChild; ch; ch = ch.nextSibling) {
      if (ch.nodeType === 1 && local(ch) === name) return ch;
    }
    return null;
  }

  function byLocal(root, name) {
    if (!root) return [];
    var out = [];
    if (typeof root.getElementsByTagNameNS === 'function') {
      try {
        var list = root.getElementsByTagNameNS('*', name);
        if (list && list.length) {
          for (var i = 0; i < list.length; i++) out.push(list[i]);
          return out;
        }
      } catch (e) { out = []; }
    }
    (function walk(node) {
      for (var ch = node.firstChild; ch; ch = ch.nextSibling) {
        if (ch.nodeType !== 1) continue;
        if (local(ch) === name) out.push(ch);
        walk(ch);
      }
    })(root);
    return out;
  }

  function collectRunsText(root) {
    var out = '';
    (function walk(node) {
      for (var ch = node.firstChild; ch; ch = ch.nextSibling) {
        if (ch.nodeType !== 1) continue;
        var ln = local(ch);
        if (ln === 'rPh' || ln === 'phoneticPr') continue;
        if (ln === 't') { out += ch.textContent || ''; continue; }
        walk(ch);
      }
    })(root);
    return out;
  }

  function makeSink(maxChars) {
    var limit = Math.max(1, Number(maxChars) || 60000);
    var parts = [];
    var chars = 0;
    var truncated = false;
    return {
      push: function (text) {
        if (!text || truncated) return;
        var s = String(text).replace(/\r\n?/g, '\n');
        if (!s.trim()) return;
        var sep = parts.length ? 1 : 0;
        if (chars + sep + s.length > limit) {
          var room = limit - chars - sep;
          if (room > 0) parts.push(s.slice(0, room));
          chars = limit;
          truncated = true;
          return;
        }
        parts.push(s);
        chars += sep + s.length;
      },
      isFull: function () { return truncated; },
      markTruncated: function () { truncated = true; },
      result: function () { return { text: parts.join('\n'), truncated: truncated }; }
    };
  }

  // ---------------- 新版 Word（.docx） ----------------

  function docxParagraphText(p) {
    var out = '';
    var isList = false;
    (function walk(node) {
      for (var ch = node.firstChild; ch; ch = ch.nextSibling) {
        if (ch.nodeType !== 1) continue;
        var ln = local(ch);
        if (ln === 'pPr') {
          if (byLocal(ch, 'numPr').length) isList = true;
          continue;
        }
        if (ln === 'del' || ln === 'moveFrom' || ln === 'instrText' || ln === 'delText' ||
            ln === 'drawing' || ln === 'pict' || ln === 'object' || ln === 'p' || ln === 'tbl' || ln === 'sectPr') {
          continue;
        }
        if (ln === 't') { out += ch.textContent || ''; continue; }
        if (ln === 'tab') { out += '\t'; continue; }
        if (ln === 'br' || ln === 'cr') { out += '\n'; continue; }
        if (ln === 'noBreakHyphen') { out += '-'; continue; }
        if (ln === 'softHyphen') continue;
        walk(ch);
      }
    })(p);
    out = out.replace(/[ \t]+$/gm, '');
    if (isList && out.trim()) out = '• ' + out;
    return out;
  }

  function docxTableText(tbl) {
    var rows = [];
    function cellText(tc) {
      var parts = [];
      (function walk(node) {
        for (var ch = node.firstChild; ch; ch = ch.nextSibling) {
          if (ch.nodeType !== 1) continue;
          var ln = local(ch);
          if (ln === 'p') {
            var t = docxParagraphText(ch).replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
            if (t) parts.push(t);
            continue;
          }
          if (ln === 'tbl') {
            var inner = docxTableText(ch);
            if (inner) parts.push(inner.replace(/\n/g, ' / '));
            continue;
          }
          if (ln === 'tcPr' || ln === 'trPr' || ln === 'sectPr') continue;
          walk(ch);
        }
      })(tc);
      return parts.join(' ').replace(/\|/g, '｜').replace(/\s+/g, ' ').trim();
    }
    function collectRows(container) {
      var kids = childElements(container);
      for (var i = 0; i < kids.length; i++) {
        var ch = kids[i];
        var ln = local(ch);
        if (ln === 'tr') {
          var cells = childrenByLocal(ch, 'tc').map(cellText);
          while (cells.length && !cells[cells.length - 1]) cells.pop();
          if (cells.some(Boolean)) rows.push(cells.join(' | '));
        } else if (ln === 'sdt' || ln === 'sdtContent' || ln === 'customXml') {
          collectRows(ch);
        }
      }
    }
    collectRows(tbl);
    return rows.join('\n');
  }

  function extractDocx(bytes, maxChars) {
    var files = unzipSelected(bytes, function (name) {
      return name.toLowerCase() === 'word/document.xml';
    });
    var xml = readEntryText(files, 'word/document.xml');
    if (!xml) fail('这不是有效的 Word 文档（缺少正文内容）');
    var doc = parseXml(xml, 'Word 文档');
    var body = byLocal(doc, 'body')[0] || doc.documentElement;
    var sink = makeSink(maxChars);
    var paragraphs = 0;
    var tables = 0;

    function walkBody(node) {
      if (sink.isFull()) return;
      var kids = childElements(node);
      for (var i = 0; i < kids.length; i++) {
        if (sink.isFull()) return;
        var ch = kids[i];
        var ln = local(ch);
        if (ln === 'p') {
          paragraphs++;
          sink.push(docxParagraphText(ch));
        } else if (ln === 'tbl') {
          tables++;
          sink.push(docxTableText(ch));
        } else if (ln === 'sectPr' || ln === 'sdtPr' || ln === 'bookmarkStart' || ln === 'bookmarkEnd') {
          continue;
        } else {
          walkBody(ch);
        }
      }
    }
    walkBody(body);
    var res = sink.result();
    if (!res.text.trim()) fail('这个 Word 文档里没有读到文字（可能是空文档，或者内容全是图片）');
    return {
      format: 'docx',
      text: res.text.trim(),
      truncated: res.truncated,
      meta: { paragraphs: paragraphs, tables: tables }
    };
  }

  // ---------------- 新版 Excel（.xlsx） ----------------

  function resolveZipPath(baseDir, target) {
    var t = String(target || '').replace(/\\/g, '/');
    var parts = t.charAt(0) === '/' ? t.slice(1).split('/') : (baseDir ? baseDir.split('/') : []).concat(t.split('/'));
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p || p === '.') continue;
      if (p === '..') out.pop();
      else out.push(p);
    }
    return out.join('/');
  }

  function parseRelationships(xml) {
    var map = {};
    if (!xml) return map;
    var doc = parseXml(xml, 'Excel 表格');
    var rels = byLocal(doc, 'Relationship');
    rels.forEach(function (el) {
      var id = el.getAttribute('Id') || el.getAttribute('id') || '';
      if (!id) return;
      map[id] = {
        target: el.getAttribute('Target') || el.getAttribute('target') || '',
        type: el.getAttribute('Type') || el.getAttribute('type') || ''
      };
    });
    return map;
  }

  function relationIdOfSheet(el) {
    var attrs = el && el.attributes ? Array.from(el.attributes) : [];
    for (var i = 0; i < attrs.length; i++) {
      var a = attrs[i];
      if (a.localName === 'id' && (a.prefix === 'r' || String(a.name || '').indexOf(':id') >= 0)) return a.value || '';
    }
    return el.getAttribute('r:id') || el.getAttribute('id') || '';
  }

  function dateFormatKind(id, code) {
    if (Number.isFinite(id)) {
      if (id >= 14 && id <= 17) return { timeOnly: false };
      if (id >= 18 && id <= 22) return { timeOnly: true };
      if (id >= 27 && id <= 36) return { timeOnly: false };
      if (id === 45 || id === 46 || id === 47) return { timeOnly: true };
      if (id >= 50 && id <= 58) return { timeOnly: false };
    }
    if (!code) return null;
    var clean = String(code)
      .replace(/"[^"]*"/g, '')
      .replace(/\\./g, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/_.|\*./g, '');
    var lower = clean.toLowerCase();
    if (!/[ymdhs]/.test(lower)) return null;
    var hasDate = /[yd]/.test(lower) || (/m/.test(lower) && /[\/\-年月日]/.test(clean));
    var hasTime = /[hs]/.test(lower);
    if (!hasDate && !hasTime) return null;
    if (hasTime && !hasDate) return { timeOnly: true };
    return { timeOnly: false };
  }

  function parseStyles(xml) {
    var out = { dateFmt: [] };
    if (!xml) return out;
    var doc;
    try { doc = parseXml(xml, 'Excel 样式'); } catch (e) { return out; }
    var custom = {};
    byLocal(doc, 'numFmts').forEach(function (parent) {
      childrenByLocal(parent, 'numFmt').forEach(function (el) {
        var id = Number(el.getAttribute('numFmtId'));
        if (Number.isFinite(id)) custom[id] = el.getAttribute('formatCode') || '';
      });
    });
    var cellXfs = byLocal(doc, 'cellXfs')[0] || null;
    var xfs = cellXfs ? childrenByLocal(cellXfs, 'xf') : [];
    out.dateFmt = xfs.map(function (xf) {
      var id = Number(xf.getAttribute('numFmtId') || 0);
      var code = custom[id] != null ? custom[id] : '';
      return dateFormatKind(id, code);
    });
    return out;
  }

  function parseSharedStrings(xml) {
    if (!xml) return [];
    var doc = parseXml(xml, 'Excel 文字库');
    return byLocal(doc, 'si').map(function (si) { return collectRunsText(si); });
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function formatExcelDate(serial, kind, date1904) {
    if (!Number.isFinite(serial) || serial < 0) return '';
    if (date1904) serial += 1462; // 1904 日期系统（部分 Mac 版 Excel 生成）比 1900 系统少算 4 年零 1 天
    var totalSec = Math.round(serial * 86400);
    var days = Math.floor(totalSec / 86400);
    var secs = totalSec - days * 86400;
    var d = new Date(Date.UTC(1899, 11, 30) + days * 86400000 + secs * 1000);
    if (Number.isNaN(d.getTime())) return '';
    var hh = pad2(d.getUTCHours());
    var mm = pad2(d.getUTCMinutes());
    var ss = pad2(d.getUTCSeconds());
    if (kind && kind.timeOnly) return hh + ':' + mm + (ss !== '00' ? ':' + ss : '');
    var date = d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    if (secs === 0) return date;
    return date + ' ' + hh + ':' + mm;
  }

  function cleanCellValue(value) {
    return String(value == null ? '' : value)
      .replace(/\r\n?/g, ' ')
      .replace(/[\n\t]/g, ' ')
      .replace(/\|/g, '｜')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function colIndexFromRef(ref) {
    var letters = String(ref || '').replace(/[^A-Za-z]/g, '').toUpperCase();
    if (!letters) return -1;
    var n = 0;
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }

  function cellHasContent(c) {
    if (!c) return false;
    if (firstChildByLocal(c, 'is')) return true;
    var v = firstChildByLocal(c, 'v');
    return !!(v && (v.textContent || '').trim());
  }

  function extractSheet(worksheetDoc, shared, dateFmt, date1904, sink) {
    var root = worksheetDoc.documentElement;
    var sheetData = byLocal(root, 'sheetData')[0] || root;
    var rowEls = childrenByLocal(sheetData, 'row');
    var usedRows = 0;
    var hitLimit = false;

    var maxRows = Math.min(rowEls.length, XLSX_MAX_ROWS);
    for (var rr = maxRows; rr < rowEls.length; rr++) {
      if (childrenByLocal(rowEls[rr], 'c').some(cellHasContent)) { hitLimit = true; break; }
    }

    for (var r = 0; r < maxRows; r++) {
      if (sink.isFull()) { hitLimit = true; break; }
      var rowEl = rowEls[r];
      var cellsEls = childrenByLocal(rowEl, 'c');
      var cells = {};
      var nextCol = 0;
      var maxCol = -1;
      for (var i = 0; i < cellsEls.length; i++) {
        var c = cellsEls[i];
        var ref = c.getAttribute('r') || '';
        var col = ref ? colIndexFromRef(ref) : nextCol;
        if (col < 0) col = nextCol;
        nextCol = col + 1;
        if (col >= XLSX_MAX_COLS) { if (cellHasContent(c)) hitLimit = true; continue; }
        var t = String(c.getAttribute('t') || 'n').toLowerCase();
        var val = '';
        if (t === 'inlinestr') {
          var isEl = firstChildByLocal(c, 'is');
          val = isEl ? collectRunsText(isEl) : '';
        } else {
          var vEl = firstChildByLocal(c, 'v');
          var raw = vEl ? (vEl.textContent || '') : '';
          if (t === 's') {
            var idx = Number(raw);
            val = (Number.isInteger(idx) && shared[idx] != null) ? shared[idx] : '';
          } else if (t === 'b') {
            val = raw === '1' ? 'TRUE' : (raw === '0' ? 'FALSE' : raw);
          } else if (t === 'str' || t === 'e' || t === 'd') {
            val = raw;
          } else if (raw !== '') {
            var num = Number(raw);
            if (!Number.isFinite(num)) {
              val = raw;
            } else {
              var sIdx = Number(c.getAttribute('s') || -1);
              var kind = (sIdx >= 0 && sIdx < dateFmt.length) ? dateFmt[sIdx] : null;
              var formatted = kind ? formatExcelDate(num, kind, date1904) : '';
              if (formatted) val = formatted;
              else val = Number.isInteger(num) ? String(num) : String(Number(num.toPrecision(12)));
            }
          }
        }
        val = cleanCellValue(val);
        if (val.length > CELL_MAX_CHARS) { val = val.slice(0, CELL_MAX_CHARS) + '…'; hitLimit = true; }
        if (val !== '') {
          cells[col] = val;
          if (col > maxCol) maxCol = col;
        }
      }
      if (maxCol < 0) continue;
      var lineParts = [];
      for (var colIdx = 0; colIdx <= maxCol; colIdx++) lineParts.push(cells[colIdx] || '');
      sink.push(lineParts.join(' | '));
      usedRows++;
    }
    return { rows: usedRows, hitLimit: hitLimit };
  }

  function extractXlsx(bytes, maxChars) {
    var files = unzipSelected(bytes, function (name) {
      var lower = name.toLowerCase();
      return lower === 'xl/workbook.xml' ||
        lower === 'xl/_rels/workbook.xml.rels' ||
        lower === 'xl/sharedstrings.xml' ||
        lower === 'xl/styles.xml' ||
        /^xl\/worksheets\/[^\/]+\.xml$/.test(lower);
    });
    var wbXml = readEntryText(files, 'xl/workbook.xml');
    if (!wbXml) fail('这不是有效的 Excel 表格（缺少工作簿内容）');
    var wbDoc = parseXml(wbXml, 'Excel 表格');
    var wbPr = byLocal(wbDoc, 'workbookPr')[0] || null;
    var date1904 = !!wbPr && /^(1|true)$/i.test(wbPr.getAttribute('date1904') || '');
    var rels = parseRelationships(readEntryText(files, 'xl/_rels/workbook.xml.rels'));
    var shared = parseSharedStrings(readEntryText(files, 'xl/sharedStrings.xml'));
    var dateFmt = parseStyles(readEntryText(files, 'xl/styles.xml')).dateFmt;
    var sheetEls = byLocal(wbDoc, 'sheet');
    if (!sheetEls.length) fail('这个 Excel 表格里没有工作表');

    var sink = makeSink(maxChars);
    var names = [];
    var totalRows = 0;
    var hitLimit = false;
    var maxSheets = Math.min(sheetEls.length, XLSX_MAX_SHEETS);
    if (sheetEls.length > XLSX_MAX_SHEETS) hitLimit = true;

    for (var i = 0; i < maxSheets; i++) {
      if (sink.isFull()) { hitLimit = true; break; }
      var el = sheetEls[i];
      var name = el.getAttribute('name') || ('工作表' + (i + 1));
      var rid = relationIdOfSheet(el);
      var rel = rels[rid];
      if (!rel || !rel.target) continue;
      if (rel.type && rel.type.indexOf('worksheet') < 0) continue;
      var path = resolveZipPath('xl', rel.target);
      var xml = readEntryText(files, path);
      if (!xml) continue;
      var sheetDoc;
      try { sheetDoc = parseXml(xml, '工作表“' + name + '”'); } catch (e) { continue; }
      var sheetSink = makeSink(maxChars);
      var info = extractSheet(sheetDoc, shared, dateFmt, date1904, sheetSink);
      var sheetText = sheetSink.result().text;
      if (info.hitLimit) hitLimit = true;
      if (!sheetText) continue;
      var state = el.getAttribute('state') || '';
      var hiddenNote = (state === 'hidden' || state === 'veryHidden') ? '（隐藏工作表）' : '';
      sink.push('【工作表：' + name + hiddenNote + '】');
      sink.push(sheetText);
      names.push(name);
      totalRows += info.rows;
      if (sheetSink.result().truncated) hitLimit = true;
    }

    var res = sink.result();
    if (!res.text.trim()) fail('这个 Excel 表格里没有读到内容（可能是空表，或者内容全是图片）');
    return {
      format: 'xlsx',
      text: res.text.trim(),
      truncated: res.truncated || hitLimit,
      meta: { sheets: names, rows: totalRows }
    };
  }

  // ---------------- 对外入口 ----------------

  async function extract(input, ext, options) {
    var bytes;
    if (input instanceof Uint8Array) bytes = input;
    else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
    else if (input && input.buffer instanceof ArrayBuffer) bytes = new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength);
    else fail('读取文件失败');
    if (!bytes.length) fail('文件是空的');
    if (bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) {
      fail(ext === 'docx'
        ? '这个 Word 文件带密码，或者是老版 .doc，请去掉密码并另存为 .docx 后再上传'
        : '这个 Excel 文件带密码，或者是老版 .xls，请去掉密码并另存为 .xlsx 后再上传');
    }
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4B)) {
      fail(ext === 'docx'
        ? '文件打不开：这不是有效的新版 Word（.docx）文件'
        : '文件打不开：这不是有效的新版 Excel（.xlsx）文件');
    }
    var maxChars = (options && options.maxChars) || 60000;
    if (ext === 'docx') return extractDocx(bytes, maxChars);
    if (ext === 'xlsx') return extractXlsx(bytes, maxChars);
    fail('只支持新版 Word（.docx）和新版 Excel（.xlsx）');
  }

  global.JianliaoDocParser = { extract: extract };
})(typeof window !== 'undefined' ? window : this);