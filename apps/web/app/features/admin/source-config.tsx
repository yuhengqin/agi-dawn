import { fieldProblem, type AdminFailure } from "./action";
import { useState } from "react";
import { parse as diagnose, type ParseError } from "jsonc-parser";
import { Field, Input, Textarea } from "./ui";

const templates: Record<string, Record<string, unknown>> = {
  rss: { feedUrl: "" },
  web_list: { url: "", itemSelector: "article", linkSelector: "a", titleSelector: "h2" },
  json_list: { url: "", mode: "json_api", method: "GET", itemsPath: "data.items", titlePaths: ["title"], urlTemplate: "{raw:url}", summaryPaths: ["summary"] },
  x_search: { query: "", searchType: "Latest" },
  mp_account: { ghid: "", nickname: "" },
  external: {},
};

export function templateFor(kind: string, publishedAfter?: unknown) {
  return JSON.stringify({...templates[kind],publishedAfter}, null, 2);
}

export function sourceError(form: { id?: string; name: string; interval_minutes: number; tags: string }) {
  if (form.id !== undefined && !/^[a-z0-9][a-z0-9-]{2,79}$/.test(form.id)) return "ID 须为 3 至 80 位小写字母、数字或连字符，不能以连字符开头。";
  if (!form.name.trim() || form.name.length > 200) return "请填写名称，最多 200 个字符。";
  const minutes = form.interval_minutes;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return "采集间隔须为 1 至 1440 的整数。";
  const tags = form.tags.split(/[,，]/).map(t=>t.trim()).filter(Boolean);
  if (tags.length > 30 || tags.some(t=>t.length>60)) return "最多 30 个标签，每个限 60 个字符。";
  return null;
}

function configError(kind: string, config: Record<string,unknown>) {
  if (kind === "x_search" && !String(config.query ?? "").trim()) return "请填写 X 搜索条件 query。";
  if (kind === "mp_account" && !String(config.ghid ?? config.wxid ?? "").trim()) return "请填写公众号标识 ghid，使用 wxid 时删除空的 ghid。";
  if (["rss","web_list","json_list"].includes(kind)) {
    const address = String(kind === "rss" ? config.feedUrl : config.url);
    const url = URL.canParse(address) ? new URL(address) : null;
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password)
      return `请填写有效的 HTTP(S) 地址（${kind==="rss"?"feedUrl":"url"}），不能包含账号或密码。`;
  }
  if (kind === "json_list" && (!Array.isArray(config.titlePaths) || !config.titlePaths.length || !(config.urlTemplate || config.urlTemplateFallback)))
    return "JSON 列表需要标题路径 titlePaths 和地址模板 urlTemplate。";
  return null;
}

export function ConfigFields({kind, text, change, failure=null}: {failure?:AdminFailure|null;kind:string; text:string; change:(text:string)=>void}) {
  let config: Record<string,unknown> | null = null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) config = parsed;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const json = <Field label="采集配置（JSON）">
    <Textarea name="config" {...fieldProblem(failure,"config")} data-preserve-draft className="font-mono !text-[12px]" rows={Math.min(15,Math.max(4,text.split("\n").length+1))}
      value={text} onChange={e=>change(e.target.value)} spellCheck={false}/>
  </Field>;
  if (kind !== "rss") return json;
  return <>
    <Field label="RSS 订阅地址">
      <Input name="feedUrl" {...fieldProblem(failure,"config")} type="url" placeholder="https://example.com/feed.xml" disabled={!config}
        value={String(config?.feedUrl ?? "")} onChange={e=>change(JSON.stringify({...config,feedUrl:e.target.value},null,2))}/>
    </Field>
    <details className="mt-2">
      <summary className="cursor-pointer py-1 text-sm text-accent">高级配置（JSON）</summary>
      {json}
    </details>
    {!config && <p className="text-sm text-hot">请先修正高级配置，已保留原输入。</p>}
  </>;
}

export function useSourceConfig() {
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  function parse(text: string, kind: string): Record<string, unknown> | null {
    setError(null);
    try {
      const config = JSON.parse(text);
      if (config && typeof config === "object" && !Array.isArray(config)) {
        const message = configError(kind, config);
        if (!message) return config;
        setError({message});
        return null;
      }
      setError({ message: "采集配置需要一个 JSON 对象，请用大括号包住配置项。" });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const detail = error.message;
      // Native exceptions do not consistently include an offset across browsers.
      const errors: ParseError[] = [];
      diagnose(text, errors, { disallowComments: true, allowTrailingComma: false });
      const lines = text.slice(0, errors[0]?.offset ?? text.length).split(/\r\n?|\n/);
      const location = `（第 ${lines.length} 行，第 ${lines.at(-1)!.length + 1} 列）`;
      setError({ message: `配置不是合法 JSON${location}。请检查双引号、逗号和括号是否正确。`, detail });
    }
    return null;
  }
  const notice = error && <div role="alert" className="mt-1 text-sm text-hot [overflow-wrap:anywhere]">
    {error.message}
    {error.detail && <details className="mt-1 text-ink-3"><summary className="cursor-pointer">查看解析详情</summary>{error.detail}</details>}
  </div>;
  return { parse, notice, clear: () => setError(null) };
}
