export function travelBudgetFixture() {
  return {
    title: "旅行预算器",
    slug: "travel-budget",
    summary: "设置旅行预算、记录支出、按类别筛选并查看剩余金额。",
    html: `
<main class="shell">
  <header class="hero">
    <div><h1>旅行预算器</h1><p>设定预算，记录每一笔旅行支出。</p></div>
    <label class="budget">总预算（元）<input id="budget" type="number" min="0" max="10000000" step="0.01" value="3000" inputmode="decimal"></label>
  </header>
  <section class="totals" aria-label="预算概览">
    <div class="stat"><span>已支出</span><output id="spent">¥0.00</output></div>
    <div class="stat balance"><span>剩余预算</span><output id="remaining">¥3,000.00</output></div>
  </section>
  <section class="card">
    <h2>添加支出</h2>
    <form id="expense">
      <label>支出名称<input id="name" type="text" placeholder="例如，高铁车票" maxlength="60" required></label>
      <label>金额（元）<input id="amount" type="number" placeholder="0.00" min="0.01" max="10000000" step="0.01" inputmode="decimal" required></label>
      <label>类别<select id="category"><option>交通</option><option>住宿</option><option>餐饮</option><option>景点</option><option>其他</option></select></label>
      <button class="add" type="submit">添加支出</button>
    </form>
    <p id="notice" class="notice" role="status"></p>
  </section>
  <section class="card">
    <div class="card-head"><h2>支出明细</h2><label>筛选类别<select id="filter"><option>全部</option><option>交通</option><option>住宿</option><option>餐饮</option><option>景点</option><option>其他</option></select></label></div>
    <p id="empty" class="empty">还没有支出记录。</p>
    <ul id="entries" class="entries"></ul>
  </section>
  <footer>预算和记录保存在当前浏览器。</footer>
</main>`,
    css: `
:root{color-scheme:light;font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f1f5f1;color:#18342f}
*{box-sizing:border-box}
body{margin:0}
.shell{width:min(100% - 2rem,54rem);margin:clamp(1.25rem,6vw,4rem) auto}
.hero{display:flex;align-items:end;justify-content:space-between;gap:1.25rem;background:#16443a;color:#f9fffd;border-radius:1.5rem;padding:clamp(1.4rem,5vw,3rem)}
h1{margin:0;font-size:clamp(2.15rem,6vw,3.75rem);letter-spacing:-.06em;line-height:1.15}
.hero p{margin:.8rem 0 0;color:#d0ebe3}
.budget{width:min(100%,11rem)}
.totals{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.8rem;margin:1rem 0}
.stat,.card{background:#fff;border:1px solid #dce6df;border-radius:1.1rem;padding:clamp(.95rem,3.5vw,1.5rem)}
.stat span{display:block;color:#53675f;font-size:.9rem}
.stat output{display:block;margin-top:.4rem;font-size:clamp(1.15rem,5vw,2rem);font-variant-numeric:tabular-nums;font-weight:750;overflow-wrap:anywhere}
.balance output{color:#126449}
.balance output.over{color:#a22626}
.card{margin-bottom:1rem}
h2{margin:0 0 1rem;font-size:1.25rem}
form{display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:.8rem;align-items:end}
label{display:grid;gap:.35rem;font-size:.9rem;font-weight:650}
input,select,button{font:inherit;border-radius:.65rem;min-height:2.6rem}
input,select{min-width:0;border:1px solid #bccbc3;background:#fff;color:#18342f;padding:.45rem .65rem}
button{cursor:pointer}
button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #3a8d73;outline-offset:2px}
.add{padding:.6rem 1rem;border:1px solid #16443a;background:#16443a;color:#fff;font-weight:700}
.notice{margin:.6rem 0 0;color:#2c6653;min-height:1.25rem;font-size:.85rem}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:1rem}
.card-head h2{margin:0}
.card-head label{display:flex;align-items:center}
.empty,footer{color:#53675f;font-size:.9rem}
.entries{list-style:none;margin:.5rem 0 0;padding:0}
.entries li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:1rem;padding:.6rem 0;border-top:1px solid #e8eeea}
.entries li span:first-child{overflow-wrap:anywhere}
.entries button{border:1px solid #c9d8d0;background:#f3f7f4;color:#25433b;padding:.3rem .65rem}
footer{margin:1.2rem 0}
@media(max-width:620px){.hero{align-items:start;flex-direction:column}.budget{width:100%}form{grid-template-columns:repeat(2,minmax(0,1fr))}form label:first-child,.add{grid-column:1/-1}}
@media(max-width:360px){.card-head label{display:grid}.entries li{gap:.4rem}}
`,
    js: `
const $ = (id) => document.getElementById(id);
const storage = window.promptshipStorage;
const state = storage.get("travel-budget-v1", { budget: 300000, expenses: [] });
const formatMoney = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
const money = (cents) => formatMoney.format(cents / 100);
const persist = () => storage.set("travel-budget-v1", state);

$("budget").value = state.budget / 100;
function render() {
  const spent = state.expenses.reduce((sum, entry) => sum + entry.amount, 0);
  $("spent").textContent = money(spent);
  $("remaining").textContent = money(state.budget - spent);
  $("remaining").classList.toggle("over", state.budget < spent);
  const selected = $("filter").value;
  const list = $("entries");
  list.replaceChildren();
  state.expenses.forEach((entry, index) => {
    if (selected !== "全部" && entry.category !== selected) return;
    const row = document.createElement("li");
    const name = document.createElement("span");
    const amount = document.createElement("strong");
    const remove = document.createElement("button");
    name.textContent = entry.name + " · " + entry.category;
    amount.textContent = money(entry.amount);
    remove.type = "button";
    remove.textContent = "删除";
    remove.setAttribute("aria-label", "删除 " + entry.name);
    remove.addEventListener("click", () => {
      state.expenses.splice(index, 1);
      persist();
      render();
      $("notice").textContent = "已删除 " + entry.name;
    });
    row.append(name, amount, remove);
    list.append(row);
  });
  $("empty").hidden = list.childElementCount > 0;
  $("empty").textContent = selected === "全部" ? "还没有支出记录。" : "这个类别暂无支出。";
}

$("budget").addEventListener("change", () => {
  const input = $("budget");
  if (!input.value || !input.checkValidity()) {
    input.value = state.budget / 100;
    return;
  }
  state.budget = Math.round(Number(input.value) * 100);
  persist();
  render();
});
$("filter").addEventListener("change", render);
$("expense").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("name").value.trim();
  const amount = Math.round(Number($("amount").value) * 100);
  if (!name || amount < 1) {
    $("notice").textContent = "请填写支出名称和大于零的金额。";
    return;
  }
  state.expenses.unshift({ name, amount, category: $("category").value });
  persist();
  $("expense").reset();
  $("filter").value = "全部";
  render();
  $("notice").textContent = "已添加 " + name;
  $("name").focus();
});
render();
`,
  };
}
