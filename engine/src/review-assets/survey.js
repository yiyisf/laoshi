// The survey pages (laoshi survey label / confirm). Plain script, no framework: the server
// (engine/src/survey/page.ts) serves it next to its JSON API (api/state, preview, save, fix, close).
(function () {
  "use strict";
  var S = null; // api/state
  var at = 0;
  var drafts = {}; // id → answers being given
  var $ = function (id) {
    return document.getElementById(id);
  };
  var QS = ["Q0", "Q1", "Q2", "Q3", "Q4", "Q5"];

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (attrs[k] === null || attrs[k] === undefined || attrs[k] === false) return;
      if (k === "text") node.textContent = attrs[k];
      else if (k === "className") node.className = attrs[k];
      else if (k.indexOf("on") === 0) node.addEventListener(k.slice(2), attrs[k]);
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      if (c) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return node;
  }

  function toast(text) {
    var t = $("toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () {
      t.hidden = true;
    }, 6000);
  }

  function api(pathname, body) {
    return fetch(pathname, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}).then(function (r) {
      return r.json().then(function (data) {
        if (!r.ok) throw new Error((data && data.message) || "没有成功");
        return data;
      });
    }, function () {
      throw new Error("连接不上：命令可能已经结束，请重新运行。已保存的回答都在。");
    });
  }

  function draftOf(item) {
    if (drafts[item.id]) return drafts[item.id];
    var d = { answers: {}, era: item.era, exposedBy: null, catchAt: null, note: "", verdicts: {} };
    if (item.saved) d = { answers: Object.assign({}, item.saved.answers), era: item.saved.era, exposedBy: item.saved.exposedBy, catchAt: item.saved.catchAt, note: item.saved.note, verdicts: Object.assign({}, item.saved.verdicts || {}) };
    else {
      if (item.blind) d.answers = Object.assign({}, item.blind);
      else if (item.model) d.answers = Object.assign({}, item.model.answers);
      // Missing material: nothing to answer from. A person who knows may still change it.
      QS.forEach(function (q) {
        if (item.unanswerable[q] && !d.answers[q]) d.answers[q] = "无法判断";
      });
    }
    drafts[item.id] = d;
    return d;
  }

  function seg(options, value, onpick, label) {
    return el("div", { className: "rk-seg", role: "group", "aria-label": label }, options.map(function (o) {
      return el("button", { type: "button", "aria-pressed": String(value === o), text: o, onclick: function () { onpick(o); } });
    }));
  }

  function select(options, value, empty, onpick, label) {
    var s = el("select", { className: "rk-input", "aria-label": label, onchange: function () { onpick(s.value || null); } }, [el("option", { value: "", text: empty })].concat(options.map(function (o) {
      return el("option", { value: o, text: o });
    })));
    s.value = value || "";
    return s;
  }

  /** Text with diff lines coloured and the model's quotes marked. */
  function body(item, segment) {
    var isDiff = /^[FI]/.test(segment.key);
    var marks = (item.model ? item.model.marks : []).filter(function (m) { return m.segment === segment.key; }).sort(function (a, b) { return a.from - b.from; });
    var pre = el("pre", { className: "sv-seg" + (isDiff ? "" : " sv-seg--text") });
    var pos = 0;
    segment.text.split("\n").forEach(function (line, n, all) {
      var cls = !isDiff ? "" : /^\+(?!\+\+ )/.test(line) ? "add" : /^-(?!-- )/.test(line) ? "del" : "";
      var row = el("span", { className: cls });
      var end = pos + line.length;
      var from = pos;
      marks.forEach(function (m) {
        var a = Math.max(m.from, from);
        var b = Math.min(m.to, end);
        if (a >= b) return;
        row.appendChild(document.createTextNode(segment.text.slice(from, a)));
        row.appendChild(el("mark", { title: "模型回答 " + m.q + " 时引用", text: segment.text.slice(a, b) }));
        from = b;
      });
      row.appendChild(document.createTextNode(segment.text.slice(from, end) + (n < all.length - 1 ? "\n" : "")));
      pre.appendChild(row);
      pos = end + 1;
    });
    return pre;
  }

  function nav() {
    var box = $("nav");
    box.replaceChildren();
    S.items.forEach(function (item, i) {
      box.appendChild(el("a", { href: "#" + (i + 1), className: i === at ? "is-on" : "", "aria-current": i === at ? "true" : null, title: item.title }, [el("span", { text: item.id + " " + item.title }), el("span", { className: "n", text: item.saved ? "✓" : "" })]));
    });
    var done = S.items.filter(function (i) { return i.saved; }).length;
    $("progress").textContent = "已保存 " + done + "/" + S.items.length;
    var on = box.querySelector(".is-on");
    if (on) on.scrollIntoView({ block: "nearest" });
  }

  function evidence(item) {
    var box = $("evidence");
    box.replaceChildren(el("div", { className: "rk-head" }, [
      el("span", { className: "rk-code", text: item.id }),
      el("h1", { text: item.title }),
      item.why ? el("p", { text: "需要确认的原因：" + item.why }) : null,
    ]));
    if (item.candidates.length > 0) box.appendChild(fixPicker(item));
    item.segments.forEach(function (s) {
      box.appendChild(el("section", { className: "rk-card rk-card--sm" }, [el("b", { text: "[" + s.key + "] " + s.title }), body(item, s)]));
    });
    if (item.notes.length > 0) {
      box.appendChild(el("section", { className: "rk-card rk-card--sm" }, [el("b", { text: "缺少的材料和提醒" }), el("ul", {}, item.notes.map(function (n) { return el("li", { text: n }); }))]));
    }
  }

  function fixPicker(item) {
    var current = item.fixes[0] ? item.fixes[0].hash : null;
    var guess = !item.fixes[0] || item.fixes[0].how === "guess";
    var choose = function (c) {
      api("api/fix", { id: item.id, repo: c && c.repo, hash: c ? c.hash : null }).then(function (r) {
        var d = drafts[item.id];
        // The date of another commit gives another first guess; a missing commit may have been found.
        d.era = r.item.era;
        QS.forEach(function (q) {
          if (item.unanswerable[q] && !r.item.unanswerable[q] && d.answers[q] === "无法判断") delete d.answers[q];
          if (r.item.unanswerable[q]) d.answers[q] = "无法判断";
        });
        S.items[at] = r.item;
        show();
      }).catch(function (e) { toast(e.message); });
    };
    return el("section", { className: "rk-card rk-card--sm" }, [
      el("b", { text: guess ? "哪个是修复提交？没有编号可以对应，下面是按时间和文字推测的" : "修复提交（你选定的）" }),
    ].concat(item.candidates.concat([null]).map(function (c) {
      var input = el("input", { type: "radio", name: "fix", onchange: function () { choose(c); } });
      input.checked = c ? c.hash === current && !guess : !item.fixes[0];
      return el("label", { className: "sv-pick" }, [input, el("span", { text: c ? c.day + "  " + c.subject + "（" + c.hash.slice(0, 8) + "）" : "都不是" })]);
    })));
  }

  function form(item) {
    var d = draftOf(item);
    var box = $("form");
    var top = box.scrollTop;
    var set = function (change) {
      change();
      form(item);
      preview(item);
    };
    box.replaceChildren();
    S.questions.forEach(function (q) {
      var reply = item.model && item.model.replies[q.id];
      var split = item.model && item.model.split.indexOf(q.id) >= 0;
      var modelSays = item.model && item.model.answers[q.id];
      var differs = item.blind && reply && !reply.unasked && modelSays !== item.blind[q.id];
      box.appendChild(el("div", { className: "sv-q" }, [
        el("b", { text: q.text }),
        el("span", { className: "rk-cap", text: q.hint + (item.unanswerable[q.id] ? "（" + item.unanswerable[q.id] + "，你知道的话仍可以选）" : "") }),
        seg(["是", "否", "无法判断"], d.answers[q.id], function (v) { set(function () { d.answers[q.id] = v; }); }, q.text),
        reply && !reply.unasked ? el("div", { className: "sv-model" }, [
          "模型：" + (split ? "两遍回答不同" : modelSays) + (reply.void ? "（" + reply.void + "，已作废）" : "") + (reply.reason ? "。" + reply.reason : ""),
          reply.cite && reply.cite.length ? el("div", { className: "rk-cap", text: "引用：" + reply.cite.map(function (c) { return "[" + c.segment + "] “" + c.quote + "”"; }).join("；") }) : null,
        ]) : null,
        differs ? el("div", { className: "rk-col" }, [
          el("span", { className: "rk-cap", text: "你盲标时选的是“" + item.blind[q.id] + "”。为什么不同？" }),
          seg(S.verdicts, d.verdicts[q.id], function (v) { set(function () { d.verdicts[q.id] = v; }); }, "为什么不同"),
        ]) : null,
      ]));
    });
    box.appendChild(el("div", { className: "sv-q" }, [
      el("b", { text: "问题是什么时候引入的？" }),
      el("span", { className: "rk-cap", text: "已按引入提交的日期选了初值；代码搬动过的话日期会偏新，请按实际情况改。" }),
      seg(S.eras, d.era, function (v) { set(function () { d.era = v; }); }, "引入时期"),
      d.era === "历史遗留" ? select(S.exposures, d.exposedBy, "为什么现在才出现？", function (v) { d.exposedBy = v; }, "为什么现在才出现") : null,
    ]));
    box.appendChild(el("label", { className: "rk-field" }, ["最早在哪一步可以拦住", select(S.catchAt, d.catchAt, "按来源自动填写", function (v) { d.catchAt = v; }, "最早在哪一步可以拦住")]));
    var note = el("textarea", { className: "rk-input", maxlength: "2000", oninput: function () { d.note = note.value; } });
    note.value = d.note;
    box.appendChild(el("label", { className: "rk-field" }, ["备注（可不填，只留在本机）", note]));
    box.scrollTop = top;
  }

  function preview(item) {
    var d = draftOf(item);
    var left = QS.filter(function (q) { return !d.answers[q]; }).length;
    $("save").disabled = left > 0;
    if (left > 0) {
      $("source").textContent = "还有 " + left + " 个问题没有选";
      $("source-sub").textContent = "";
      return;
    }
    api("api/preview", { id: item.id, answers: d.answers, era: d.era }).then(function (r) {
      if (S.items[at].id !== item.id) return;
      $("source").textContent = "来源：" + r.source;
      $("source-sub").textContent = [r.also.length ? "同时：" + r.also.join("、") : "", r.pending ? "靠前的问题还无法判断，来源可能是另一种" : ""].filter(Boolean).join("。");
    }).catch(function (e) { toast(e.message); });
  }

  function show() {
    var item = S.items[at];
    draftOf(item);
    nav();
    evidence(item);
    form(item);
    preview(item);
  }

  function go(i) {
    at = Math.max(0, Math.min(S.items.length - 1, i));
    location.hash = String(at + 1);
    show();
    window.scrollTo(0, 0);
    $("form").scrollTop = 0;
  }

  $("save").addEventListener("click", function () {
    var item = S.items[at];
    var d = draftOf(item);
    $("save").disabled = true;
    api("api/save", Object.assign({ id: item.id }, d)).then(function (r) {
      item.saved = r.saved;
      var rest = S.items.map(function (x, i) { return i; }).filter(function (i) { return !S.items[i].saved; });
      if (rest.length === 0) {
        show();
        return toast("全部保存好了。点“结束并关闭”，再看命令窗口里的下一步。");
      }
      go(rest.filter(function (i) { return i > at; })[0] || rest[0]);
    }).catch(function (e) {
      $("save").disabled = false;
      toast(e.message);
    });
  });
  $("close").addEventListener("click", function () {
    api("api/close", {}).then(function () {
      document.body.replaceChildren(el("div", { className: "rk-empty" }, [el("h3", { text: "已结束" }), el("p", { text: "回答已保存在本机。可以关闭这个页面，下一步见命令窗口。" })]));
    }).catch(function (e) { toast(e.message); });
  });
  window.addEventListener("hashchange", function () {
    var i = Number(location.hash.slice(1)) - 1;
    if (S && i !== at && i >= 0 && i < S.items.length) go(i);
  });

  api("api/state").then(function (s) {
    S = s;
    $("heading").textContent = s.mode === "label" ? "缺陷来源：逐条回答" : "缺陷来源：确认模型的回答";
    var first = S.items.findIndex(function (i) { return !i.saved; });
    go(first < 0 ? 0 : first);
  }).catch(function (e) { toast(e.message); });
})();
