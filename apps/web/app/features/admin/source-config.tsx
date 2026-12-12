import { useState } from "react";
import { parse as diagnose, type ParseError } from "jsonc-parser";

export function useSourceConfig() {
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  function parse(text: string): Record<string, unknown> | null {
    setError(null);
    try {
      const config = JSON.parse(text);
      if (config && typeof config === "object" && !Array.isArray(config)) return config;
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
