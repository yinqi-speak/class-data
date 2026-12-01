/* ============================================================
 * 一句话记录解析器（quickparse.js）
 * 纯逻辑，零依赖，可在 Node 里单测。
 *
 * 输入示例：
 *   "曹名瑞 上课发言积极，讲清了应用题思路"
 *   "陈梓欣数学作业没交，提醒一下"
 *   "今天陈梓萱主动帮同桌讲题"
 * 输出：
 *   { student: {...}, kind: '发言'|'成长'|..., text: '...', confidence: 0~1 }
 * ============================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QuickParse = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 把姓名拆成可匹配的片段：全名、去姓后的名 */
  function nameKeys(stu) {
    var real = String(stu.realName || '').trim();
    var alias = String(stu.alias || '').trim();
    var code = String(stu.code || '').trim();
    var keys = [];
    if (real) {
      keys.push({ k: real, w: 3 });                      // 全名权重最高
      if (real.length >= 3) keys.push({ k: real.slice(1), w: 2 });  // 去姓
      if (real.length >= 2) keys.push({ k: real.slice(-2), w: 1 }); // 后两字
    }
    if (alias && alias !== real) keys.push({ k: alias, w: 2 });
    if (code) keys.push({ k: code, w: 3 });
    return keys;
  }

  /* 在一句话里找出所有可能出现的学生。
     返回按出现位置排序的候选：
     [{ student, key, pos, weight }] */
  function findMentions(text, students) {
    var hits = [];
    var t = String(text || '');
    (students || []).forEach(function (stu) {
      nameKeys(stu).forEach(function (nk) {
        if (!nk.k) return;
        var idx = t.indexOf(nk.k);
        while (idx >= 0) {
          hits.push({
            student: stu, key: nk.k, pos: idx,
            end: idx + nk.k.length, weight: nk.w
          });
          idx = t.indexOf(nk.k, idx + 1);
        }
      });
    });

    /* 去掉被更长匹配覆盖的短匹配：
       例如文中出现「陈梓欣」，就不该再匹配出「梓欣」。
       规则：若存在 A 覆盖 B（A.pos <= B.pos 且 A.end >= B.end 且 A 更长），丢弃 B。 */
    var kept = hits.filter(function (h) {
      return !hits.some(function (o) {
        if (o === h) return false;
        var covers = o.pos <= h.pos && o.end >= h.end &&
          (o.end - o.pos) > (h.end - h.pos);
        return covers;
      });
    });

    /* 同一位置有多个候选（如重名），保留权重最高的 */
    var byPos = {};
    kept.forEach(function (h) {
      var k = h.pos + '_' + h.end;
      if (!byPos[k] || byPos[k].weight < h.weight) byPos[k] = h;
    });

    return Object.keys(byPos).map(function (k) { return byPos[k]; })
      .sort(function (a, b) { return a.pos - b.pos; });
  }

  /* 判断记录类型：从文字里猜。
     顺序很重要：更具体的规则要排在前面，
     否则「帮同桌讲题」会被「讲题」先抓成「发言」。 */
  var KIND_RULES = [
    // 互助最具体，优先
    { kind: '互助', words: ['帮同桌', '帮同学', '帮助', '互助', '教同桌', '教同学', '带同桌'] },
    { kind: '作业', words: ['没交', '未交', '作业', '练习册', '书写', '补交'] },
    { kind: '待改进', words: ['待改进', '退步', '不认真', '马虎'] },
    { kind: '提醒', words: ['提醒', '注意', '走神', '说话', '迟到', '纪律'] },
    { kind: '进步', words: ['进步', '提高', '比上次', '终于', '明显好'] },
    // 发言最后（「讲题」「上台」这类词太宽泛）
    { kind: '发言', words: ['发言', '回答问题', '举手', '上台', '讲题', '板演', '汇报'] }
  ];
  function guessKind(text) {
    var t = String(text || '');
    for (var i = 0; i < KIND_RULES.length; i++) {
      var r = KIND_RULES[i];
      for (var j = 0; j < r.words.length; j++) {
        if (t.indexOf(r.words[j]) >= 0) return r.kind;
      }
    }
    return '';
  }

  /* 判断是否像"成长记录"（有故事性/事件性）。
     注意：「主动」「进步很大」这类词太常见，会把普通表现误判成成长，
     所以只用明确带"第一次/里程碑"意味的词。 */
  function looksLikeGrowth(text) {
    var t = String(text || '');
    var strong = ['第一次', '头一回', '学会', '掌握了', '作品', '日记', '比赛', '获奖', '完成了', '从不会到'];
    return strong.some(function (w) { return t.indexOf(w) >= 0; });
  }

  /* 去掉学生姓名、去掉开头标点，得到纯记录内容 */
  function extractBody(text, mentions) {
    var t = String(text || '');
    if (!mentions || !mentions.length) return t.trim();
    // 从后往前删，避免位置错乱
    var sorted = mentions.slice().sort(function (a, b) { return b.pos - a.pos; });
    sorted.forEach(function (m) {
      t = t.slice(0, m.pos) + ' ' + t.slice(m.end);
    });
    // 去掉常见连接词与多余标点
    t = t.replace(/^[\s,，。.：:；;、-]+/, '');
    t = t.replace(/^[是在对的]+/, '');
    return t.trim();
  }

  /* ============ 主函数 ============ */
  /* 解析一句话，返回：
     { ok, students:[...], ambiguous, text, kind, isGrowth, errors } */
  function parse(text, students) {
    var raw = String(text || '').trim();
    var out = {
      ok: false, raw: raw, students: [], mentions: [],
      ambiguous: [], text: '', kind: '', isGrowth: false, errors: []
    };
    if (!raw) { out.errors.push('内容为空'); return out; }
    if (!students || !students.length) { out.errors.push('还没有学生名册'); return out; }

    var mentions = findMentions(raw, students);
    if (!mentions.length) {
      out.errors.push('没听出是哪个学生');
      return out;
    }

    // 去重（同一个学生可能匹配到多个 key）
    var seen = {}, uniq = [];
    mentions.forEach(function (m) {
      if (!seen[m.student.id]) { seen[m.student.id] = 1; uniq.push(m); }
    });

    out.mentions = uniq;
    out.students = uniq.map(function (m) { return m.student; });

    // 歧义检测：一句话里出现 ≥2 个不同学生
    if (uniq.length > 1) {
      out.ambiguous = out.students.slice();
    }

    out.text = extractBody(raw, uniq);
    out.kind = guessKind(raw);
    out.isGrowth = looksLikeGrowth(raw);
    out.ok = out.text.length > 0;
    if (!out.ok) out.errors.push('没听出要记什么内容');
    return out;
  }

  /* 只查姓名（用于"这个学生是谁"的快速提示） */
  function detectStudent(text, students) {
    var m = findMentions(text, students);
    if (!m.length) return null;
    // 取权重最高的
    m.sort(function (a, b) { return b.weight - a.weight; });
    return m[0].student;
  }

  return {
    parse: parse,
    findMentions: findMentions,
    detectStudent: detectStudent,
    guessKind: guessKind,
    looksLikeGrowth: looksLikeGrowth,
    extractBody: extractBody,
    nameKeys: nameKeys
  };
});
