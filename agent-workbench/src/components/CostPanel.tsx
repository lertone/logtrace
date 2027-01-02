import { useMemo, useState } from "react";
import { Settings2, Wallet } from "lucide-react";
import { Modal } from "./Modal";
import { costSummary, emptyRate, hasModel, money, rateKey, validPrice } from "../lib/cost";
import type { Currency, Dimension, PriceBook, Rate } from "../lib/cost";
import type { CostGroup, ProjectView, UsageReport } from "../lib/types";
import "../styles-cost.css";

const storageKey = "logtrace.cost.v1";
const fields = [["input", "输入"], ["output", "输出"], ["cacheRead", "缓存读"], ["cacheWrite", "缓存写"]] as const;
const dimensions = [["project", "项目"], ["agent", "Agent"], ["model", "模型"]] as const;
type Prices = { currency: Currency; CNY: PriceBook; USD: PriceBook };

function loadPrices(): Prices {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (stored?.CNY && stored.USD && ["CNY", "USD"].includes(stored.currency)) return stored;
  } catch {}
  return { currency: "CNY", CNY: {}, USD: {} };
}

function PriceEditor({ prices, groups, onSave, onClose }: {
  prices: Prices; groups: CostGroup[]; onSave: (prices: Prices) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(prices);
  const [error, setError] = useState("");
  const { currency } = draft;
  const models = useMemo(() => Array.from(new Map(groups.filter(hasModel)
    .map(group => [rateKey(group), group])).entries()).sort(([left], [right]) => left.localeCompare(right)), [groups]);
  function change(key: string, rate: Rate) {
    setDraft({ ...draft, [currency]: { ...draft[currency], [key]: rate } });
    setError("");
  }
  function save() {
    for (const book of [draft.CNY, draft.USD]) {
      for (const rate of Object.values(book)) {
        if (fields.some(([field]) => rate[field] && !validPrice(rate[field]))) {
          setError("请输入非负十进制单价，未定价请留空。");
          return;
        }
      }
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(draft));
      onSave(draft);
    } catch {
      setError("无法在本机保存单价，请检查可用存储空间。");
    }
  }
  return <Modal title="模型单价" subtitle="每百万 Token 的单价 · 仅保存在本机，修改后会重算历史记录" onClose={onClose}
    footer={<>{error && <span role="alert" style={{ color: "var(--danger)" }}>{error}</span>}
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn primary" onClick={save}>保存单价</button></>}>
    <div className="cost-toolbar">
      <select aria-label="计价货币" className="input" value={currency}
        onChange={event => setDraft({ ...draft, currency: event.target.value as Currency })}>
        <option value="CNY">人民币 ¥</option><option value="USD">美元 $</option>
      </select>
      <span>不同币种分别保存，不自动换汇。</span>
    </div>
    {models.map(([key, group]) => {
      const rate = draft[currency][key] ?? emptyRate;
      return <section className="rate-row" key={key}>
        <strong>{group.model}</strong> · {group.provider}
        <div className="rate-fields">{fields.map(([field, label]) => <label key={field}>{label}
          <input className="input" inputMode="decimal" placeholder="未定价" value={rate[field]}
            onChange={event => change(key, { ...rate, [field]: event.target.value.trim() })} />
        </label>)}</div>
        <label><input type="checkbox" checked={rate.includesRead}
          onChange={event => change(key, { ...rate, includesRead: event.target.checked })} /> 输入 Token 已含缓存读取量，计价前先扣除</label>
      </section>;
    })}
    <p className="muted small">列出全部时间范围内的模型（不受上方筛选影响）。输入和输出都需填价；用到缓存时还需对应缓存单价。免费项填 0。</p>
  </Modal>;
}

export function CostPanel({ report, projects, allGroups }: {
  report: UsageReport; projects: ProjectView[];
  /** 未按时间/供应商/模型筛选的完整分组，用于单价编辑器的模型列表。 */
  allGroups?: CostGroup[];
}) {
  const [prices, setPrices] = useState(loadPrices);
  const [editing, setEditing] = useState(false);
  const [dimension, setDimension] = useState<Dimension>("project");
  const [expanded, setExpanded] = useState(false);
  const groups = report.costs;
  // 单价编辑器要能补「任何范围外」的模型，所以优先用未筛选的完整分组。
  const editableGroups = allGroups?.length ? allGroups : groups;
  const { currency } = prices;
  const summary = useMemo(() => costSummary(groups, prices[currency], dimension), [groups, prices, currency, dimension]);
  const { rows, total, priced, missing, unmetered } = summary;
  const names = useMemo(() => {
    const counts = new Map<string, number>();
    for (const project of projects) counts.set(project.name, (counts.get(project.name) ?? 0) + 1);
    return new Map(projects.map(project => [JSON.stringify([project.id, project.name]),
      project.alias || (counts.get(project.name) === 1 ? project.name : project.path)]));
  }, [projects]);
  return <section className="cost-panel" aria-label="成本估算">
    <div className="cost-overview">
      <div className="cost-toolbar"><Wallet size={15} /> 网关估算成本 · {currency}</div>
      <strong className="cost-total">{priced ? money(total, currency) : "—"}</strong>
      <div>{priced} 次已计价 · {missing} 次待定价 · {unmetered} 次未计量或失败</div>
      <div>不含本地会话{report.truncated ? " · 仅覆盖最近 16 MB 网关记录" : ""}</div>
    </div>
    <div className="cost-breakdown">
      <div className="cost-toolbar">
        <div className="usage-range-tabs">{dimensions.map(([key, label]) => <button key={key}
          className={dimension === key ? "active" : ""} aria-pressed={dimension === key}
          onClick={() => { setDimension(key); setExpanded(false); }}>{label}</button>)}</div>
        <button className="btn sm" disabled={!editableGroups.some(hasModel)} onClick={() => setEditing(true)}>
          <Settings2 size={13} /> 设置单价
        </button>
      </div>
      {!rows.length && <div>尚无实测用量。通过网关发起请求后，即可按模型设置单价。</div>}
      {rows.length > 0 && !groups.some(hasModel) && <div>缺少模型或供应商信息，暂时无法计价。</div>}
      {(expanded ? rows : rows.slice(0, 4)).map(row => {
        const label = dimension === "project" ? names.get(row.key) || row.label : row.label;
        return <div className="cost-row" key={row.key}>
          <span title={label}>{label}</span>
          <div><i style={{ width: `${total ? row.amount / total * 100 : 0}%` }} /></div>
          <span>{row.priced}/{row.calls} 次</span>
          <b>{row.priced ? money(row.amount, currency) : "待定价"}</b>
        </div>;
      })}
      {rows.length > 4 && <button className="btn ghost sm" onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : `展开全部 ${rows.length} 项`}</button>}
    </div>
    {editing && <PriceEditor prices={prices} groups={editableGroups} onClose={() => setEditing(false)}
      onSave={next => { setPrices(next); setEditing(false); }} />}
  </section>;
}
