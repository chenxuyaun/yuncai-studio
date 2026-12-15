import { useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import { downloadTextFile } from "../../saios-api";
import { calculateToolkitQuote } from "./toolkit-model";

const CASE_REFERENCE = "https://ecmn3m3i17.feishu.cn/wiki/SZZrwdsjYiNcybkrX3vcwhJOnjg";
const cny = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
const fields = [
  { id: "hours", label: "工时（小时）" },
  { id: "hourlyRate", label: "目标时薪（元）" },
  { id: "expenses", label: "工具及素材成本（元）" },
  { id: "fee", label: "平台费率（%）", max: 99.99 },
  { id: "revenue", label: "预计或实际成交额（元）" },
] as const;

export function ToolkitBusinessTool({ initialProject }: { initialProject?: string }) {
  const [project, setProject] = useState(initialProject ?? "");
  const [deliverables, setDeliverables] = useState("");
  const [fieldsValue, setFieldsValue] = useState({
    hours: "", hourlyRate: "", expenses: "0", fee: "0", revenue: "",
  });
  const hasBase = Boolean(fieldsValue.hours.trim() && fieldsValue.hourlyRate.trim());
  const quote = hasBase
    ? calculateToolkitQuote(
      Number(fieldsValue.hours), Number(fieldsValue.hourlyRate),
      Number(fieldsValue.expenses), Number(fieldsValue.fee),
    )
    : null;
  const bid = fieldsValue.revenue.trim() === "" ? quote?.minimumQuote : Number(fieldsValue.revenue);
  const validBid = bid !== undefined && Number.isFinite(bid) && bid >= 0 && Number.isSafeInteger(Math.round(bid * 100));
  const net = quote && validBid && bid !== undefined ? Math.round((bid * (1 - quote.feeRate) - quote.cost) * 100) / 100 || 0 : null;
  const canExport = Boolean(project.trim() && deliverables.trim() && quote && validBid);

  function downloadQuote() {
    if (!canExport || bid === undefined) return;
    downloadTextFile("云章-项目报价单.txt", [
      `项目：${project.trim()}`,
      "服务与交付范围",
      deliverables.trim(),
      `报价：${cny.format(bid)}`,
    ].join("\n\n"));
  }

  return (
    <section className="saios-panel" aria-labelledby="toolkit-quote-title">
      <div>
        <h2 id="toolkit-quote-title" className="saios-panel-title">接单报价与复盘</h2>
        <p className="saios-page-subtitle">算清工时、成本和平台费用，再生成可发给客户的报价单。</p>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="grid gap-3">
          <label className="grid gap-1 text-[13px]">
            项目名称
            <input className="saios-input" value={project} onChange={(e) => setProject(e.target.value)} />
          </label>
          <label className="grid gap-1 text-[13px]">
            交付范围
            <textarea
              className="saios-textarea"
              rows={3}
              placeholder="例如 12 页演示稿，含源文件和两轮修改"
              value={deliverables}
              onChange={(e) => setDeliverables(e.target.value)}
            />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map(({ id, label, ...constraints }) => (
            <label key={id} className="grid gap-1 text-[13px]">
              {label}
              <input
                className="saios-input min-w-0"
                type="number"
                min={0}
                step="any"
                {...constraints}
                value={fieldsValue[id]}
                onChange={(e) => setFieldsValue((current) => ({ ...current, [id]: e.target.value }))}
              />
            </label>
          ))}
        </div>
      </div>
      {!quote || !validBid ? (
        <p role="status" className="saios-page-subtitle">
          {hasBase ? "请输入有效的非负数，平台费率需低于 100%。" : "填写工时和目标时薪即可计算保本报价。"}
        </p>
      ) : (
        <dl className="m-0 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            { label: "含工时成本", value: quote.cost },
            { label: "保本报价", value: quote.minimumQuote },
            { label: "扣除工时和费用后盈亏", value: net ?? 0 },
          ].map(({ label, value }) => (
            <div key={label} className="rounded-lg border border-[var(--saios-line)] p-3">
              <dt className="saios-page-subtitle">{label}</dt>
              <dd className="m-0 mt-1 text-lg font-semibold">{cny.format(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="saios-btn-primary" disabled={!canExport} onClick={downloadQuote}>
          <Download size={15} aria-hidden="true" /> 导出报价单
        </button>
        <a className="saios-btn-ghost" href={CASE_REFERENCE} target="_blank" rel="noreferrer">
          查看实战案例 <ExternalLink size={13} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
