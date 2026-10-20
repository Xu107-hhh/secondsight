// 轻量检索层：中文按二元词组 + 关键词重合打分，取 Top-3 注入提示词。
// 零构建约束下的务实选择：语料量小（几十条）时关键词检索与向量检索效果接近，
// 且整页可离线运行。AI实践说明中如实描述为"关键词检索增强（RAG）"。

const RAG = (() => {

  function tokens(text) {
    const cleaned = String(text).replace(/[，。；：！？、（）\[\]{}""''·\s]+/g, ' ');
    const words = cleaned.split(' ').filter(Boolean);
    const grams = [];
    for (const w of words) {
      if (/[\u4e00-\u9fa5]{2,}/.test(w)) {
        for (let i = 0; i < w.length - 1; i++) grams.push(w.slice(i, i + 2));
      } else {
        grams.push(w);
      }
    }
    return [...new Set(grams)];
  }

  // 简易 IDF：越少见的词区分度越高
  function idfMap(docs) {
    const df = new Map();
    docs.forEach(d => tokens(d.doc + ' ' + d.text).forEach(t => df.set(t, (df.get(t) || 0) + 1)));
    const idf = new Map();
    df.forEach((freq, t) => idf.set(t, Math.log((docs.length + 1) / (freq + 0.5))));
    return idf;
  }

  function search(query, topK = 3) {
    const q = tokens(query);
    if (!q.length) return [];
    const idf = idfMap(RAG_DOCS);
    const scored = RAG_DOCS.map(d => {
      const hay = d.doc + ' ' + d.text;
      let score = 0;
      for (const t of q) if (hay.includes(t)) score += (idf.get(t) || 1);
      return { doc: d, score };
    }).filter(s => s.score > 0);
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map(s => s.doc);
  }

  function formatContext(docs) {
    if (!docs || !docs.length) return '';
    return docs.map((d, i) =>
      `[${i + 1}] 《${d.doc}》（${d.source}）\n${d.text}`
    ).join('\n\n');
  }

  // 按功能选语料域：读物→药品；买对→辅具；出行→出行
  function searchFor(flow, query, topK = 3) {
    const domain = { read: 'med', buy: 'aid', travel: 'trv' }[flow];
    const scoped = domain ? RAG_DOCS.filter(d => d.id.startsWith(domain)) : RAG_DOCS;
    const q = tokens(query);
    const idf = idfMap(scoped);
    const scored = scoped.map(d => {
      const hay = d.doc + ' ' + d.text;
      let score = 0;
      for (const t of q) if (hay.includes(t)) score += (idf.get(t) || 1);
      return { doc: d, score };
    }).filter(s => s.score > 0);
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map(s => s.doc);
  }

  return { searchFor, formatContext };
})();
